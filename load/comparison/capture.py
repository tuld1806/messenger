"""Append-only measurement evidence capture with bounded buffering."""
from __future__ import annotations

import hashlib
import json
import math
import re
import time
from pathlib import Path
from typing import Any, Iterable

MARKER = re.compile(r"cc:[^:\s]+:op-[0-9]{6}")
STREAMS = ("scheduled", "attempts", "deliveries", "upload-stages", "workflows", "worker-metrics")


class EvidenceWriter:
    def __init__(self, path: str | Path, max_buffer_bytes: int = 1 << 20):
        if type(max_buffer_bytes) is not int or max_buffer_bytes <= 0: raise ValueError("max_buffer_bytes must be positive")
        self.path = Path(path); self.path.parent.mkdir(parents=True, exist_ok=True)
        self.max_buffer_bytes = max_buffer_bytes; self._buffer = bytearray(); self._errors: list[str] = []
        self._rows = self._written = self._high = 0; self._closed = False
        self._file = self.path.open("wb", buffering=0)

    def write(self, row: dict[str, Any]) -> None:
        if self._closed:
            self._errors.append("ValueError")
            raise ValueError("evidence writer is closed")
        try: data = (json.dumps(row, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n").encode()
        except (TypeError, ValueError) as exc:
            self._errors.append(type(exc).__name__); raise
        if len(data) > self.max_buffer_bytes:
            self._errors.append("ValueError")
            raise ValueError("evidence row exceeds buffer bound")
        if len(self._buffer) + len(data) > self.max_buffer_bytes: self.flush()
        self._buffer.extend(data); self._rows += 1; self._high = max(self._high, len(self._buffer))

    def flush(self) -> None:
        if self._closed: raise ValueError("evidence writer is closed")
        try:
            while self._buffer:
                count = self._file.write(self._buffer)
                if not count: raise OSError("zero-byte evidence write")
                self._written += count; del self._buffer[:count]
        except Exception as exc:
            self._errors.append(type(exc).__name__); raise

    def close(self) -> None:
        if self._closed: return
        try: self.flush()
        finally: self._file.close(); self._closed = True

    @property
    def stats(self) -> dict[str, Any]:
        return {"complete": not self._errors and not self._buffer and self._closed,
                "errors": list(self._errors), "rows": self._rows,
                "bytesWritten": self._written, "bufferedBytes": len(self._buffer),
                "highWaterBytes": self._high, "maxBufferBytes": self.max_buffer_bytes,
                "dropped": 0, "closed": self._closed}


def marker_for(content: Any) -> str | None:
    if not isinstance(content, str): return None
    match = MARKER.search(content)
    return match.group(0) if match else None


def normalize_http_response(response: Any, operation: dict[str, Any]) -> dict[str, Any]:
    """Normalize requests-like response or a simple test response object."""
    status = getattr(response, "status_code", None)
    if isinstance(response, dict): status = response.get("status", response.get("status_code"))
    try: status = int(status) if status is not None else None
    except (TypeError, ValueError): status = None
    body = response.get("body") if isinstance(response, dict) else None
    if body is None and hasattr(response, "json"):
        try: body = response.json()
        except Exception: body = None
    if status is not None and 200 <= status < 300: outcome = "accepted"
    elif status == 429: outcome = "rejected"
    elif status is None: outcome = "indeterminate"
    elif 400 <= status < 500: outcome = "rejected"
    else: outcome = "indeterminate"
    error_code = None
    if isinstance(body, dict):
        item = body.get("error")
        if isinstance(item, dict): error_code = item.get("code")
    return {"operationId": operation.get("operationId"), "status": outcome,
            "httpStatus": status, "errorCode": error_code, "body": body}


class Capture:
    def __init__(self, output: str | Path, clock=time.monotonic):
        self.output = Path(output); self.output.mkdir(parents=True, exist_ok=True); self.clock = clock
        self.writers = {name: EvidenceWriter(self.output / f"{name}.jsonl") for name in STREAMS}
        self._operations: dict[str, dict[str, Any]] = {}

    def scheduled(self, operation: dict[str, Any]) -> None:
        row = dict(operation); row["expectedAt"] = operation.get("scheduledAt"); self.writers["scheduled"].write(row)
        self._operations[str(operation["operationId"])] = row

    def attempt(self, operation: dict[str, Any], dispatched_at: float | None = None, **extra: Any) -> dict[str, Any]:
        now = self.clock() if dispatched_at is None else dispatched_at
        row = {"operationId": operation.get("operationId"), "userIndex": operation.get("userIndex"),
               "roomId": operation.get("roomId"), "cohort": operation.get("cohort"),
               "phase": operation.get("phase"), "transport": operation.get("transport"),
               "scheduledAt": operation.get("scheduledAt"), "dispatchedAt": now,
               "completedAt": None, "status": "indeterminate", "errorCode": None,
               "httpStatus": None, "messageId": None, "ackLatencyMs": None,
               "appBodyBytes": 0, "storageBodyBytes": 0, **extra}
        self.writers["attempts"].write(row); return row

    def delivery(self, operation_id: str, payload: dict[str, Any] | None, received_at: float | None = None,
                 receiver_index: int | None = None) -> dict[str, Any]:
        now = self.clock() if received_at is None else received_at
        row = {"operationId": operation_id, "messageId": payload.get("id") if isinstance(payload, dict) else None,
               "receiverIndex": receiver_index, "receivedAt": now,
               "validDto": isinstance(payload, dict), "marker": marker_for(payload.get("content") if isinstance(payload, dict) else None)}
        self.writers["deliveries"].write(row); return row

    def close(self) -> None:
        for writer in self.writers.values(): writer.close()

    @property
    def stats(self): return {name: writer.stats for name, writer in self.writers.items()}


def read_jsonl(path: str | Path) -> list[dict[str, Any]]:
    rows = []
    try:
        with Path(path).open(encoding="utf-8") as stream:
            for line in stream:
                item = json.loads(line)
                if isinstance(item, dict): rows.append(item)
    except FileNotFoundError: pass
    return rows


__all__ = ["EvidenceWriter", "Capture", "STREAMS", "marker_for", "normalize_http_response", "read_jsonl"]
