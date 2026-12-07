"""Kaggle owns PostgreSQL; the repository load CLI owns each app/Locust run.

No Docker, systemd, tunnel or second copy of the workload is used. Installation
requires Internet and root (or passwordless sudo) on Debian/Ubuntu. This module
is also importable by messenger_load.ipynb; it does nothing on import.
"""
from __future__ import annotations

import argparse
import contextlib
import hashlib
import json
import os
import pathlib
import platform
import pwd
import re
import secrets
import shutil
import signal
import subprocess
import sys
import tarfile
import time
import urllib.parse
import urllib.request


REPOSITORY = "https://github.com/tuld1806/messenger.git"
NODE_VERSION = "24.23.0"
PYTHON_VERSION = "3.10.19"
SCENARIOS = ("read-api", "shared-rooms-chat", "hot-room-chat")


def command(args, *, cwd=None, env=None, input_text=None):
    """Never log the environment, SQL input or secret connection URLs."""
    argv = [str(value) for value in args]
    process = subprocess.Popen(argv, cwd=cwd, env=env, text=True, start_new_session=True,
                               stdin=subprocess.PIPE if input_text is not None else subprocess.DEVNULL,
                               stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    try:
        output, _ = process.communicate(input_text)
    except BaseException:
        # Notebook interrupts may target only the kernel. Close the command and
        # its descendants explicitly, using only the process group we created.
        if process.poll() is None:
            with contextlib.suppress(ProcessLookupError):
                os.killpg(process.pid, signal.SIGTERM)
            try:
                process.communicate(timeout=20)
            except subprocess.TimeoutExpired:
                with contextlib.suppress(ProcessLookupError):
                    os.killpg(process.pid, signal.SIGKILL)
                process.communicate()
        raise
    if process.returncode:
        raise subprocess.CalledProcessError(process.returncode, argv, output=output)
    return output.strip()


def checkout_source(workspace, commit):
    if not re.fullmatch(r"[0-9a-f]{40}", commit):
        raise ValueError("Supply the full 40-character refactor-4 commit, not HEAD or a branch.")
    repo = pathlib.Path(workspace).resolve() / "source"
    repo.mkdir(parents=True, exist_ok=True)
    if not (repo / ".git").exists():
        if list(repo.iterdir()):
            raise RuntimeError("Source directory is not empty; refusing to overwrite it.")
        command(["git", "init", repo])
        command(["git", "-C", repo, "remote", "add", "origin", REPOSITORY])
    if command(["git", "-C", repo, "remote", "get-url", "origin"]) != REPOSITORY:
        raise RuntimeError("Existing source remote does not match tuld1806/messenger.")
    if command(["git", "-C", repo, "status", "--porcelain"]):
        raise RuntimeError("Existing checkout is dirty; refusing to discard changes.")
    command(["git", "-C", repo, "fetch", "--depth", "1", "origin", commit])
    command(["git", "-C", repo, "checkout", "--detach", commit])
    if command(["git", "-C", repo, "rev-parse", "HEAD"]) != commit:
        raise RuntimeError("Checkout commit mismatch.")
    return repo


def download(url, target):
    request = urllib.request.Request(url, headers={"User-Agent": "messenger-kaggle-load/1"})
    with urllib.request.urlopen(request, timeout=120) as response, open(target, "wb") as output:
        shutil.copyfileobj(response, output)


def extract(archive, destination):
    with tarfile.open(archive, "r:*") as source:
        # These toolchain archives are downloaded from their official publisher.
        # Still reject escaping paths/symlinks before extracting.
        for member in source.getmembers():
            if not (destination / member.name).resolve().is_relative_to(destination.resolve()):
                raise RuntimeError("Unsafe archive path.")
            if member.issym() or member.islnk():
                target = (destination / member.name).parent / member.linkname
                if not target.resolve().is_relative_to(destination.resolve()):
                    raise RuntimeError("Unsafe archive link.")
        source.extractall(destination)


class KaggleLoad:
    def __init__(self, repo, workspace, commit, *, run_prefix=None):
        self.repo = pathlib.Path(repo).resolve()
        self.root = pathlib.Path(workspace).resolve()
        if not self.root.is_relative_to(pathlib.Path("/kaggle/working")) or self.root == pathlib.Path("/kaggle/working"):
            raise ValueError("Use a dedicated workspace under /kaggle/working.")
        self.root.mkdir(parents=True, exist_ok=True)
        if (self.root / "kaggle-matrix-status.json").exists() or (self.root / "postgres").exists() or (self.root / "artifacts/load").exists():
            raise RuntimeError("Workspace already has run state; use a new workspace and select a subset with fresh run IDs.")
        self.run_prefix = run_prefix or f"kaggle-v2-{secrets.token_hex(4)}"
        if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,29}", self.run_prefix):
            raise ValueError("Run prefix must be 1..30 lowercase letters, digits, hyphens or underscores.")
        if not re.fullmatch(r"[0-9a-f]{40}", commit):
            raise ValueError("Explicit full commit is required.")
        if command(["git", "-C", self.repo, "rev-parse", "HEAD"]) != commit:
            raise RuntimeError("Current source differs from requested commit.")
        if command(["git", "-C", self.repo, "remote", "get-url", "origin"]) != REPOSITORY:
            raise RuntimeError("Source remote must be tuld1806/messenger.")
        self.commit = commit
        self.pg = None
        self.pg_log = None
        self.env = os.environ.copy()
        self.db_port = 55432
        self.rows = [{"environment": "kaggle", "scenario": scenario, "users": users,
                      "repetition": repeat, "runKey": f"{scenario}-{users}-r{repeat}", "runId": f"{self.run_prefix}-{scenario}-{users}-r{repeat}",
                      "status": "NOT RUN", "reason": "Not executed in this notebook session"}
                     for scenario in SCENARIOS for users in (50, 100) for repeat in (1, 2, 3)]
        with open(self.root / "kaggle-matrix-status.json", "x") as initial:
            initial.write(json.dumps({"commit": self.commit, "measurementVersion": 2, "rows": self.rows}, indent=2) + "\n")

    @property
    def sudo(self):
        return [] if os.geteuid() == 0 else ["sudo", "-n"]

    def write_status(self):
        target = self.root / "kaggle-matrix-status.json"
        temporary = target.with_name(f".{target.name}.{os.getpid()}.tmp")
        try:
            temporary.write_text(json.dumps({"commit": self.commit, "measurementVersion": 2, "rows": self.rows}, indent=2) + "\n")
            os.replace(temporary, target)
        finally:
            temporary.unlink(missing_ok=True)

    def install_tools(self):
        tools = self.root / "tools"
        tools.mkdir(exist_ok=True)
        arch = {"x86_64": "x64", "aarch64": "arm64"}.get(platform.machine())
        if not arch:
            raise RuntimeError("Node archive supports x86_64/aarch64 for this notebook.")
        node_dir = tools / f"node-v{NODE_VERSION}-linux-{arch}"
        if not node_dir.exists():
            archive = tools / "node.tar.xz"
            filename = f"node-v{NODE_VERSION}-linux-{arch}.tar.xz"
            download(f"https://nodejs.org/dist/v{NODE_VERSION}/{filename}", archive)
            checksums = tools / "node-SHASUMS256.txt"
            download(f"https://nodejs.org/dist/v{NODE_VERSION}/SHASUMS256.txt", checksums)
            expected = next(line.split()[0] for line in checksums.read_text().splitlines()
                            if line.split()[-1] == filename)
            if hashlib.sha256(archive.read_bytes()).hexdigest() != expected:
                raise RuntimeError("Node archive checksum mismatch.")
            extract(archive, tools)
        self.env["PATH"] = str(node_dir / "bin") + os.pathsep + self.env["PATH"]
        self.node = node_dir / "bin" / "node"
        self.npm = node_dir / "bin" / "npm"
        if command([self.node, "--version"]) != f"v{NODE_VERSION}":
            raise RuntimeError("Node version mismatch.")

        # PGDG is used explicitly; the notebook's default PostgreSQL may have a different major.
        os_release = dict(line.split("=", 1) for line in pathlib.Path("/etc/os-release").read_text().splitlines() if "=" in line)
        distro = os_release.get("ID", "").strip('"')
        codename = os_release.get("VERSION_CODENAME", "").strip('"')
        if distro not in ("ubuntu", "debian") or not re.fullmatch(r"[a-z]+", codename):
            raise RuntimeError("PGDG bootstrap requires Debian/Ubuntu with VERSION_CODENAME.")
        command(self.sudo + ["apt-get", "update"])
        command(self.sudo + ["apt-get", "install", "-y", "ca-certificates", "curl", "gnupg", "build-essential",
                            "libssl-dev", "zlib1g-dev", "libffi-dev", "libbz2-dev", "liblzma-dev",
                            "libreadline-dev", "libsqlite3-dev", "libncursesw5-dev", "xz-utils"])
        key = tools / "postgresql.asc"
        download("https://www.postgresql.org/media/keys/ACCC4CF8.asc", key)
        command(self.sudo + ["install", "-m", "644", key, "/usr/share/keyrings/messenger-pgdg.asc"])
        pg_source = tools / "messenger-pgdg.list"
        pg_source.write_text(f"deb [signed-by=/usr/share/keyrings/messenger-pgdg.asc] https://apt.postgresql.org/pub/repos/apt {codename}-pgdg main\n")
        command(self.sudo + ["install", "-m", "644", pg_source, "/etc/apt/sources.list.d/messenger-pgdg.list"])
        command(self.sudo + ["apt-get", "update"])
        # Refuse a service-start hook during installation; preserve any existing policy.
        policy = pathlib.Path("/usr/sbin/policy-rc.d")
        saved_policy = tools / "saved-policy-rc.d"
        had_policy = policy.exists()
        if had_policy:
            command(self.sudo + ["cp", "-p", policy, saved_policy])
        deny_policy = tools / "deny-service-start"
        deny_policy.write_text("#!/bin/sh\nexit 101\n")
        try:
            command(self.sudo + ["install", "-m", "755", deny_policy, policy])
            command(self.sudo + ["apt-get", "install", "-y", "postgresql-16", "postgresql-client-16"])
        finally:
            if had_policy:
                command(self.sudo + ["cp", "-p", saved_policy, policy])
            else:
                command(self.sudo + ["rm", "-f", policy])
        self.pg_bin = pathlib.Path("/usr/lib/postgresql/16/bin")
        postgres_version = command([self.pg_bin / "postgres", "--version"])
        if not re.search(r"\b16\.", postgres_version):
            raise RuntimeError("PostgreSQL 16 is required.")

        python = shutil.which("python3.10")
        if python and command([python, "-c", "import platform; print(platform.python_version())"]) != PYTHON_VERSION:
            python = None
        if not python:
            # Use the exact local Docker Python patch, including when the notebook
            # has a different 3.10 patch preinstalled.
            archive = tools / f"Python-{PYTHON_VERSION}.tgz"
            download(f"https://www.python.org/ftp/python/{PYTHON_VERSION}/Python-{PYTHON_VERSION}.tgz", archive)
            extract(archive, tools)
            source = tools / f"Python-{PYTHON_VERSION}"
            prefix = tools / "python310"
            command([source / "configure", f"--prefix={prefix}", "--with-ensurepip=install"], cwd=source)
            command(["make", "-j", str(min(os.cpu_count() or 1, 4))], cwd=source)
            command(["make", "install"], cwd=source)
            python = str(prefix / "bin" / "python3.10")
        if command([python, "-c", "import platform; print(platform.python_version())"]) != PYTHON_VERSION:
            raise RuntimeError(f"Python {PYTHON_VERSION} is required for this dependency lock.")
        venv = self.root / "venv"
        try:
            command([python, "-m", "venv", venv])
        except subprocess.CalledProcessError:
            # Ubuntu's split venv package can be absent even when python3.10 exists.
            command(self.sudo + ["apt-get", "install", "-y", "python3.10-venv"])
            command([python, "-m", "venv", venv])
        self.python = venv / "bin" / "python"
        command([self.python, "-m", "pip", "install", "-r", self.repo / "load/requirements.lock"])
        command([self.python, "-m", "pip", "check"])
        command([self.npm, "ci"], cwd=self.repo, env=self.env)
        command([self.npm, "run", "db:generate"], cwd=self.repo, env={**self.env,
                "DATABASE_URL": "postgresql://generate:generate@127.0.0.1:55432/messenger_load"})
        metadata = {"repository": REPOSITORY, "commit": self.commit, "utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                    "os": platform.platform(), "cpuCount": os.cpu_count(), "python": command([self.python, "--version"]),
                    "node": command([self.node, "--version"]), "postgres": postgres_version,
                    "psql": command([self.pg_bin / "psql", "--version"]),
                    "packages": command([self.python, "-m", "pip", "freeze"]).splitlines(),
                    "memory": pathlib.Path("/proc/meminfo").read_text().splitlines()[:3],
                    "sources": ["https://nodejs.org/dist/", "https://apt.postgresql.org/pub/repos/apt", "https://www.python.org/ftp/python/", "https://pypi.org/"]}
        (self.root / "bootstrap-metadata.json").write_text(json.dumps(metadata, indent=2) + "\n")

    def as_postgres(self, args):
        if os.geteuid() == 0:
            return ["runuser", "-u", "postgres", "--"] + [str(arg) for arg in args]
        return [str(arg) for arg in args]

    def start_database(self):
        cluster = self.root / "postgres"
        if cluster.exists():
            raise RuntimeError("PostgreSQL workspace already exists. Use a new dedicated notebook workspace; no automatic deletion.")
        cluster.mkdir(mode=0o700)
        admin_password = secrets.token_urlsafe(32)
        password_file = cluster / "init-password"
        password_file.write_text(admin_password + "\n")
        password_file.chmod(0o600)
        if os.geteuid() == 0:
            user = pwd.getpwnam("postgres")
            os.chown(cluster, user.pw_uid, user.pw_gid)
            os.chown(password_file, user.pw_uid, user.pw_gid)
        # initdb needs an empty data directory; keep its private password file in the parent.
        data = cluster / "data"
        command(self.as_postgres([self.pg_bin / "initdb", "-D", data, "-U", "messenger_admin",
                                 "--auth-local=trust", "--auth-host=scram-sha-256", f"--pwfile={password_file}"]))
        password_file.unlink()
        self.data = data
        self.pg_log = open(self.root / "postgres.log", "a")
        self.pg = subprocess.Popen(self.as_postgres([self.pg_bin / "postgres", "-D", data, "-h", "127.0.0.1",
                                                    "-p", self.db_port, "-k", cluster]),
                                   stdout=self.pg_log, stderr=subprocess.STDOUT, start_new_session=True)
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            if self.pg.poll() is not None:
                raise RuntimeError("Owned PostgreSQL process exited; inspect postgres.log.")
            result = subprocess.run([str(self.pg_bin / "pg_isready"), "-h", "127.0.0.1", "-p", str(self.db_port)],
                                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            if result.returncode == 0:
                break
            time.sleep(0.2)
        else:
            raise TimeoutError("PostgreSQL readiness timed out.")
        app_password = secrets.token_urlsafe(32)
        command([self.pg_bin / "psql", "-h", "127.0.0.1", "-p", self.db_port,
                 "-U", "messenger_admin", "-d", "postgres", "-v", "ON_ERROR_STOP=1"],
                env={**self.env, "PGPASSWORD": admin_password},
                input_text=f"CREATE ROLE messenger_load LOGIN PASSWORD '{app_password}';\nCREATE DATABASE messenger_load OWNER messenger_load;\n")
        self.env.update({"LOAD_DATABASE_URL": f"postgresql://messenger_load:{urllib.parse.quote(app_password, safe='')}@127.0.0.1:{self.db_port}/messenger_load",
                         "LOAD_UPLOAD_ROOT": str(self.root / "uploads"), "LOAD_ARTIFACT_ROOT": str(self.root / "artifacts/load"),
                         "LOAD_PYTHON": str(self.python),
                         "LOAD_POSTGRES_PID": str(self.postmaster_pid())})

    def postmaster_pid(self):
        # Popen.pid may be runuser; only PostgreSQL's own PID file names postmaster.
        pid = int((self.data / "postmaster.pid").read_text().splitlines()[0])
        if pid <= 1:
            raise RuntimeError("Invalid owned PostgreSQL postmaster PID.")
        os.kill(pid, 0)
        return pid

    def cli(self, action, run_id, *extra):
        args = [self.node, self.repo / "load/scripts/cli.js", action,
                "--environment", "kaggle", "--run-id", run_id, *extra]
        return command(args, cwd=self.repo, env=self.env)

    def run_one(self, scenario, users, run_id, *, smoke=False, kind=None):
        kind = kind or ("smoke" if smoke else "baseline")
        try:
            self.cli("prepare", run_id, "--seed", "20261206", "--measurement-version", "2")
            warmup, measure = {"smoke": (2, 5), "calibration": (15, 30), "baseline": (60, 180)}[kind]
            self.cli("run", run_id, "--scenario", scenario, "--users", str(users), "--spawn-rate", "5",
                     "--measurement-version", "2", "--workers", "2", "--kind", kind,
                     "--timeout-seconds", "5", "--observation-seconds", "30",
                     "--warmup-seconds", str(warmup), "--measure-seconds", str(measure))
            # A completed application correctness failure remains a result; the
            # quality gate separately blocks incomplete or saturated generators.
            with contextlib.suppress(subprocess.CalledProcessError):
                self.cli("verify", run_id)
            with contextlib.suppress(subprocess.CalledProcessError):
                self.cli("report", run_id)
            report = pathlib.Path(self.env["LOAD_ARTIFACT_ROOT"]) / run_id / "report.json"
            return json.loads(report.read_text()) if report.is_file() else None
        finally:
            manifest = pathlib.Path(self.env["LOAD_ARTIFACT_ROOT"]) / run_id / "manifest.json"
            if manifest.is_file():
                with contextlib.suppress(subprocess.CalledProcessError):
                    self.cli("report", run_id)
                self.cli("cleanup", run_id)

    def require_qualification(self, run_id, kind="calibration"):
        folder = pathlib.Path(self.env["LOAD_ARTIFACT_ROOT"]) / run_id
        try:
            quality = json.loads((folder / "measurement-quality.json").read_text())
            report = json.loads((folder / "report.json").read_text())
            monitor = json.loads((folder / "monitor-summary.json").read_text())
            if not all(isinstance(value, dict) for value in (quality, report, monitor)):
                raise ValueError("Gate artifacts must be JSON objects.")
        except (OSError, ValueError) as error:
            raise RuntimeError("Final run evidence is missing or malformed; automatic scheduling stopped. Inspect report.json, measurement-quality.json and monitor-summary.json in this workspace.") from error
        # FAILED alone may describe application correctness and remains a result.
        # Every smoke needs complete execution/capture/monitoring before the next
        # run. Smoke does not evaluate generator qualification; keep its null
        # values unchanged. Calibration/baseline also require the generator gate.
        generator_ok = kind == "smoke" or (quality.get("generatorQualified") is True
                                            and report.get("generatorQualified") is True)
        if (not all(value.get("measurementVersion") == 2 for value in (quality, report, monitor))
                or quality.get("executionStatus") != "DONE" or quality.get("evidenceComplete") is not True
                or report.get("executionStatus") != "DONE" or report.get("evidenceComplete") is not True
                or not generator_ok
                or not isinstance(report.get("monitor"), dict) or report["monitor"].get("evidenceComplete") is not True
                or monitor.get("evidenceComplete") is not True):
            raise RuntimeError("Generator qualification, final lifecycle or monitoring evidence failed; automatic scheduling stopped. Inspect report.json, measurement-quality.json and monitor-summary.json; retry in a new workspace.")
        return quality

    def select_rows(self, subset=None):
        if not subset:
            return self.rows
        if len(subset) != len(set(subset)):
            raise ValueError("Subset contains duplicate run keys.")
        selected = [row for row in self.rows if row["runId"] in subset or row.get("runKey") in subset]
        if len(selected) != len(subset):
            raise ValueError("Unknown subset run key; use scenario-users-rN from the new status table.")
        return selected

    def run(self, *, matrix=False, subset=None):
        selected = self.select_rows(subset)
        if subset and not matrix:
            raise ValueError("Subset requires matrix=True.")
        for scenario in SCENARIOS:
            smoke_id = f"{self.run_prefix}-smoke-{scenario}"
            self.run_one(scenario, 3, smoke_id, kind="smoke")
            self.require_qualification(smoke_id, kind="smoke")
        calibration = f"{self.run_prefix}-qualification-hot-100"
        self.run_one("hot-room-chat", 100, calibration, kind="calibration")
        self.require_qualification(calibration)
        if not matrix:
            return self.rows
        for row in selected:
            try:
                row.update(status="RUNNING", reason=None)
                self.write_status()
                result = self.run_one(row["scenario"], row["users"], row["runId"], kind="baseline")
                row.update(status=(result or {}).get("status", "FAILED"), reason=None)
                # Recheck each baseline before automatically scheduling the next.
                self.require_qualification(row["runId"])
            except Exception as error:
                row.update(status="FAILED", reason=type(error).__name__ + "; inspect run artifacts; retry subset in a NEW workspace")
                raise
            finally:
                self.write_status()
        return self.rows

    def close(self):
        try:
            if self.pg is not None and self.pg.poll() is None:
                # pg_ctl addresses only the cluster this instance created.
                with contextlib.suppress(subprocess.TimeoutExpired):
                    subprocess.run(self.as_postgres([self.pg_bin / "pg_ctl", "-D", self.data, "-m", "fast", "-w", "stop"]),
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)
                try:
                    self.pg.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    with contextlib.suppress(ProcessLookupError):
                        os.killpg(self.pg.pid, signal.SIGTERM)
                    try:
                        self.pg.wait(timeout=10)
                    except subprocess.TimeoutExpired:
                        with contextlib.suppress(ProcessLookupError):
                            os.killpg(self.pg.pid, signal.SIGKILL)
                        self.pg.wait(timeout=10)
        finally:
            if self.pg_log:
                self.pg_log.close()
            self.write_status()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--commit", required=True, help="Full 40-character commit pushed to tuld1806/messenger")
    parser.add_argument("--workspace", default="/kaggle/working/messenger-base-load")
    parser.add_argument("--matrix", action="store_true", help="Run all 18 baseline rounds after smoke (over one hour)")
    parser.add_argument("--subset", nargs="+", help="Fresh-workspace retry keys, e.g. hot-room-chat-100-r2; requires --matrix")
    parser.add_argument("--run-prefix", help="Optional fresh run ID prefix (default random)")
    args = parser.parse_args()
    if args.subset and not args.matrix:
        parser.error("--subset requires --matrix")
    repo = checkout_source(args.workspace, args.commit)
    load = KaggleLoad(repo, args.workspace, args.commit, run_prefix=args.run_prefix)
    try:
        load.install_tools()
        load.start_database()
        load.run(matrix=args.matrix, subset=args.subset)
    finally:
        load.close()


if __name__ == "__main__":
    main()
