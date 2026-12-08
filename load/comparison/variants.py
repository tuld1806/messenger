"""Allowlisted B/RV entrypoint registry."""
from __future__ import annotations

import hashlib
from pathlib import Path
from typing import Any

VARIANTS = {
    "baseline": {"module": "src/server.js", "exportName": "startServer", "features": {"rate": False, "valet": False}},
    "combined": {"module": "extensions/cloud/server.js", "exportName": "startCloudServer", "features": {"rate": True, "valet": True}},
}


def resolve_variant(name: str) -> dict[str, Any]:
    if name not in VARIANTS: raise ValueError(f"unsupported comparison variant: {name}")
    return {**VARIANTS[name], "features": dict(VARIANTS[name]["features"])}


def runtime_checksums(root: str | Path) -> dict[str, str]:
    root = Path(root)
    def digest(paths):
        sha = hashlib.sha256()
        for path in paths:
            path = root / path
            if path.is_file(): sha.update(path.read_bytes())
        return sha.hexdigest()
    return {"appCoreChecksum": digest(["src/server.js"]), "extensionChecksum": digest(["extensions/cloud/server.js"]),
            "harnessChecksum": digest(sorted(Path(__file__).parent.glob("*.py")))}


__all__ = ["VARIANTS", "resolve_variant", "runtime_checksums"]
