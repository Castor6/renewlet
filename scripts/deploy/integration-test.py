#!/usr/bin/env python3
"""Run a disposable Linux/amd64 Docker, PocketBase and HTTPS Nginx upgrade drill."""

from contextlib import ExitStack
import importlib.util
import json
import os
from pathlib import Path
import platform
import secrets
import shutil
import socket
import ssl
import subprocess
import tempfile
import time
import urllib.request
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("renewlet_update", HERE / "renewlet-update.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


def run(*args):
    return subprocess.run(args, check=True, text=True, stdout=subprocess.PIPE).stdout.strip()


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def wait_http(url, context=None):
    for attempt in range(60):
        try:
            with urllib.request.urlopen(url, timeout=3, context=context) as response:
                if response.status == 200:
                    return
        except OSError:
            if attempt == 59:
                raise
        time.sleep(1)
    raise RuntimeError("Timed out waiting for " + url)


def main():
    if os.geteuid() or platform.system() != "Linux" or platform.machine() != "x86_64":
        raise RuntimeError("Run as root on a Linux amd64 test host")
    for tool in ("git", "docker", "nginx", "openssl", "tar"):
        if not shutil.which(tool):
            raise RuntimeError(tool + " is required")
    if "GNU tar" not in run("tar", "--version"):
        raise RuntimeError("GNU tar is required")
    run("docker", "compose", "version")
    os.umask(0o077)
    checkout = HERE.parents[1]
    project = "renewlet-drill-" + secrets.token_hex(6)
    commit = run("git", "-C", str(checkout), "rev-parse", "HEAD")
    with ExitStack() as cleanup:
        root = Path(cleanup.enter_context(tempfile.TemporaryDirectory(prefix=project)))
        root.chmod(0o755)
        registry = run("docker", "run", "-d", "--name", project, "-p", "127.0.0.1::5000", "registry:2")
        cleanup.callback(run, "docker", "rm", "-fv", registry)
        address = run("docker", "port", registry, "5000/tcp")
        wait_http("http://" + address + "/v2/")
        repo = address + "/" + project + "/renewlet"
        for version, tag in (("0.1.0", "previous"), ("0.2.0", "stable")):
            image = repo + ":" + tag
            run("docker", "build", "--platform", "linux/amd64", "--build-arg", "VERSION=" + version,
                "--build-arg", "COMMIT=" + commit, "--build-arg", "BUILD_TIME=2026-01-01T00:00:00Z",
                "--label", "renewlet.drill=" + project, "-t", image, str(checkout))
            cleanup.callback(run, "docker", "image", "rm", image)
            run("docker", "push", image)

        app = root / "app"
        (app / "data").mkdir(parents=True)
        (app / ".env").write_text("PB_ENCRYPTION_KEY=" + secrets.token_hex(16) + "\n")
        compose = app / "docker-compose.yml"
        base_port = f"127.0.0.1:{free_port()}"
        compose.write_text(json.dumps({"name": project, "services": {"web": {
            "image": repo + ":previous", "env_file": [".env"],
            "ports": [base_port + ":3000"], "volumes": ["./data:/pb_data"]}}}))
        # Teardown must still work if an interrupted restore has moved the application directory.
        teardown = root / "teardown.json"
        teardown.write_text(json.dumps({"services": {"web": {"image": repo + ":previous"}}}))
        cleanup.callback(run, "docker", "compose", "-p", project, "-f", str(teardown), "down", "--volumes")
        run("docker", "compose", "-f", str(compose), "up", "-d", "web")
        base = "http://" + base_port
        wait_http(base + "/api/app/ready")
        credentials = {"email": "admin@example.invalid", "password": secrets.token_hex(16)}

        def post(path, payload):
            request = urllib.request.Request(base + path, data=json.dumps(payload).encode(),
                                             headers={"Content-Type": "application/json", "Origin": base})
            with urllib.request.urlopen(request, timeout=10) as response:
                assert json.load(response)["ok"] is True

        post("/api/app/setup", {**credentials, "name": "Drill Admin"})
        sentinel = app / "data" / "sentinel.bin"
        sentinel.write_bytes(b"original\x00content")
        port = free_port()
        cert = root / "cert.pem"
        run("openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
            "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1",
            "-keyout", str(root / "key.pem"), "-out", str(cert))
        config = {"app_dir": str(app), "state_dir": str(root / "state"), "backup_dir": str(root / "backups"),
                  "image_repository": repo, "ready_url": base + "/api/app/ready", "status_url": base + "/api/app/status",
                  "public_health_url": f"https://127.0.0.1:{port}/api/app/health", "ca_file": str(cert)}
        updater = module.Updater(config)
        updater.state.chmod(0o755)
        gate = (HERE / "maintenance.nginx.conf").read_text().replace("/var/lib/renewlet-update/maintenance", str(updater.marker))
        nginx_conf = root / "nginx.conf"
        nginx_conf.write_text(f"""pid {root}/nginx.pid;
error_log {root}/nginx-error.log;
events {{ worker_connections 64; }}
http {{ access_log off; server {{ listen 127.0.0.1:{port} ssl;
ssl_certificate {cert}; ssl_certificate_key {root}/key.pem;
{gate}
location / {{ proxy_pass {base}; }}
}} }}
""")
        nginx = subprocess.Popen(["nginx", "-p", str(root), "-c", str(nginx_conf), "-g", "daemon off;"])
        cleanup.callback(nginx.wait, timeout=10)
        cleanup.callback(nginx.terminate)
        context = ssl.create_default_context(cafile=str(cert))
        wait_http(config["public_health_url"], context)

        def inject_damage(identity):
            module.Updater.wait_healthy(updater, identity)
            if identity["version"] == "0.2.0":
                sentinel.write_bytes(b"damaged")

        with patch.object(updater, "wait_healthy", side_effect=inject_damage):
            try:
                updater.update()
            except RuntimeError as error:
                if "file missing or changed" not in str(error):
                    raise
            else:
                raise AssertionError("Damaged candidate passed")
        assert not updater.marker.exists() and not updater.pending.exists()
        assert (updater.backup.parent / "failed-application/data/sentinel.bin").read_bytes() == b"damaged"
        assert sentinel.read_bytes() == b"original\x00content"
        assert updater.running_identity()["version"] == "0.1.0"
        post("/api/app/auth/login", credentials)
        wait_http(config["public_health_url"], context)

        updater = module.Updater(config)
        updater.update(retry=True)
        assert updater.running_identity()["version"] == "0.2.0"
        assert not updater.marker.exists() and not updater.pending.exists()
        assert updater.read_state("deployed.json")["image"].startswith(repo + "@sha256:")
        updater.verify_data()
        post("/api/app/auth/login", credentials)
        wait_http(config["public_health_url"], context)
        print("PASS: HTTPS gate, PocketBase rollback, login and immutable digest upgrade")


if __name__ == "__main__":
    main()
