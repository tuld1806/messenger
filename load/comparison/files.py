"""Prepared deterministic upload bytes.

Generation happens before the measurement barrier.  The returned bytes are
the source of truth for both variants and are also retained for post-run
download verification.
"""
from __future__ import annotations

import base64
import hashlib
import random
from typing import Any


def build_file_fixture(seed: int, size: int = 5 * 1024 * 1024) -> dict[str, Any]:
    if type(seed) is not int or type(size) is not int or size < 0:
        raise ValueError("seed and non-negative integer size are required")
    rng = random.Random(seed)
    # Chunked generation avoids a second large intermediate random list.
    chunks = bytearray(size)
    for at in range(0, size, 65536):
        end = min(size, at + 65536)
        chunks[at:end] = bytes(rng.randrange(256) for _ in range(end - at))
    raw = bytes(chunks)
    digest = hashlib.sha256(raw).hexdigest()
    return {"bytes": raw, "base64": base64.b64encode(raw).decode("ascii"),
            "sha256": digest, "size": size, "seed": seed}


def verify_download(data: bytes, fixture: dict[str, Any]) -> dict[str, Any]:
    actual = bytes(data)
    expected_size = int(fixture.get("size", len(fixture.get("bytes", b""))))
    actual_hash = hashlib.sha256(actual).hexdigest()
    expected_hash = str(fixture.get("sha256", ""))
    return {"size": len(actual), "sha256": actual_hash,
            "sizeMatches": len(actual) == expected_size,
            "sha256Matches": actual_hash == expected_hash,
            "verified": len(actual) == expected_size and actual_hash == expected_hash}


__all__ = ["build_file_fixture", "verify_download"]
