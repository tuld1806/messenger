"""Join attempt, delivery, DB and object evidence without changing outcomes."""
from __future__ import annotations

import hashlib
import json
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Iterable


def _rows(path: Path) -> list[dict[str, Any]]:
    if not path.exists(): return []
    result = []
    with path.open(encoding="utf-8") as stream:
        for line in stream:
            try:
                item = json.loads(line)
                if isinstance(item, dict): result.append(item)
            except ValueError: continue
    return result


def _read_snapshots(snapshots: Any) -> list[dict[str, Any]]:
    if snapshots is None: return []
    if isinstance(snapshots, (str, Path)): return _rows(Path(snapshots))
    if isinstance(snapshots, dict): return snapshots.get("messages", snapshots.get("rows", [])) or []
    return list(snapshots)


def reconcile_comparison(output: str | Path, snapshots: Any = None) -> dict[str, Any]:
    root = Path(output)
    attempts = _rows(root / "attempts.jsonl")
    if not attempts:
        for path in sorted(root.glob("workers/worker-*/attempts.jsonl")): attempts.extend(_rows(path))
    deliveries = _rows(root / "deliveries.jsonl")
    if not deliveries:
        for path in sorted(root.glob("workers/worker-*/deliveries.jsonl")): deliveries.extend(_rows(path))
    db_rows = _read_snapshots(snapshots)
    db_by_marker = {}
    for item in db_rows:
        marker = item.get("marker") or item.get("contentMarker")
        if marker: db_by_marker[marker] = item
    outcomes = []; violations = []; seen = set()
    for attempt in attempts:
        operation_id = attempt.get("operationId")
        marker = attempt.get("marker") or attempt.get("content")
        if isinstance(marker, str) and marker.startswith("cc:"): marker_key = marker
        else: marker_key = operation_id
        if marker_key in seen: violations.append("duplicate operationId/marker: " + str(marker_key))
        seen.add(marker_key)
        status = attempt.get("status", attempt.get("outcome", "indeterminate"))
        row = {"operationId": operation_id, "userIndex": attempt.get("userIndex"), "roomId": attempt.get("roomId"),
               "cohort": attempt.get("cohort"), "phase": attempt.get("phase"), "transport": attempt.get("transport"),
               "scheduledAt": attempt.get("scheduledAt"), "dispatchedAt": attempt.get("dispatchedAt"),
               "completedAt": attempt.get("completedAt"), "status": status, "errorCode": attempt.get("errorCode"),
               "httpStatus": attempt.get("httpStatus"), "messageId": attempt.get("messageId"),
               "ackLatencyMs": attempt.get("ackLatencyMs"), "appBodyBytes": attempt.get("appBodyBytes", 0),
               "storageBodyBytes": attempt.get("storageBodyBytes", 0)}
        db = db_by_marker.get(marker_key)
        if str(status).lower() in ("accepted", "success") and db is None and attempt.get("kind", "text") == "text":
            violations.append("accepted operation missing DB marker: " + str(operation_id))
        if attempt.get("httpStatus") == 429 and db is not None: violations.append("429 operation persisted: " + str(operation_id))
        row["db"] = db
        row["peerDelivered"] = sum(1 for d in deliveries if d.get("operationId") == operation_id)
        outcomes.append(row)
    counts = Counter(str(row["status"]).lower() for row in outcomes)
    return {"protocol": "comparison-v1", "measurementVersion": 3, "status": "FAIL" if violations else "PASS",
            "attempts": outcomes, "deliveries": deliveries, "counts": dict(counts),
            "violations": violations, "snapshotCount": len(db_rows),
            "accepted": counts.get("accepted", 0) + counts.get("success", 0),
            "rateLimited": sum(1 for row in outcomes if row.get("httpStatus") == 429 or row.get("errorCode") in ("RATE_LIMITED", "rate_limited"))}


__all__ = ["reconcile_comparison"]
