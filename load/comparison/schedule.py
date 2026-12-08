"""Deterministic open-loop schedule for the B/RV comparison.

The scheduler only uses the configured clock origin and a seed.  It never
waits for an ACK and therefore produces the same operations for both variants.
"""
from __future__ import annotations

import hashlib
import json
import math
import random
from collections import defaultdict
from typing import Any, Mapping


DEFAULT_PROFILE = {
    "id": "chat-upload-spam-short", "seed": 20261206,
    "activeUsers": 50, "activeRooms": 5, "workers": 2,
    "timing": {"measureSeconds": 150},
    "phases": [
        {"name": "normal", "start": 0, "end": 30},
        {"name": "upload", "start": 30, "end": 60},
        {"name": "stress", "start": 60, "end": 120},
        {"name": "recovery", "start": 120, "end": 150},
    ],
    "cohorts": {
        "normal": {"users": 40, "intervalSeconds": 2, "start": 0, "end": 150},
        "uploader": {"users": 5, "intervalSeconds": 10, "start": 30, "end": 120,
                      "offsetsSeconds": [0, 2, 4, 6, 8], "fileBytes": 5242880},
        "spammer": {"users": 5, "intervalSeconds": 0.05, "start": 60, "end": 120},
    },
    "textTransportCycle": ["http", "socket", "socket", "socket"],
}


def _profile(profile: Mapping[str, Any] | None) -> dict[str, Any]:
    value = json.loads(json.dumps(DEFAULT_PROFILE))
    if profile:
        def merge(dst, src):
            for key, item in src.items():
                if isinstance(item, dict) and isinstance(dst.get(key), dict): merge(dst[key], item)
                else: dst[key] = item
        merge(value, dict(profile))
    return value


def _users(runtime: Mapping[str, Any]) -> list[Mapping[str, Any]]:
    users = runtime.get("users", [])
    if not isinstance(users, list): raise ValueError("runtime.users must be a list")
    return users


def select_cohorts(runtime: Mapping[str, Any]) -> dict[str, Any]:
    """Select the fixed 50 active fixture indices and freeze their rooms."""
    users = _users(runtime)
    if len(users) < 100:
        raise ValueError("comparison fixture requires 100 users")
    selected = [i for i in range(100) if i % 10 < 5]
    normal, uploader, spammer = list(range(0, 80, 1)), list(range(80, 85)), list(range(90, 95))
    # In a fixture whose user records carry an explicit cohort, preserve only
    # the fixed index policy; client supplied cohort values cannot activate it.
    cohorts = {"normal": normal, "uploader": uploader, "spammer": spammer}
    room_map: dict[int, Any] = {}
    user_map: dict[int, Mapping[str, Any]] = {}
    for index in selected:
        item = users[index]
        user_map[index] = item
        room = item.get("roomId") or item.get("room_id")
        if room is None:
            rooms = runtime.get("rooms", [])
            room_index = index % 10
            room = next((r.get("id") for r in rooms if r.get("index") == room_index), f"room-{room_index}")
        room_map[index] = room
    # Cohort indices intentionally include only active selected indices.
    cohorts["normal"] = [i for i in normal if i in selected]
    cohorts["uploader"] = [i for i in uploader if i in selected]
    cohorts["spammer"] = [i for i in spammer if i in selected]
    return {"indices": selected, "users": user_map, "cohorts": cohorts, "runId": runtime.get("runId", runtime.get("seed", "run")),
            "roomMap": room_map, "rooms": sorted(set(room_map.values()), key=str),
            "fixtureUserCount": len(users), "activeUsers": len(selected),
            "activeRooms": len(set(room_map.values()))}


def _phase(profile: Mapping[str, Any], offset: float) -> str:
    for item in profile.get("phases", []):
        if item["start"] <= offset < item["end"]: return str(item["name"])
    if offset == profile.get("phases", [])[-1]["end"]: return "recovery"
    return "outside"


def _marker(prefix: Any, operation_id: str) -> str:
    # Runtime fixture bridges provide a runId; seed is the deterministic local
    # fallback used by scheduler-only tests.
    return f"cc:{prefix}:{operation_id}"


def build_schedule(profile: Mapping[str, Any] | None, seed: int, cohorts: Mapping[str, Any],
                   measurement_start: float) -> list[dict[str, Any]]:
    """Build all operations using half-open phase windows.

    A deterministic private RNG is used only for normal offsets and transport
    cycling; scheduler order is by expected dispatch time then operation id.
    """
    p = _profile(profile)
    if not isinstance(seed, int): raise ValueError("seed must be an integer")
    cfg = cohorts.get("cohorts", cohorts)
    room_map = cohorts.get("roomMap", {})
    ops: list[dict[str, Any]] = []
    cycle = list(p.get("textTransportCycle", ["http", "socket", "socket", "socket"]))
    if cycle != ["http", "socket", "socket", "socket"]: raise ValueError("text transport cycle must be HTTP/Socket 25/75")
    operation_number = 0
    text_number = 0
    def add(index, cohort, offset, transport, kind="text"):
        nonlocal operation_number, text_number
        operation_number += 1
        if kind == "text":
            transport = cycle[text_number % len(cycle)]
            text_number += 1
        op_id = f"op-{operation_number:06d}"
        user = cohorts.get("users", {}).get(index, {})
        row = {
            "operationId": op_id, "userIndex": index, "cohort": cohort,
            "phase": _phase(p, offset), "roomId": room_map.get(index),
            "transport": transport, "scheduledAt": measurement_start + offset,
            "offsetSeconds": offset, "kind": kind,
            "content": _marker(cohorts.get("runId", seed), op_id),
        }
        if isinstance(user, Mapping) and user.get("id") is not None: row["senderId"] = user["id"]
        ops.append(row)
    rng = random.Random(seed)
    normal = cfg.get("normal", {})
    for index in cfg.get("normal", []):
        pass
    normal_indices = cfg.get("normal", []) if isinstance(cfg.get("normal", []), list) else []
    normal_cfg = p.get("cohorts", {}).get("normal", {})
    for index in normal_indices:
        # Stable random offset in [0, interval), independent of responses.
        offset = float(normal_cfg.get("start", 0)) + rng.random() * 2
        n = 0
        while offset < float(normal_cfg.get("end", 150)) - 1e-12:
            add(index, "normal", offset, cycle[n % 4]); n += 1; offset += float(normal_cfg.get("intervalSeconds", 2))
    spam_indices = cfg.get("spammer", []) if isinstance(cfg.get("spammer", []), list) else []
    spam_cfg = p.get("cohorts", {}).get("spammer", {})
    for index in spam_indices:
        offset = float(spam_cfg.get("start", 60))
        # Keep offsets fixed per user but avoid cumulative floating drift.
        n = 0
        while offset < float(spam_cfg.get("end", 120)) - 1e-9:
            add(index, "spammer", offset, cycle[n % 4]); n += 1
            offset = float(spam_cfg.get("start", 60)) + n * float(spam_cfg.get("intervalSeconds", .05))
    up_indices = cfg.get("uploader", []) if isinstance(cfg.get("uploader", []), list) else []
    up_cfg = p.get("cohorts", {}).get("uploader", {})
    offsets = list(up_cfg.get("offsetsSeconds", [0, 2, 4, 6, 8]))
    for pos, index in enumerate(up_indices):
        base = float(up_cfg.get("start", 30)) + float(offsets[pos % len(offsets)])
        n = 0
        while base + n * float(up_cfg.get("intervalSeconds", 10)) < float(up_cfg.get("end", 120)) - 1e-9:
            offset = base + n * float(up_cfg.get("intervalSeconds", 10))
            add(index, "uploader", offset, "http", "upload"); n += 1
    # Re-numbering is deliberately absent from the source indices; operation
    # IDs are assigned in generation order and sorting is stable.
    ops.sort(key=lambda item: (item["scheduledAt"], item["operationId"]))
    for row in ops:
        row["phase"] = _phase(p, row["offsetSeconds"])
    return ops


__all__ = ["DEFAULT_PROFILE", "select_cohorts", "build_schedule"]
