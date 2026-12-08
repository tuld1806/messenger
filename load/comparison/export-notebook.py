#!/usr/bin/env python3
"""Export the handoff notebook with a published, immutable source SHA."""

from __future__ import annotations

import argparse
import json
import re
import subprocess
from pathlib import Path


SHA40 = re.compile(r"^[0-9a-f]{40}$")


def _remote_contains(repo: str, commit: str) -> bool:
    try:
        result = subprocess.run(
            ["git", "ls-remote", repo, commit], check=False,
            capture_output=True, text=True, timeout=30,
        )
    except (OSError, subprocess.TimeoutExpired):
        return False
    return result.returncode == 0 and any(line.split()[0] == commit for line in result.stdout.splitlines() if line.split())


def export_notebook(source: str | Path, destination: str | Path, *, repo: str, commit: str, verify_remote: bool = True) -> Path:
    if not SHA40.fullmatch(commit):
        raise ValueError("source commit must be a 40-character lowercase SHA-1")
    if verify_remote and not _remote_contains(repo, commit):
        raise ValueError("source commit is not advertised by the public repository")
    source_path, destination_path = Path(source), Path(destination)
    notebook = json.loads(source_path.read_text(encoding="utf-8"))
    replaced = False
    for cell in notebook.get("cells", []):
        source_lines = cell.get("source", [])
        if not isinstance(source_lines, list):
            continue
        for index, line in enumerate(source_lines):
            if line.startswith("SOURCE_COMMIT = "):
                source_lines[index] = f"SOURCE_COMMIT = '{commit}'\n"
                replaced = True
    if not replaced:
        raise ValueError("notebook has no SOURCE_COMMIT placeholder")
    destination_path.parent.mkdir(parents=True, exist_ok=True)
    destination_path.write_text(json.dumps(notebook, indent=1) + "\n", encoding="utf-8")
    return destination_path


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--repo", required=True)
    parser.add_argument("--commit", required=True)
    parser.add_argument("--skip-remote-check", action="store_true")
    args = parser.parse_args()
    export_notebook(args.source, args.destination, repo=args.repo, commit=args.commit, verify_remote=not args.skip_remote_check)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
