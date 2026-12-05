#!/usr/bin/env python3
"""Pull a tested release, back up stopped SQLite data, and update one Compose service."""

import argparse
from contextlib import closing
import fcntl
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import sqlite3
import ssl
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from urllib.parse import urlsplit


SOURCE = "https://github.com/Castor6/renewlet"
IMAGE_ID = re.compile(r"sha256:[0-9a-f]{64}")
REPOSITORY = re.compile(r"[a-z0-9.-]+(?::[0-9]+)?(?:/[a-z0-9]+(?:[._-]+[a-z0-9]+)*)+")
CORE_TABLES = ("users", "subscriptions", "settings", "custom_configs", "assets", "notification_jobs")
DATABASES = ("data.db", "auxiliary.db")
DB_FILES = {name + suffix for name in DATABASES for suffix in ("", "-wal", "-shm")}
HISTORICAL_REPOS = {"ghcr.io/zhiyingzzhou/renewlet", "zhiyingzzhou/renewlet"}


def write_json(path, value):
    path = Path(path)
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as stream:
        temp = Path(stream.name)
        try:
            json.dump(value, stream, ensure_ascii=False, indent=2)
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
            temp.replace(path)
        finally:
            temp.unlink(missing_ok=True)
    directory = os.open(path.parent, os.O_RDONLY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)


def version_tuple(value):
    number = r"(0|[1-9][0-9]*)"
    identifiers = r"[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*"
    match = re.fullmatch(r"\.".join([number] * 3) + rf"(?:-({identifiers}))?(?:\+{identifiers})?", value)
    if not match or value.split("+")[0] == "0.0.0":
        raise ValueError("Invalid release version or unpublished placeholder")
    major, minor, patch, pre = match.groups()
    parts = []
    for part in pre.split(".") if pre else ():
        if part.isdigit() and len(part) > 1 and part.startswith("0"):
            raise ValueError("Invalid numeric prerelease identifier")
        parts.append((0, int(part)) if part.isdigit() else (1, part))
    return int(major), int(minor), int(patch), pre is None, parts


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def sha256(path):
    digest = hashlib.sha256()
    with Path(path).open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


class Updater:
    def __init__(self, config, config_path=None):
        self.config = config
        self.config_path = Path(config_path) if config_path else None
        self.app = Path(config["app_dir"]).resolve()
        self.state = Path(config["state_dir"]).resolve()
        self.backups = Path(config["backup_dir"]).resolve()
        self.overlay = self.app / "deployment-image.json"
        self.marker = self.state / "maintenance"
        self.pending = self.state / "pending.json"
        self.compose_file = Path(config.get("compose_file", "docker-compose.yml"))
        self.service = config.get("service_name", "web")
        if (self.compose_file.is_absolute() or ".." in self.compose_file.parts or
                self.compose_file in (Path("."), Path("deployment-image.json")) or
                not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]*", self.service)):
            raise ValueError("Invalid Compose filename or service")
        self.repo = config["image_repository"]
        self.repositories = config.get("image_repositories", {})
        retained = config.get("retained_image_repositories", [])
        if (not isinstance(retained, list) or not isinstance(self.repositories, dict) or
                (self.repositories and (set(self.repositories) != {"acr", "ghcr"} or
                 self.repo not in self.repositories.values()))):
            raise ValueError("Invalid registry configuration")
        repos = [self.repo, *retained, *self.repositories.values()]
        if any(not isinstance(repo, str) or not REPOSITORY.fullmatch(repo) for repo in repos):
            raise ValueError("Invalid registry repository")
        self.retained_repositories = set(repos) | HISTORICAL_REPOS
        dirs = (self.app, self.state, self.backups)
        for key, path in zip(("app_dir", "state_dir", "backup_dir"), dirs):
            if (not Path(config[key]).is_absolute() or path in (Path("/var/lib"), Path("/opt/backups")) or
                    len(path.parts) < 3 or any(path in other.parents for other in dirs) or dirs.count(path) > 1):
                raise ValueError("Use dedicated, disjoint application/state/backup directories")
        paths = config.get("backup_paths", [])
        if not isinstance(paths, list) or any(not isinstance(p, str) or not Path(p).is_absolute() for p in paths):
            raise ValueError("Expected absolute backup_paths")
        self.includes = [self.app, *(Path(path).resolve() for path in paths)]
        if any(path == self.backups or path in self.backups.parents or self.backups in path.parents
               for path in self.includes):
            raise ValueError("Backup input overlaps the backup destination")
        self.keep_count = config.get("backup_keep_count", 3)
        self.keep_days = config.get("backup_keep_days", 30)
        if type(self.keep_count) is not int or self.keep_count < 3 or type(self.keep_days) is not int or self.keep_days < 30:
            raise ValueError("Retention requires at least 3 backups and 30 days")
        origin = urlsplit(config["status_url"])
        self.root_url = config.get("root_url", origin._replace(path="/", query="", fragment="").geturl())
        for url in (config["ready_url"], config["status_url"], self.root_url, config["public_health_url"]):
            parsed = urlsplit(url)
            if parsed.scheme not in ("https", "http") or not parsed.hostname or parsed.username or parsed.password:
                raise ValueError("Invalid health endpoint")
        if urlsplit(config["public_health_url"]).scheme != "https":
            raise ValueError("Public maintenance gate requires HTTPS")
        self.ca_file = config["ca_file"]
        if not Path(self.ca_file).is_absolute():
            raise ValueError("Expected an absolute CA certificate path")
        self.http = urllib.request.build_opener(NoRedirect)
        self.state.mkdir(mode=0o755, parents=True, exist_ok=True)
        self.backups.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.backup = None
        self.snapshot = None

    def run(self, *args, timeout=180):
        result = subprocess.run(args, check=True, capture_output=True, text=True, timeout=timeout)
        return result.stdout.strip()

    def compose(self, *args):
        command = ["docker", "compose", "--project-directory", str(self.app), "-f", str(self.app / self.compose_file)]
        if self.overlay.exists():
            command += ["-f", str(self.overlay)]
        return self.run(*command, *args)

    def running_container(self):
        container = self.compose("ps", "--status", "running", "-q", self.service)
        if not container:
            raise RuntimeError("Existing service must be running")
        info, = json.loads(self.run("docker", "inspect", container))
        return container, info

    def check_health(self, identity, running=None):
        container, info = running or self.running_container()
        if info["Image"] != identity["image_id"]:
            raise RuntimeError("Running container image ID mismatch")
        binary = json.loads(self.run("docker", "exec", container, "/renewlet", "--version-json"))
        if any(binary.get(key) != identity[key] for key in ("version", "commit")):
            raise RuntimeError("Running binary version or commit differs from the image")
        for key in ("ready_url", "status_url"):
            with self.http.open(self.config[key], timeout=5) as response:
                body = json.load(response)
                if response.status != 200 or body.get("ok") is not True:
                    raise RuntimeError("Application health check failed: " + key)
                if key == "status_url" and body.get("data", {}).get("setupRequired") is not False:
                    raise RuntimeError("Expected an initialized application")
        with self.http.open(self.root_url, timeout=5) as response:
            if response.status != 200 or b'id="root"' not in response.read():
                raise RuntimeError("Frontend health check failed")

    def wait_healthy(self, identity):
        for attempt in range(45):
            try:
                self.check_health(identity)
                return
            except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
                if attempt == 44:
                    raise RuntimeError("Application health check failed") from error
                time.sleep(2)

    def verify_maintenance(self):
        context = ssl.create_default_context(cafile=self.ca_file)
        public = urllib.request.build_opener(NoRedirect, urllib.request.HTTPSHandler(context=context))
        try:
            public.open(self.config["public_health_url"], timeout=10).close()
        except urllib.error.HTTPError as error:
            with error:
                if error.code == 503 and error.headers.get("X-Renewlet-Maintenance") == "1":
                    return
        raise RuntimeError("Public maintenance gate is not active; refusing to stop the application")

    def read_state(self, name, default=None):
        path = self.state / name
        if path.is_symlink():
            raise RuntimeError("Unexpected state symlink: " + name)
        if not path.exists():
            return {} if default is None else default
        value = json.loads(path.read_text())
        if not isinstance(value, dict) or not value:
            raise ValueError("Invalid state record: " + name)
        if name in ("deployed.json", "failed.json"):
            releases = [value] if name == "deployed.json" else value["releases"]
            if not isinstance(releases, list) or not releases:
                raise ValueError("Invalid release history")
            for release in releases:
                repo, _, digest = release["image"].partition("@")
                if (not REPOSITORY.fullmatch(repo) or not IMAGE_ID.fullmatch(digest)
                        or not IMAGE_ID.fullmatch(release["image_id"]) or not re.fullmatch(r"[0-9a-f]{40}", release["commit"])):
                    raise ValueError("Invalid recorded release identity")
                version_tuple(release["version"])
            if name == "deployed.json" and not Path(value["backup"]).is_absolute():
                raise ValueError("Invalid recovery point")
        elif name == "retired-images.json":
            ids = value["images"]
            if not isinstance(ids, list) or any(not isinstance(i, str) or not IMAGE_ID.fullmatch(i) for i in ids):
                raise ValueError("Invalid retired image journal")
        return value

    def image_identity(self, ref):
        info, = json.loads(self.run("docker", "image", "inspect", ref))
        labels = info["Config"].get("Labels") or {}
        version = labels.get("org.opencontainers.image.version", "")
        commit = labels.get("org.opencontainers.image.revision", "")
        version_tuple(version)
        if labels.get("org.opencontainers.image.source") != SOURCE or not re.fullmatch(r"[0-9a-f]{40}", commit):
            raise RuntimeError("Unexpected release source or commit")
        if info["Os"] != "linux" or info["Architecture"] != "amd64" or not IMAGE_ID.fullmatch(info["Id"]):
            raise RuntimeError("Expected a linux/amd64 image with an immutable ID")
        digests = [d for d in info.get("RepoDigests") or [] if d.partition("@")[0] == self.repo]
        if any(not IMAGE_ID.fullmatch(d.partition("@")[2]) for d in digests):
            raise RuntimeError("Invalid registry digest")
        return {"version": version, "commit": commit, "image_id": info["Id"]}, digests

    def candidate(self):
        # Pull happens before maintenance or stopping the old service.
        for attempt in range(3):
            try:
                self.run("docker", "pull", self.repo + ":stable", timeout=300)
                break
            except (subprocess.SubprocessError, OSError):
                if attempt == 2:
                    raise
                time.sleep(5)
        identity, digests = self.image_identity(self.repo + ":stable")
        if len(digests) != 1:
            raise RuntimeError("Expected one registry digest")
        return {**identity, "image": digests[0]}

    def running_identity(self):
        container, info = self.running_container()
        identity, digests = self.image_identity(info["Image"])
        deployed = self.read_state("deployed.json")
        if deployed and any(deployed[key] != value for key, value in identity.items()):
            raise RuntimeError("Running container differs from recorded deployment")
        self.check_health(identity, (container, info))
        original_ref = info["Config"]["Image"]
        if "@" not in original_ref:
            original_ref = digests[0] if len(digests) == 1 else ""
        return {**deployed, **identity, "image": deployed.get("image", original_ref)}

    def failed_candidate(self, candidate):
        failures = self.read_state("failed.json", {"releases": []})
        return any(item["image"] == candidate["image"] or item["image_id"] == candidate["image_id"]
                   for item in failures["releases"])

    def status(self):
        selected = next((name for name, repo in self.repositories.items() if repo == self.repo), "unknown")
        result = {"application": "Renewlet", "selected_channel": selected, "pending": os.path.lexists(self.pending),
                  "maintenance": os.path.lexists(self.marker)}
        failed = self.read_state("failed.json")
        if failed:
            result["failed_release"] = {key: failed["releases"][-1][key] for key in ("version", "commit")}
        try:
            running = self.running_identity()
            result["running_verified"] = True
            result["running"] = {key: running[key] for key in ("version", "commit", "image_id")}
        except Exception as error:
            result["running_verified"] = False
            result["running_error"] = str(error)
        return result

    def switch_channel(self, channel, dry_run=False):
        if channel not in self.repositories:
            raise ValueError("Unknown image channel")
        if os.path.lexists(self.pending) or os.path.lexists(self.marker):
            raise RuntimeError("Unfinished deployment; inspect pending.json and recover before retrying")
        if self.config_path is None:
            raise RuntimeError("Switch requires a configuration file")
        old = self.running_identity()
        original_repo = self.repo
        self.repo = self.repositories[channel]
        try:
            candidate = self.candidate()
            same_content = candidate["image_id"] == old["image_id"]
            same_release = candidate["version"] == old["version"] and candidate["commit"] == old["commit"]
            if same_content != same_release:
                raise RuntimeError("Target image identity differs from running release")
            if not same_content and version_tuple(candidate["version"]) <= version_tuple(old["version"]):
                raise RuntimeError("Target channel would downgrade or replace the running version")
            if not same_content and self.failed_candidate(candidate):
                raise RuntimeError("Target release previously failed; inspect before switching")
            if not dry_run and self.repo != original_repo:
                backup = self.state / ("config-before-switch-" + str(time.time_ns()) + ".json")
                shutil.copy2(self.config_path, backup)
                os.chmod(backup, 0o600)
                write_json(self.config_path, {**self.config, "image_repository": self.repo})
                self.config["image_repository"] = self.repo
            print(json.dumps({"selected_channel": channel, "candidate_version": candidate["version"],
                              "same_running_image": same_content, "configuration_changed": not dry_run and self.repo != original_repo,
                              "source_switch_complete": not dry_run, "application_updated": False, "dry_run": dry_run,
                              "message": "仅验证目标镜像，未修改来源" if dry_run else
                                         "已校验并保存镜像来源；新版本等待定时更新器升级" if not same_content else
                                         "镜像内容未变，已切换来源，服务无需重启"}, ensure_ascii=False))
        finally:
            self.repo = self.config["image_repository"]

    def read_env_key_hash(self):
        env = self.app / ".env"
        if env.is_symlink():
            raise RuntimeError("Linked .env cannot be restored independently")
        if not env.exists():
            return False, None
        key_hash = None
        for line in env.read_text().splitlines():
            match = re.match(r"^\s*(?:export\s+)?PB_ENCRYPTION_KEY\s*=\s*(.*)$", line)
            if not match:
                continue
            raw = match[1].strip()
            if raw.startswith(("'", '"')):
                quoted = re.fullmatch(r"""(['"])(.*?)\1(?:\s*#.*)?""", raw)
                if not quoted:
                    raise ValueError("Invalid quoted PB_ENCRYPTION_KEY")
                raw = quoted[2]
            else:
                raw = re.split(r"\s+#", raw, maxsplit=1)[0]
            key_hash = hashlib.sha256(raw.encode()).hexdigest()
        return True, key_hash

    def verify_runtime_layout(self, info):
        expected_data = (self.app / "data").resolve()
        mounts = info.get("Mounts")
        if not isinstance(mounts, list):
            raise RuntimeError("Running container inspect lacks Mounts metadata")
        pb_mounts = [m for m in mounts if m.get("Destination") == "/pb_data"]
        if len(pb_mounts) != 1 or pb_mounts[0].get("Type") != "bind" or Path(pb_mounts[0].get("Source", "")).resolve() != expected_data:
            raise RuntimeError("Running container /pb_data must bind-mount app_dir/data")
        env_list = info.get("Config", {}).get("Env")
        if not isinstance(env_list, list):
            raise RuntimeError("Running container inspect lacks Config.Env metadata")
        container_key = None
        for entry in env_list:
            if isinstance(entry, str) and entry.startswith("PB_ENCRYPTION_KEY="):
                container_key = entry.partition("=")[2]
        _, disk_key_hash = self.read_env_key_hash()
        container_key_hash = hashlib.sha256(container_key.encode()).hexdigest() if container_key else None
        empty_hash = hashlib.sha256(b"").hexdigest()
        normalized_disk = None if disk_key_hash in (None, empty_hash) else disk_key_hash
        if container_key_hash != normalized_disk:
            raise RuntimeError("Running container PB_ENCRYPTION_KEY differs from app_dir/.env")
        port_bindings = (info.get("HostConfig") or {}).get("PortBindings") or {}
        for bindings in port_bindings.values():
            for binding in bindings or ():
                if binding.get("HostIp") not in ("127.0.0.1", "::1"):
                    raise RuntimeError("Published container ports must bind to loopback behind the maintenance proxy")

    def clear_failed_candidate(self, candidate):
        failures = self.read_state("failed.json", {"releases": []})["releases"]
        remaining = [r for r in failures if r["image"] != candidate["image"] and r["image_id"] != candidate["image_id"]]
        if len(remaining) == len(failures):
            return
        path = self.state / "failed.json"
        if remaining:
            write_json(path, {"releases": remaining})
        else:
            path.unlink(missing_ok=True)

    def data_snapshot(self):
        data = self.app / "data"
        if data.is_symlink() or not data.is_dir():
            raise RuntimeError("Expected a local PocketBase data directory")
        counts = {}
        for name in DATABASES:
            path = data / name
            if name == "auxiliary.db" and not os.path.lexists(path):
                continue
            if path.is_symlink() or not path.is_file():
                raise RuntimeError("Missing or linked SQLite database: " + name)
            with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
                db.execute("BEGIN")
                if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
                    raise RuntimeError("SQLite integrity check failed: " + name)
                if name == "data.db":
                    tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
                    if "users" not in tables:
                        raise RuntimeError("Missing users table")
                    counts = {table: db.execute(f'SELECT count(*) FROM "{table}"').fetchone()[0]
                              for table in CORE_TABLES if table in tables}
        files = {}
        def scan(directory):
            for path in directory.iterdir():
                if path.is_symlink():
                    continue
                if path.is_dir():
                    scan(path)
                elif path.is_file() and path.relative_to(data).as_posix() not in DB_FILES:
                    files[str(path.relative_to(data))] = sha256(path)
        scan(data)
        env_present, key_hash = self.read_env_key_hash()
        return {"counts": counts, "files": files, "env_present": env_present, "key_sha256": key_hash,
                "auxiliary_present": (data / "auxiliary.db").exists()}

    def verify_data(self):
        after = self.data_snapshot()
        before = self.snapshot
        if any(after["counts"].get(table, -1) < count for table, count in before["counts"].items()):
            raise RuntimeError("PocketBase table missing or row count decreased")
        if any(after["files"].get(key) != value for key, value in before["files"].items()):
            raise RuntimeError("PocketBase file missing or changed")
        if before["auxiliary_present"] and not after["auxiliary_present"]:
            raise RuntimeError("Missing auxiliary database")
        if before["env_present"] and not after["env_present"]:
            raise RuntimeError("Missing .env")
        if before["key_sha256"] is not None and after["key_sha256"] != before["key_sha256"]:
            raise RuntimeError("PB_ENCRYPTION_KEY changed")

    def make_backup(self, previous_image):
        size = sum(p.stat().st_size for root in self.includes
                   for p in (root.rglob("*") if root.is_dir() else [root]) if not p.is_symlink() and p.is_file())
        required = size * 3 + 512 * 1024 * 1024
        if min(shutil.disk_usage(p).free for p in (self.backups, self.app.parent)) < required:
            raise RuntimeError("Insufficient space for backup and recovery")
        directory = self.backups / (time.strftime("%Y%m%d-%H%M%S") + "-" + str(time.time_ns()))
        directory.mkdir(mode=0o700)
        archive = directory / "before-update.tar"
        includes = [str(path.relative_to("/")) for path in self.includes]
        self.run("tar", "--acls", "--xattrs", "-cpf", str(archive), "-C", "/", "--", *includes, timeout=300)
        os.chmod(archive, 0o600)
        self.run("tar", "--compare", "-f", str(archive), "-C", "/", timeout=300)
        checksum = sha256(archive)
        write_json(directory / "manifest.json", {"sha256": checksum, "snapshot": self.snapshot})
        write_json(directory / "retention.json", {"schema": 1, "created_at": time.time(),
                   "previous_image_id": previous_image, "archive_sha256": checksum, "status": "pending"})
        self.backup = archive

    def finish_backup(self, status):
        try:
            if self.backup and (self.backup.parent / "retention.json").is_file():
                path = self.backup.parent / "retention.json"
                record = json.loads(path.read_text())
                record["status"] = status
                write_json(path, record)
        except (OSError, ValueError) as error:
            # Leave incomplete metadata protected; it must not prevent recovery.
            print("Backup status could not be recorded: " + str(error), file=sys.stderr)

    @staticmethod
    def backup_metadata(directory):
        record = json.loads((directory / "retention.json").read_text())
        manifest = json.loads((directory / "manifest.json").read_text())
        if (type(record.get("schema")) is not int or record["schema"] != 1 or record.get("status") not in ("pending", "failed", "success")
                or type(record.get("created_at")) not in (int, float) or not math.isfinite(record["created_at"])
                or record["created_at"] <= 0
                or not re.fullmatch(r"sha256:[0-9a-f]{64}", record.get("previous_image_id", ""))
                or not re.fullmatch(r"[0-9a-f]{64}", manifest.get("sha256", ""))
                or record.get("archive_sha256") != manifest["sha256"]):
            raise RuntimeError("Invalid backup metadata; cleanup refused: " + directory.name)
        snapshot = manifest.get("snapshot")
        if (not isinstance(snapshot, dict) or not isinstance(snapshot.get("counts"), dict)
                or "users" not in snapshot["counts"] or not snapshot["counts"].keys() <= set(CORE_TABLES)
                or any(type(count) is not int or count < 0 for count in snapshot["counts"].values())
                or not isinstance(snapshot.get("files"), dict)
                or any(not re.fullmatch(r"[0-9a-f]{64}", value) for value in snapshot["files"].values())
                or type(snapshot.get("env_present")) is not bool or type(snapshot.get("auxiliary_present")) is not bool
                or (snapshot["key_sha256"] is not None and not re.fullmatch(r"[0-9a-f]{64}", snapshot["key_sha256"]))):
            raise RuntimeError("Invalid backup snapshot: " + directory.name)
        return record, manifest

    def retention_plan(self, now=None):
        if os.path.lexists(self.pending) or os.path.lexists(self.marker):
            raise RuntimeError("Unfinished deployment; cleanup refused")
        now = time.time() if now is None else now
        deployed = self.read_state("deployed.json")
        if not deployed:
            raise RuntimeError("No successful deployment record; cleanup refused")
        records = []
        for directory in self.backups.iterdir():
            if directory.is_symlink() or not directory.is_dir() or not re.fullmatch(r"[0-9]{8}-[0-9]{6}-[0-9]+", directory.name):
                raise RuntimeError("Unknown backup entry; cleanup refused: " + directory.name)
            required = {"before-update.tar", "manifest.json", "retention.json"}
            for path in directory.iterdir():
                if path.name in required:
                    continue
                if path.name != "failed-application" or path.is_symlink() or not path.is_dir():
                    raise RuntimeError("Unknown backup contents; cleanup refused: " + directory.name)
            for name in required:
                path = directory / name
                if path.is_symlink() or not path.is_file():
                    raise RuntimeError("Incomplete/legacy backup; cleanup refused: " + directory.name)
            record, manifest = self.backup_metadata(directory)
            records.append((directory, record, manifest))
        records.sort(key=lambda entry: (entry[1]["created_at"], entry[0].name), reverse=True)
        keep, remove, protected = [], [], set()
        for index, (directory, record, manifest) in enumerate(records):
            reasons = []
            if index < self.keep_count:
                reasons.append("latest backups")
            if record["created_at"] >= now - self.keep_days * 86400:
                reasons.append("within retention days")
            if record["status"] != "success":
                reasons.append("failed or unfinished upgrade")
            if str(directory / "before-update.tar") == deployed["backup"]:
                reasons.append("current recovery point")
            if (directory / "failed-application").exists():
                reasons.append("failed application retained")
            if not reasons and sha256(directory / "before-update.tar") != manifest["sha256"]:
                reasons.append("archive checksum mismatch")
            item = {"directory": str(directory), "image_id": record["previous_image_id"], "reasons": reasons}
            if reasons:
                keep.append(item)
                protected.add(record["previous_image_id"])
            else:
                remove.append(item)
        if not any(str(d / "before-update.tar") == deployed["backup"] for d, _, _ in records):
            raise RuntimeError("Current recovery point is missing; cleanup refused")
        # Inspect every container, including stopped containers. Never force-remove an image.
        container_ids = self.run("docker", "ps", "-aq").split()
        if container_ids:
            protected.update(item["Image"] for item in json.loads(self.run("docker", "inspect", *container_ids)))
        protected.add(deployed["image_id"])
        retired = self.read_state("retired-images.json", {"images": []})["images"]
        candidates = set(retired) | {item["image_id"] for item in remove}
        image_ids = sorted(set(self.run("docker", "image", "ls", "-aq", "--no-trunc").split()))
        inventory = json.loads(self.run("docker", "image", "inspect", *image_ids)) if image_ids else []
        images = []
        for info in inventory:
            if info["Id"] not in candidates or info["Id"] in protected:
                continue
            digests = info.get("RepoDigests") or []
            tags = info.get("RepoTags") or []
            if any(not IMAGE_ID.fullmatch(d.partition("@")[2]) for d in digests):
                raise RuntimeError("Invalid Docker repository digest; cleanup refused")
            repos = {d.partition("@")[0] for d in digests} | {t.rpartition(":")[0] for t in tags}
            source = (info.get("Config", {}).get("Labels") or {}).get("org.opencontainers.image.source")
            if source != SOURCE or not repos or not repos <= self.retained_repositories:
                continue
            images.append(info["Id"])
        return {"keep_backups": keep, "remove_backups": remove, "remove_images": images,
                "protected_images": sorted(protected), "retired_images": sorted(candidates.intersection(image_ids)),
                "policy": {"keep_count": self.keep_count, "keep_days": self.keep_days}}

    def cleanup(self, dry_run=False):
        if dry_run:
            plan = self.retention_plan()
            print(json.dumps(plan, indent=2))
            return plan
        report = {"started_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
                  "deleted_backups": [], "deleted_images": []}
        try:
            plan = self.retention_plan()
            report["plan"] = plan
            # Persist image IDs before deleting their last backup reference, so failed
            # image deletions can be retried after a later successful upgrade.
            write_json(self.state / "retired-images.json", {"images": plan["retired_images"]})
            for item in plan["remove_backups"]:
                shutil.rmtree(item["directory"])
                report["deleted_backups"].append(item["directory"])
                print("Cleanup removed backup: " + item["directory"], flush=True)
            # Re-evaluate references after backup deletion, before touching images.
            for image in self.retention_plan()["remove_images"]:
                self.run("docker", "image", "rm", image)
                report["deleted_images"].append(image)
                print("Cleanup removed image: " + image, flush=True)
            remaining = set(plan["retired_images"]) - set(report["deleted_images"])
            write_json(self.state / "retired-images.json", {"images": sorted(remaining)})
        except Exception as error:
            report["error"] = str(error)
            raise
        finally:
            write_json(self.state / "cleanup-last.json", report)
        print("Cleanup completed: " + str(len(report["deleted_backups"])) + " backups, "
              + str(len(report["deleted_images"])) + " images", flush=True)
        return report

    def restore(self, previous_image):
        record, manifest = self.backup_metadata(self.backup.parent)
        if sha256(self.backup) != manifest["sha256"]:
            raise RuntimeError("Backup checksum mismatch; maintenance stays active")
        image = record["previous_image_id"]
        if image != previous_image or json.loads(self.run("docker", "image", "inspect", image))[0]["Id"] != image:
            raise RuntimeError("Recovery image ID mismatch")
        # Stage on the application filesystem so publishing the restored tree is a rename.
        with tempfile.TemporaryDirectory(prefix=".renewlet-restore-", dir=self.app.parent) as stage:
            member = str(self.app.relative_to("/"))
            self.run("tar", "--acls", "--xattrs", "-xpf", str(self.backup), "-C", stage, "--", member, timeout=300)
            restored = Path(stage) / member
            required = [self.compose_file, Path("data/data.db")]
            if manifest["snapshot"]["env_present"]:
                required.append(Path(".env"))
            if any(not (restored / path).is_file() or (restored / path).is_symlink() for path in required):
                raise RuntimeError("Backup lacks required application files")
            self.pin(restored, image)
            shutil.move(str(self.app), str(self.backup.parent / "failed-application"))
            restored.rename(self.app)

    def pin(self, app, image, maintenance=False):
        service = {"image": image, "pull_policy": "never"}
        if maintenance:
            # Pause outbound notification cron until candidate verification commits.
            service["environment"] = {"NOTIFICATION_SCHEDULER_ENABLED": "false"}
        write_json(app / self.overlay.name, {"services": {self.service: service}})

    def update(self, dry_run=False, retry=False):
        if os.path.lexists(self.pending) or os.path.lexists(self.marker):
            raise RuntimeError("Unfinished deployment; inspect pending.json and recover before retrying")
        candidate = self.candidate()
        old = self.running_identity()
        same_content = all(candidate[key] == old[key] for key in ("image_id", "version", "commit"))
        same_channel = old["image"].partition("@")[0] == self.repo
        if same_content and (candidate["image"] == old["image"] or (old["image"] and not same_channel)):
            print("Already running the published image content")
            return
        if not retry and version_tuple(candidate["version"]) <= version_tuple(old["version"]):
            raise RuntimeError("Release channel would downgrade or replace an existing version")
        if not retry and self.failed_candidate(candidate):
            raise RuntimeError("This digest previously failed; inspect logs and explicitly retry")
        compose_path = self.app / self.compose_file
        if not compose_path.is_file() or compose_path.resolve() != compose_path:
            raise RuntimeError("Expected a local Compose file")
        _, running_info = self.running_container()
        self.verify_runtime_layout(running_info)
        print("Candidate " + candidate["version"] + " " + candidate["image"], flush=True)
        if dry_run:
            return
        journal = {"candidate": candidate, "previous": old, "phase": "prepared"}
        write_json(self.pending, journal)
        self.marker.touch(mode=0o644)
        os.chmod(self.marker, 0o644)
        stopped = changed = False
        self.backup = self.snapshot = None
        try:
            self.verify_maintenance()
            stopped = True
            self.compose("stop", "-t", "45", self.service)
            self.snapshot = self.data_snapshot()
            self.make_backup(old["image_id"])
            write_json(self.pending, {**journal, "backup": str(self.backup), "phase": "backed_up"})
            changed = True
            self.pin(self.app, candidate["image"], maintenance=True)
            self.compose("up", "-d", "--no-deps", "--pull", "never", self.service)
            self.wait_healthy(candidate)
            self.verify_data()
            self.pin(self.app, candidate["image"])
            self.compose("up", "-d", "--no-deps", "--pull", "never", self.service)
            self.wait_healthy(candidate)
            write_json(self.state / "deployed.json", {**candidate, "backup": str(self.backup), "updated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z")})
            self.clear_failed_candidate(candidate)
        except Exception:
            self.finish_backup("failed")
            if stopped:
                if changed:
                    self.compose("stop", "-t", "45", self.service)
                    self.restore(old["image_id"])
                    self.compose("up", "-d", "--no-deps", "--pull", "never", self.service)
                else:
                    # A pull may already have moved stable. Restart the existing container.
                    self.compose("start", self.service)
                self.wait_healthy(old)
                if self.snapshot is not None:
                    self.verify_data()
            if changed:
                # A failed fsync can report an error after deployed.json was already replaced.
                if "backup" in old:
                    write_json(self.state / "deployed.json", old)
                else:
                    (self.state / "deployed.json").unlink(missing_ok=True)
            failures = self.read_state("failed.json", {"releases": []})["releases"]
            write_json(self.state / "failed.json", {"releases": [r for r in failures if r != candidate] + [candidate]})
            self.pending.unlink()
            self.marker.unlink()
            raise
        self.finish_backup("success")
        self.pending.unlink()
        self.marker.unlink()
        print("Deployment healthy; maintenance ended; backup: " + str(self.backup), flush=True)
        try:
            self.cleanup()
        except Exception as error:
            # Cleanup is not part of the deployment transaction. Never roll back
            # healthy application data because maintenance cleanup failed.
            print("Cleanup skipped/failed; deployment remains healthy: " + str(error), file=sys.stderr, flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", default="/etc/renewlet-update/config.json")
    parser.add_argument("--dry-run", action="store_true", help="Download and validate only, without stopping the app")
    parser.add_argument("--cleanup-dry-run", action="store_true", help="Preview retention under the update lock; no pull, update or deletion")
    parser.add_argument("--switch-channel", choices=("acr", "ghcr"))
    parser.add_argument("--status", action="store_true")
    parser.add_argument("--retry", action="store_true", help="Explicitly allow a failed digest, downgrade or same-version replacement")
    args = parser.parse_args()
    if args.cleanup_dry_run and (args.dry_run or args.retry or args.switch_channel or args.status):
        parser.error("--cleanup-dry-run cannot be combined with other modes")
    if args.status and (args.dry_run or args.retry or args.switch_channel):
        parser.error("--status cannot be combined with other modes")
    if args.switch_channel and args.retry:
        parser.error("--retry cannot be combined with --switch-channel")
    os.umask(0o077)
    with Path(args.config).open() as stream:
        config_stat = os.fstat(stream.fileno())
        updater = Updater(json.load(stream), args.config)
    # nginx workers must be able to stat the marker, but state files stay private.
    os.chmod(updater.state, 0o755)
    with (updater.state / "update.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            if args.switch_channel or args.status or args.cleanup_dry_run or args.dry_run or args.retry:
                raise RuntimeError("Another deployment is active")
            print("Another deployment is active")
            return
        if not os.path.samestat(config_stat, os.stat(args.config)):
            raise RuntimeError("Configuration changed while acquiring update.lock; retry")
        if args.status:
            print(json.dumps(updater.status(), ensure_ascii=False, indent=2))
        elif args.switch_channel:
            updater.switch_channel(args.switch_channel, args.dry_run)
        elif args.cleanup_dry_run:
            updater.cleanup(dry_run=True)
        else:
            updater.update(args.dry_run, args.retry)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print("Deployment failed: " + str(error), file=sys.stderr)
        sys.exit(1)
