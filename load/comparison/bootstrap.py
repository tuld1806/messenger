"""Clean-room notebook adapter for the fixed comparison sequence."""
from __future__ import annotations

import hashlib
import importlib
import json
import re
import subprocess
from pathlib import Path
from typing import Any, Mapping

from .report import build_report, export_public_zip

SHA40 = re.compile(r"^[0-9a-f]{40}$")
PLACEHOLDER_SHA = "0" * 40
VARIANTS = ("baseline", "combined", "combined", "baseline")


def _profile():
    try:
        from .schedule import DEFAULT_PROFILE
        value = json.loads(json.dumps(DEFAULT_PROFILE))
    except ImportError:
        value = {"id": "chat-upload-spam-short", "seed": 20261206}
    return value


def _head(path: Path):
    try:
        result = subprocess.run(["git", "-C", str(path), "rev-parse", "HEAD"], check=True, capture_output=True, text=True, timeout=10)
    except (OSError, subprocess.SubprocessError):
        return None
    value = result.stdout.strip().lower()
    return value if SHA40.fullmatch(value) else None


def _not_run(root: Path, reason: str, repo: str, commit: str, seed: int):
    profile = _profile(); profile["seed"] = seed
    profile_hash = hashlib.sha256(json.dumps(profile, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    rows = [{"runId": f"comparison-{i + 1}", "variant": variant, "status": "NOT RUN", "artifactDir": f"runs/comparison-{i + 1}", "reason": reason} for i, variant in enumerate(VARIANTS)]
    index = {"status": "NOT RUN", "reason": reason, "protocol": "comparison-v1", "measurementVersion": 3, "profile": profile, "profileHash": profile_hash, "commit": commit, "repository": repo, "seed": seed, "sourceChecksums": {"commit": commit}, "toolchain": {}, "topology": {}, "timing": {"expectedMeasurementSeconds": 940}, "rows": rows}
    root.mkdir(parents=True, exist_ok=True)
    (root / "index.json").write_text(json.dumps(index, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    report = build_report(root)
    archive = export_public_zip(root, root / "results.zip")
    return {"status": report["status"], "reason": reason, "report": str(root / "report.json"), "html": str(root / "report.html"), "csv": str(root / "report.csv"), "zip": str(archive), "index": str(root / "index.json")}


def _sequence():
    try:
        module = importlib.import_module(".sequence", __package__)
    except ImportError:
        return None
    return getattr(module, "run_sequence", None) or getattr(module, "runSequence", None)


def _result_root(value, default):
    if isinstance(value, (str, Path)):
        value = Path(value)
        return value if (value / "index.json").is_file() else None
    if isinstance(value, Mapping):
        value = value.get("outputRoot") or value.get("output_root") or value.get("artifactRoot")
        if value and (Path(value) / "index.json").is_file():
            return Path(value)
    return default if (default / "index.json").is_file() else None


def _public(repo_url, workspace, commit, seed, prepare_runtime):
    workspace = Path(workspace).expanduser().resolve(); output = workspace / "comparison-results"
    if not isinstance(repo_url, str) or not repo_url.startswith(("https://", "http://")):
        return _not_run(output, "repository URL must be an HTTPS/HTTP public URL", str(repo_url), str(commit), seed)
    if not isinstance(commit, str) or not SHA40.fullmatch(commit):
        return _not_run(output, "source commit must be a 40-character lowercase SHA-1", repo_url, str(commit), seed)
    if commit == PLACEHOLDER_SHA:
        return _not_run(output, "source commit is still the export placeholder", repo_url, commit, seed)
    if not workspace.is_dir():
        return _not_run(output, "checked-out workspace does not exist", repo_url, commit, seed)
    if _head(workspace) != commit.lower():
        return _not_run(output, "workspace HEAD does not match the pinned source commit", repo_url, commit, seed)
    if not prepare_runtime:
        return _not_run(output, "runtime preparation disabled", repo_url, commit, seed)
    runner = _sequence()
    if runner is None:
        return _not_run(output, "comparison sequence runner is unavailable", repo_url, commit, seed)
    config = {"repo": str(workspace), "workspace": str(workspace), "runtimeRoot": str(workspace / ".comparison-native-runtime"), "outputRoot": str(output), "repoUrl": repo_url, "sourceCommit": commit, "seed": seed, "profile": _profile(), "environment": "kaggle"}
    try:
        result_root = _result_root(runner(config), output)
        if result_root is None:
            return _not_run(output, "sequence runner returned no public index.json", repo_url, commit, seed)
        report = build_report(result_root); archive = export_public_zip(result_root, result_root / "results.zip")
        return {"status": report["status"], "reason": report.get("reason"), "report": str(result_root / "report.json"), "html": str(result_root / "report.html"), "csv": str(result_root / "report.csv"), "zip": str(archive), "index": str(result_root / "index.json")}
    except Exception as exc:
        return _not_run(output, f"comparison setup failed: {type(exc).__name__}: {exc}", repo_url, commit, seed)


def run_notebook(repo_or_runtime, workspace_or_profile=None, source_commit_or_output=None, *, seed=20261206, prepare_runtime=True):
    """Run the public notebook API, retaining the old runtime mapping API."""
    legacy_path = isinstance(repo_or_runtime, (str, Path)) and Path(repo_or_runtime).is_file() and isinstance(workspace_or_profile, Mapping)
    if isinstance(repo_or_runtime, Mapping) or legacy_path:
        from .runner import run_measurement
        runtime = dict(repo_or_runtime) if isinstance(repo_or_runtime, Mapping) else json.loads(Path(repo_or_runtime).read_text(encoding="utf-8"))
        profile = workspace_or_profile if isinstance(workspace_or_profile, Mapping) else None
        output = source_commit_or_output or runtime.get("outputDir", "comparison-output")
        return run_measurement(runtime, profile, output, process_roots=runtime.get("processRoots"))
    return _public(str(repo_or_runtime), workspace_or_profile or Path.cwd(), str(source_commit_or_output or ""), seed, prepare_runtime)


__all__ = ["run_notebook"]
