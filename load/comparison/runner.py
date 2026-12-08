"""Comparison-v1 two-worker measurement coordinator."""
from __future__ import annotations

import hashlib
import json
import multiprocessing
import os
import signal
import time
from pathlib import Path
from typing import Any, Mapping

from .capture import STREAMS, EvidenceWriter, read_jsonl
from .schedule import DEFAULT_PROFILE, build_schedule, select_cohorts
from .worker import run_worker


def _canonical(value: Any) -> str: return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def _phase_times(profile: Mapping[str, Any], start: float, status: str) -> list[dict[str, Any]]:
    return [{"phase": item["name"], "start": start + float(item["start"]), "end": start + float(item["end"]),
             "durationSeconds": float(item["end"]) - float(item["start"]), "status": status}
            for item in profile.get("phases", DEFAULT_PROFILE["phases"])]


def _aggregate(output: Path, worker_dirs: list[Path]) -> None:
    for stream in STREAMS:
        rows = []
        for directory in worker_dirs: rows.extend(read_jsonl(directory / f"{stream}.jsonl"))
        rows.sort(key=lambda row: (row.get("scheduledAt", row.get("dispatchedAt", 0)), str(row.get("operationId", ""))))
        with (output / f"{stream}.jsonl").open("w", encoding="utf-8") as handle:
            for row in rows: handle.write(json.dumps(row, ensure_ascii=False, allow_nan=False) + "\n")


def run_measurement(runtime: Mapping[str, Any], profile: Mapping[str, Any] | None, output_dir: str | Path,
                    process_roots: Any = None) -> dict[str, Any]:
    """Run one fixed measurement and return a summary.

    ``runtime['dryRun']`` is allowed only as a scheduler smoke mode and is
    marked ``INCOMPLETE`` because it has no application evidence.
    """
    output = Path(output_dir)
    if output.exists() and any(output.iterdir()): raise FileExistsError("output directory must be new")
    output.mkdir(parents=True, exist_ok=True)
    p = json.loads(json.dumps(DEFAULT_PROFILE))
    if profile:
        def merge(dst, src):
            for key, value in src.items():
                if isinstance(value, dict) and isinstance(dst.get(key), dict): merge(dst[key], value)
                else: dst[key] = value
        merge(p, profile)
    cohorts = select_cohorts(runtime)
    start = time.monotonic() + (0 if runtime.get("live") else 0)
    operations = build_schedule(p, int(p.get("seed", 20261206)), cohorts, start)
    for op in operations:
        if op["phase"] == "outside" and runtime.get("live"):
            raise ValueError("schedule operation outside configured phase")
    # The expected schedule is always public evidence, even when an app is not
    # available.  Keep the prepared schedule separate from dispatch attempts.
    with (output / "scheduled.jsonl").open("w", encoding="utf-8") as handle:
        for row in operations: handle.write(json.dumps(row, ensure_ascii=False) + "\n")
    # Required streams always exist, including a text-only run where upload
    # workflows have no completed rows.
    for stream in ("upload-stages", "workflows", "object-checks", "deliveries", "worker-metrics"):
        (output / f"{stream}.jsonl").touch()
    measure_end = max(float(item["end"]) for item in p.get("phases", DEFAULT_PROFILE["phases"]))
    (output / "phase-times.json").write_text(json.dumps({"measurementVersion": 3, "status": "RUNNING",
        "measurementStart": start, "measurementEnd": start + measure_end, "phases": _phase_times(p, start, "RUNNING")}, indent=2) + "\n")
    assignments = [operations[worker_id::2] for worker_id in range(2)]
    # Native Linux/Kaggle supports fork and this keeps the runner callable from
    # notebook cells (spawn cannot re-import a ``__main__`` supplied on stdin).
    # The worker receives a fully materialized config and owns no inherited
    # sockets/files, so fork does not expand the process ownership boundary.
    context = multiprocessing.get_context("fork") if "fork" in multiprocessing.get_all_start_methods() else multiprocessing.get_context("spawn")
    processes = []; worker_dirs = []
    live = bool(runtime.get("live", False))
    try:
        for worker_id, selected in enumerate(assignments):
            directory = output / "workers" / f"worker-{worker_id}"; worker_dirs.append(directory)
            config = {"workerId": worker_id, "runtime": dict(runtime), "operations": selected,
                      "output": str(directory), "live": live, "dryRun": not live}
            process = context.Process(target=run_worker, args=(config,), name=f"comparison-worker-{worker_id}")
            process.start(); processes.append(process)
        for process in processes: process.join(timeout=max(10, measure_end + 60))
        if any(process.is_alive() for process in processes):
            for process in processes:
                if process.is_alive(): process.terminate()
            status = "INCOMPLETE"
        elif any(process.exitcode != 0 for process in processes): status = "FAILED"
        elif not live: status = "INCOMPLETE"
        else: status = "DONE"
    finally:
        for process in processes:
            if process.is_alive(): process.terminate()
            process.join(timeout=5)
        _aggregate(output, worker_dirs)
    all_attempts = read_jsonl(output / "attempts.jsonl")
    summary = {"protocol": "comparison-v1", "measurementVersion": 3, "status": status,
               "runId": runtime.get("runId"), "variant": runtime.get("variant"),
               "operationCount": len(operations), "attemptCount": len(all_attempts),
               "accepted": sum(1 for row in all_attempts if row.get("status") == "accepted"),
               "workloadValid": status == "DONE", "attempts": all_attempts,
               "deliveries": read_jsonl(output / "deliveries.jsonl"), "resources": {},
               "reason": None if status == "DONE" else "application evidence unavailable or worker incomplete"}
    (output / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n")
    phase = {"measurementVersion": 3, "status": status, "valid": status == "DONE", "measurementStart": start,
             "measurementEnd": start + measure_end, "phases": _phase_times(p, start, status), "operationCount": len(operations)}
    (output / "phase-times.json").write_text(json.dumps(phase, indent=2) + "\n")
    return summary


__all__ = ["run_measurement"]
