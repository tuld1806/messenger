"""Fixed four-run comparison lifecycle planning.

This module only plans and validates lifecycle rows.  The caller owns native
services and can stop scheduling when a row fails; it never invents a fifth
run or silently retries a failed run.
"""
from __future__ import annotations

from dataclasses import dataclass, asdict
from typing import Any, Mapping

EXPECTED_VARIANTS = ("baseline", "combined", "combined", "baseline")


@dataclass
class RunPlan:
    runNumber: int
    variant: str
    status: str = "NOT RUN"
    runId: str | None = None
    pairId: str = ""
    reason: str | None = None


def build_sequence(config: Mapping[str, Any] | None = None) -> list[dict[str, Any]]:
    config = config or {}
    prefix = str(config.get("runPrefix", "comparison"))
    return [asdict(RunPlan(i, variant, pairId=f"pair-{1 if i in (1, 2) else 2}", runId=f"{prefix}-{i}"))
            for i, variant in enumerate(EXPECTED_VARIANTS, 1)]


def validate_sequence(rows: list[Mapping[str, Any]]) -> None:
    if len(rows) != 4: raise ValueError("comparison requires exactly four runs")
    for index, expected in enumerate(EXPECTED_VARIANTS):
        row = rows[index]
        if row.get("variant") != expected: raise ValueError(f"order mismatch at run {index + 1}")
        if row.get("runNumber", index + 1) != index + 1: raise ValueError("run numbers must be 1..4")
        if index and row.get("runId") == rows[index - 1].get("runId"): raise ValueError("run IDs must be unique")


def run_sequence(config: Mapping[str, Any], run_fn=None) -> dict[str, Any]:
    rows = build_sequence(config); validate_sequence(rows)
    completed: list[dict[str, Any]] = []
    for row in rows:
        if run_fn is None:
            completed.append(dict(row)); continue
        try:
            result = run_fn(dict(row))
            item = dict(row); item.update(result or {}); item.setdefault("status", "DONE")
        except Exception as exc:
            item = dict(row); item.update(status="FAILED", reason=f"{type(exc).__name__}: {exc}")
        completed.append(item)
        if item.get("status") not in ("DONE", "VALID"):
            for later in rows[len(completed):]: completed.append(dict(later))
            break
    return {"runs": completed, "status": "DONE" if all(r.get("status") in ("DONE", "VALID", "NOT RUN") for r in completed) and all(r.get("status") != "FAILED" for r in completed) else "FAILED"}


# Alias retained for callers using the camel-case contract notation.
runSequence = run_sequence
buildSequence = build_sequence


__all__ = ["EXPECTED_VARIANTS", "build_sequence", "validate_sequence", "run_sequence", "runSequence", "buildSequence"]
