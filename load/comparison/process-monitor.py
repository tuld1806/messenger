"""Process-tree CPU/RSS sampler with no double counting of descendants."""
from __future__ import annotations

import json
import os
import time
from pathlib import Path
from typing import Any, Iterable


def sample_processes(pids: Iterable[int], at: float | None = None) -> dict[str, Any]:
    try: import psutil
    except ImportError: return {"sampledAt": at or time.monotonic(), "complete": False, "reason": "psutil unavailable", "processes": []}
    seen: set[int] = set(); rows = []
    for pid in pids:
        try: root = psutil.Process(int(pid)); candidates = [root, *root.children(recursive=True)]
        except (psutil.Error, ValueError, TypeError): continue
        for process in candidates:
            if process.pid in seen: continue
            seen.add(process.pid)
            try: rows.append({"pid": process.pid, "ppid": process.ppid(), "cpuPercent": process.cpu_percent(None), "rssBytes": process.memory_info().rss, "name": process.name()})
            except psutil.Error: pass
    return {"sampledAt": at or time.monotonic(), "complete": True, "processes": rows,
            "cpuPercent": sum(float(row["cpuPercent"]) for row in rows), "rssBytes": sum(int(row["rssBytes"]) for row in rows)}


def monitor_to_file(pids: Iterable[int], output: str | Path, duration: float = 1.0, interval: float = 1.0) -> None:
    path = Path(output); path.parent.mkdir(parents=True, exist_ok=True); deadline = time.monotonic() + max(0, duration)
    with path.open("w", encoding="utf-8") as stream:
        while True:
            stream.write(json.dumps(sample_processes(pids)) + "\n"); stream.flush()
            if time.monotonic() >= deadline: break
            time.sleep(max(.01, interval))


__all__ = ["sample_processes", "monitor_to_file"]
