import contextlib
import copy
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import secrets
import sqlite3
import subprocess
import tempfile
import unittest
from unittest.mock import Mock, patch

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("renewlet_update", HERE / "renewlet-update.py")
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
GNU_TAR = "GNU tar" in subprocess.check_output(["tar", "--version"], text=True)


class DeploymentTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name).resolve()
        self.config = json.loads((HERE / "config.example.json").read_text())
        self.config.update(app_dir=str(root / "app"), state_dir=str(root / "state"),
                           backup_dir=str(root / "backups"), backup_paths=[])
        del self.config["root_url"]
        self.config_path = root / "config.json"
        m.write_json(self.config_path, self.config)
        self.u = m.Updater(self.config, self.config_path)
        self.data = self.u.app / "data"
        self.data.mkdir(parents=True)
        (self.u.app / "docker-compose.yml").write_text("services: {}\n")
        self.key = secrets.token_hex(16)
        self.env = self.u.app / ".env"
        self.env.write_text(f'PB_ENCRYPTION_KEY="{self.key}"\n')
        self.file = self.data / "storage" / "data.db"
        self.file.parent.mkdir()
        self.file.write_bytes(b"binary\x00file")
        self.file.chmod(0o640)
        self.sql("CREATE TABLE users(id); CREATE TABLE subscriptions(id); INSERT INTO subscriptions VALUES (1)")
        with sqlite3.connect(self.data / "auxiliary.db") as db:
            db.execute("CREATE TABLE logs (id)")
        self.old, self.new = [dict(image_id="sha256:" + ch * 64, version=version, commit=ch * 40,
                                   image=self.u.repo + "@sha256:" + ch * 64)
                              for version, ch in (("0.1.0", "a"), ("0.2.0", "b"))]
        self.active = self.old
        self.events = []
        self.overlays = []
        self.container_mounts = [{"Type": "bind", "Source": str(self.data), "Destination": "/pb_data"}]
        self.container_env = [f"PB_ENCRYPTION_KEY={self.key}"]
        self.container_ports = {"3000/tcp": [{"HostIp": "127.0.0.1", "HostPort": "3000"}]}
        self.clean = Mock()
        self.u.cleanup = self.clean
        self.u.compose = self.compose
        self.u.run = self.command
        self.u.check_health = Mock()
        self.u.verify_maintenance = Mock()
        self.output = io.StringIO()
        redirect = contextlib.redirect_stdout(self.output)
        redirect.__enter__()
        self.addCleanup(redirect.__exit__, None, None, None)

    def sql(self, statements):
        with sqlite3.connect(self.data / "data.db") as db:
            db.executescript(statements)

    def compose(self, *args):
        self.events.append(args[0])
        self.assertIn("web", args)
        if args[0] == "up":
            service_cfg = json.loads(self.u.overlay.read_text())["services"]["web"]
            self.overlays.append(service_cfg)
            ref = service_cfg["image"]
            self.active = self.old if ref == self.old["image_id"] else self.new
        return "container"

    def info(self, release):
        labels = {"org.opencontainers.image." + k: v for k, v in
                  (("source", m.SOURCE), ("revision", release["commit"]), ("version", release["version"]))}
        return dict(Id=release["image_id"], Os="linux", Architecture="amd64",
                    RepoDigests=[release["image"]], Config={"Labels": labels})

    def command(self, *args, **kwargs):
        if args[:2] == ("docker", "pull"):
            self.events.append("pull")
            return ""
        if args[:2] == ("docker", "inspect"):
            return json.dumps([{
                "Image": self.active["image_id"],
                "Config": {"Image": self.active["image"], "Env": self.container_env},
                "Mounts": self.container_mounts,
                "HostConfig": {"PortBindings": self.container_ports},
            }])
        if args[:3] == ("docker", "image", "inspect"):
            return json.dumps([self.info(self.new if args[3].endswith(":stable") else self.active
                                         if args[3] == self.active["image_id"] else self.old)])
        if args[0] == "tar":
            if args[1] == "--compare" and not GNU_TAR:
                # BSD tar can create and extract the real archive, but lacks GNU compare.
                return ""
            return m.Updater.run(self.u, *args, **kwargs)
        raise AssertionError(args)

    def test_successful_update_and_verified_noop(self):
        def cleanup():
            self.assertFalse(self.u.marker.exists() or self.u.pending.exists())
        self.clean.side_effect = cleanup
        self.u.update(dry_run=True)
        self.assertNotIn("stop", self.events)
        self.u.update()
        self.assertEqual(self.overlays[0].get("environment"), {"NOTIFICATION_SCHEDULER_ENABLED": "false"})
        self.assertEqual(json.loads(self.u.overlay.read_text())["services"]["web"],
                         {"image": self.new["image"], "pull_policy": "never"})
        self.assertEqual(self.u.read_state("deployed.json")["image_id"], self.new["image_id"])
        record = json.loads((self.u.backup.parent / "retention.json").read_text())
        self.assertEqual((record["status"], record["archive_sha256"]), ("success", m.sha256(self.u.backup)))
        self.events.clear()
        self.u.update()
        self.assertNotIn("stop", self.events)
        self.clean.assert_called_once()
        self.assert_private_metadata()

    def assert_private_metadata(self):
        self.assertEqual(self.u.snapshot["key_sha256"], hashlib.sha256(self.key.encode()).hexdigest())
        for directory in (self.u.state, self.u.backups):
            for path in directory.rglob("*.json"):
                self.assertNotIn(self.key, path.read_text())
        self.assertNotIn(self.key, self.output.getvalue())

    def test_gate_failure_never_stops_service(self):
        self.u.verify_maintenance.side_effect = RuntimeError("gate inactive")
        with self.assertRaisesRegex(RuntimeError, "gate inactive"):
            self.u.update()
        self.assertNotIn("stop", self.events)
        self.assertFalse(self.u.marker.exists() or self.u.pending.exists())

    def test_tls_gate_requires_both_status_and_private_header(self):
        public = Mock()
        verify = lambda: m.Updater.verify_maintenance(self.u)
        with patch.object(m.ssl, "create_default_context") as tls, patch.object(m.urllib.request, "build_opener", return_value=public):
            for code, header in ((503, "1"), (503, None), (502, "1"), (302, "1"), (200, "1")):
                public.open.side_effect = None if code == 200 else m.urllib.error.HTTPError(
                    self.config["public_health_url"], code, "test response", {"X-Renewlet-Maintenance": header}, None)
                if (code, header) == (503, "1"):
                    verify()
                else:
                    with self.assertRaisesRegex(RuntimeError, "gate is not active"):
                        verify()
                tls.assert_called_with(cafile=self.config["ca_file"])
        with self.assertRaisesRegex(ValueError, "HTTPS"):
            m.Updater({**self.config, "public_health_url": "http://example.invalid/health"})

    def test_config_traversal_overlap_and_service_override(self):
        for change in ({"compose_file": "../other.yml"}, {"state_dir": str(self.data / "state")},
                       {"backup_dir": str(self.u.app.parent)}, {"app_dir": "/"}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                m.Updater({**self.config, **change})
        custom = m.Updater({**self.config, "compose_file": "compose.yaml", "service_name": "custom"})
        custom.run = Mock()
        custom.compose("ps", "-q", custom.service)
        self.assertIn(str(custom.app / "compose.yaml"), custom.run.call_args.args)
        self.assertEqual(custom.run.call_args.args[-1], "custom")

    def test_backup_failure_restarts_original_container(self):
        with patch.object(self.u, "make_backup", side_effect=RuntimeError("tar failed")):
            with self.assertRaisesRegex(RuntimeError, "tar failed"):
                self.u.update()
        self.assertIn("start", self.events)
        self.assertNotIn("up", self.events)
        self.assertFalse(self.u.overlay.exists())
        self.clean.assert_not_called()

    def test_regressions_restore_real_archive_and_quarantine_failed_digest(self):
        def damage(identity):
            if identity != self.new:
                return
            self.assertNotIn(self.key, self.u.pending.read_text())
            if failure == "health":
                raise RuntimeError("health regression")
            if failure == "row":
                self.sql("DELETE FROM subscriptions")
            elif failure == "table":
                self.sql("DROP TABLE subscriptions")
            elif failure == "file":
                self.file.unlink()
            elif failure == "key":
                self.env.write_text("PB_ENCRYPTION_KEY=replaced\n")
            elif failure == "env":
                self.env.unlink()
        for failure in ("health", "row", "table", "file", "key", "env"):
            with self.subTest(failure=failure), patch.object(self.u, "wait_healthy", side_effect=damage):
                with self.assertRaises(RuntimeError):
                    self.u.update(retry=True)
                self.assertEqual(self.u.data_snapshot(), self.u.snapshot)
                self.assertEqual(self.file.stat().st_mode & 0o777, 0o640)
                self.assertTrue((self.u.backup.parent / "failed-application").is_dir())
                self.assertEqual(json.loads(self.u.overlay.read_text())["services"]["web"],
                                 {"image": self.old["image_id"], "pull_policy": "never"})
                self.assertFalse(self.u.marker.exists() or self.u.pending.exists())
                self.assert_private_metadata()
        with self.assertRaisesRegex(RuntimeError, "previously failed"):
            self.u.update()
        self.clean.assert_not_called()
        self.u.update(retry=True)
        self.clean.assert_called_once()

    def test_restore_missing_dotenv_keeps_failed_tree_and_blocks_updates(self):
        run = self.u.run
        def lose_env(*args, **kwargs):
            result = run(*args, **kwargs)
            if args[0] == "tar" and "-xpf" in args:
                stage = Path(args[args.index("-C") + 1])
                (stage / self.u.app.relative_to("/") / ".env").unlink()
            return result
        self.u.run = lose_env
        self.u.wait_healthy = Mock(side_effect=RuntimeError("candidate failed"))
        with self.assertRaisesRegex(RuntimeError, "lacks required"):
            self.u.update()
        self.assertTrue(self.env.is_file())
        self.assertTrue(self.u.marker.exists() and self.u.pending.exists())

    def test_corrupt_archive_leaves_recovery_fail_closed(self):
        def corrupt(identity):
            self.u.backup.write_bytes(b"damaged")
            raise RuntimeError("candidate failed")
        self.u.wait_healthy = corrupt
        with self.assertRaisesRegex(RuntimeError, "checksum mismatch"):
            self.u.update()
        self.assertTrue(self.u.pending.exists() and self.u.marker.exists())
        self.assertIn("backup", self.u.read_state("pending.json"))
        with self.assertRaisesRegex(RuntimeError, "Unfinished"):
            self.u.update(retry=True)
        self.clean.assert_not_called()

    def test_same_version_and_downgrade_require_explicit_retry(self):
        for version in ("0.1.0", "0.0.9"):
            self.new["version"] = version
            with self.assertRaisesRegex(RuntimeError, "downgrade or replace"):
                self.u.update(dry_run=True)
            self.u.update(dry_run=True, retry=True)
        self.assertNotIn("stop", self.events)

    def test_candidate_checks_platform_labels_digest_and_semver(self):
        good = self.info(self.new)
        for field, value in (("Architecture", "arm64"), ("Os", "windows"), ("Id", "tag"),
                             ("RepoDigests", []), ("RepoDigests", [self.u.repo + "@sha256:bad"]),
                             ("source", "upstream"), ("revision", "HEAD"), ("version", "01.1.0"),
                             ("version", "0.0.0"), ("version", "1.0.0-01")):
            info = copy.deepcopy(good)
            if field in info:
                info[field] = value
            else:
                info["Config"]["Labels"]["org.opencontainers.image." + field] = value
            with self.subTest(field=field, value=value), patch.object(self.u, "run", return_value=json.dumps([info])):
                with self.assertRaises((ValueError, RuntimeError)):
                    self.u.candidate()
        versions = ["1.0.0-alpha", "1.0.0-alpha.2", "1.0.0-alpha.10", "1.0.0-beta", "1.0.0+build"]
        self.assertEqual(sorted(reversed(versions), key=m.version_tuple), versions)

    def test_snapshot_scope_and_key_parsing(self):
        for quote in ("'", '"', ""):
            self.env.write_text(f"export PB_ENCRYPTION_KEY = {quote}{self.key}{quote} # deployment\n")
            snapshot = self.u.data_snapshot()
            self.assertEqual(set(snapshot["counts"]), {"users", "subscriptions"})
            self.assertEqual(list(snapshot["files"]), ["storage/data.db"])
            self.assertEqual(snapshot["key_sha256"], hashlib.sha256(self.key.encode()).hexdigest())
        self.env.unlink()
        self.assertIsNone(self.u.data_snapshot()["key_sha256"])
        (self.data / "auxiliary.db").write_bytes(b"not sqlite")
        with self.assertRaises(sqlite3.DatabaseError):
            self.u.data_snapshot()
        (self.data / "auxiliary.db").unlink()
        self.sql("DROP TABLE users")
        with self.assertRaisesRegex(RuntimeError, "users"):
            self.u.data_snapshot()

    def test_runtime_probes_require_binary_setup_ready_and_root(self):
        self.u.running_container = Mock(return_value=("container", {"Image": self.old["image_id"]}))
        self.u.run = Mock(return_value=json.dumps(self.old))
        check = lambda: m.Updater.check_health(self.u, self.old)
        def probe(ready=True, setup=False, html=b'<div id="root">', status=200):
            bodies = [json.dumps({"ok": ready}).encode(),
                      json.dumps({"ok": True, "data": {"setupRequired": setup}}).encode(), html]
            responses = [io.BytesIO(body) for body in bodies]
            for response in responses:
                response.status = status
            self.u.http.open = Mock(side_effect=responses)
        probe()
        check()
        self.u.run.assert_called_once_with("docker", "exec", "container", "/renewlet", "--version-json")
        self.assertEqual(self.u.http.open.call_args.args[0], "http://127.0.0.1:3000/")
        for kwargs in ({"ready": 1}, {"setup": True}, {"setup": None}, {"html": b""}, {"status": 201}):
            probe(**kwargs)
            with self.assertRaises(RuntimeError):
                check()
        self.u.run.return_value = json.dumps(self.new)
        with self.assertRaisesRegex(RuntimeError, "binary"):
            check()

    def test_channel_switch_same_content_higher_release_and_blocked(self):
        ghcr = self.config["image_repositories"]["ghcr"]
        target = {**self.old, "image": ghcr + "@" + self.old["image_id"]}
        with patch.object(self.u, "candidate", return_value=target):
            self.u.switch_channel("ghcr", dry_run=True)
            self.assertNotEqual(json.loads(self.config_path.read_text())["image_repository"], ghcr)
            self.u.switch_channel("ghcr")
            self.assertEqual(json.loads(self.config_path.read_text())["image_repository"], ghcr)
            self.assertEqual(len(list(self.u.state.glob("config-before-switch-*.json"))), 1)
        with patch.object(self.u, "candidate", return_value=self.new):
            self.u.switch_channel("acr")
            m.write_json(self.u.state / "failed.json", {"releases": [self.new]})
            with self.assertRaisesRegex(RuntimeError, "previously failed"):
                self.u.switch_channel("ghcr")
            self.new["version"] = "0.0.9"
            with self.assertRaisesRegex(RuntimeError, "downgrade"):
                self.u.switch_channel("ghcr")
        self.assertNotIn("stop", self.events)
        self.assertNotIn("up", self.events)

    def test_status_and_busy_lock_through_cli(self):
        argv = ["renewlet-update", "--config", str(self.config_path), "--status"]
        previous_umask = os.umask(0o077)
        self.addCleanup(os.umask, previous_umask)
        with patch.object(m.sys, "argv", argv), patch.object(m, "Updater", return_value=self.u):
            m.main()
            status = json.loads(self.output.getvalue())
            self.assertTrue(status["running_verified"])
            self.assertEqual(status["selected_channel"], "acr")
            self.assertNotIn("pull", self.events)
            with (self.u.state / "update.lock").open("a") as lock:
                m.fcntl.flock(lock, m.fcntl.LOCK_EX)
                with self.assertRaisesRegex(RuntimeError, "Another deployment"):
                    m.main()

    def test_runtime_layout_rejects_bad_mount_key_or_port_before_stop(self):
        self.container_mounts = [{"Type": "volume", "Source": "/var/lib/docker/volumes/pb", "Destination": "/pb_data"}]
        with self.assertRaisesRegex(RuntimeError, "bind-mount app_dir/data"):
            self.u.update(dry_run=True)
        self.container_mounts = [{"Type": "bind", "Source": str(self.data), "Destination": "/pb_data"}]
        self.container_env = ["PB_ENCRYPTION_KEY=" + "0" * 32]
        with self.assertRaisesRegex(RuntimeError, "PB_ENCRYPTION_KEY differs"):
            self.u.update(dry_run=True)
        self.container_env = [f"PB_ENCRYPTION_KEY={self.key}"]
        self.container_ports = {"3000/tcp": [{"HostIp": "0.0.0.0", "HostPort": "3000"}]}
        with self.assertRaisesRegex(RuntimeError, "loopback"):
            self.u.update(dry_run=True)
        self.assertNotIn("stop", self.events)

    def test_retry_success_clears_failed_record_and_allows_same_image_channel_switch(self):
        m.write_json(self.u.state / "failed.json", {"releases": [self.new]})
        self.u.update(retry=True)
        self.assertFalse((self.u.state / "failed.json").exists())
        ghcr = self.config["image_repositories"]["ghcr"]
        with patch.object(self.u, "candidate", return_value={**self.new, "image": ghcr + "@" + self.new["image_id"]}):
            self.u.switch_channel("ghcr")
        self.assertEqual(json.loads(self.config_path.read_text())["image_repository"], ghcr)

    @unittest.skipUnless(GNU_TAR, "GNU tar --compare requires a Linux test host")
    def test_gnu_compare_detects_changed_archive_member(self):
        self.u.update()
        self.file.write_bytes(b"changed")
        with self.assertRaises(subprocess.CalledProcessError):
            self.u.run("tar", "--compare", "-f", str(self.u.backup), "-C", "/")


if __name__ == "__main__":
    unittest.main()
