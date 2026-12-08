"""Ownership-safe native process helpers for comparison runs."""
from __future__ import annotations

import os
import signal
import subprocess
import time
from pathlib import Path
from typing import Any


def process_group_id(process: subprocess.Popen) -> int:
    return int(process.pid)


def start_owned(command: list[str], root: str | Path, env: dict[str, str] | None = None) -> dict[str, Any]:
    if not command or any(not isinstance(part, str) or not part for part in command): raise ValueError("command is required")
    data_root = Path(root).resolve(); data_root.mkdir(parents=True, exist_ok=True)
    log = (data_root / "process.log").open("ab")
    child_env = os.environ.copy(); child_env.update(env or {})
    process = subprocess.Popen(command, cwd=str(data_root), env=child_env, stdout=log, stderr=subprocess.STDOUT,
                               start_new_session=True, close_fds=True)
    return {"pid": process.pid, "pgid": process.pid, "root": str(data_root), "command": list(command), "process": process, "log": log}


def stop_owned(handle: dict[str, Any], timeout: float = 10.0) -> dict[str, Any]:
    process = handle.get("process")
    if process is None: return {"status": "UNKNOWN", "reason": "missing process handle"}
    if process.poll() is None:
        try: os.killpg(int(handle["pgid"]), signal.SIGTERM)
        except ProcessLookupError: pass
        try: process.wait(timeout=max(0, timeout))
        except subprocess.TimeoutExpired:
            try: os.killpg(int(handle["pgid"]), signal.SIGKILL)
            except ProcessLookupError: pass
            process.wait(timeout=5)
    if handle.get("log") is not None: handle["log"].close()
    return {"status": "STOPPED" if process.returncode == 0 else "EXITED", "returncode": process.returncode, "pid": process.pid}


__all__ = ["start_owned", "stop_owned", "process_group_id"]
