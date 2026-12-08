"""Public comparison report generation.

The report code deliberately consumes only run manifests and public evidence.  A
missing metric remains ``None``; it is never converted into a zero or an
apparent success.  Runtime files and logs are excluded by the ZIP allowlist.
"""

from __future__ import annotations

import html
import json
import math
import statistics
import zipfile
from pathlib import Path
from typing import Any, Iterable


EXPECTED_VARIANTS = ("baseline", "combined", "combined", "baseline")
IDENTITY_KEYS = (
    "protocol", "measurementVersion", "profileHash", "coreChecksum",
    "workloadChecksum", "fixtureChecksum", "toolchain", "topology", "policyHash",
)
CHARTS = (
    ("normal_ack_p95_peer_delivery", "Normal accepted ACK p95 and peer delivery"),
    ("upload_body_bytes", "Upload app and storage body bytes"),
    ("spam_outcomes", "Spam accepted, 429, timeout and other outcomes"),
)

_SECRET_KEY_PARTS = ("password", "passwd", "token", "authorization", "session", "credential", "secret", "signedurl", "signature")


def _public_value(value: Any) -> Any:
    """Remove bearer/credential fields before writing public run evidence."""
    if isinstance(value, dict):
        clean = {}
        for key, child in value.items():
            normalized = str(key).replace("_", "").replace("-", "").lower()
            if any(part in normalized for part in _SECRET_KEY_PARTS):
                continue
            if isinstance(child, str) and ("X-Amz-Signature" in child or "sig=" in child.lower()):
                continue
            clean[key] = _public_value(child)
        return clean
    if isinstance(value, list):
        return [_public_value(item) for item in value]
    return value


def _read_json(path: Path) -> dict[str, Any]:
    with path.open(encoding="utf-8") as stream:
        value = json.load(stream)
    if not isinstance(value, dict):
        raise ValueError(f"{path.name} must contain an object")
    return value


def _source_value(manifest: dict[str, Any], name: str) -> Any:
    direct = {"coreChecksum": "core", "workloadChecksum": "workload", "fixtureChecksum": "fixture"}.get(name)
    if direct and manifest.get(name) is not None:
        return manifest[name]
    checksums = manifest.get("sourceChecksums")
    return checksums.get(direct) if isinstance(checksums, dict) and direct else None


def _identity(manifest: dict[str, Any]) -> dict[str, Any]:
    value = {}
    for key in IDENTITY_KEYS:
        value[key] = _source_value(manifest, key) if key.endswith("Checksum") else manifest.get(key)
    return value


def _json_equal(left: Any, right: Any) -> bool:
    return left == right


def compare_runs(runs: Iterable[dict[str, Any]]) -> dict[str, Any]:
    """Validate and pair the fixed B/RV/RV/B sequence.

    Raises ``ValueError`` with a field-specific message when historical or
    mismatched evidence is supplied.
    """
    runs = list(runs)
    if len(runs) != 4:
        raise ValueError("comparison requires exactly four runs")
    manifests = [r.get("manifest", r) for r in runs]
    for index, manifest in enumerate(manifests):
        if manifest.get("protocol") != "comparison-v1":
            raise ValueError("protocol mismatch: comparison-v1 required")
        if manifest.get("measurementVersion") != 3:
            raise ValueError("measurementVersion mismatch: 3 required")
        if manifest.get("variant") != EXPECTED_VARIANTS[index]:
            raise ValueError(f"order mismatch at run {index + 1}")
        if not manifest.get("runId"):
            raise ValueError(f"run {index + 1} is missing runId")
        identity = _identity(manifest)
        if any(identity[key] is None for key in IDENTITY_KEYS):
            missing = next(key for key in IDENTITY_KEYS if identity[key] is None)
            raise ValueError(f"missing {missing} evidence")
        if index and any(not _json_equal(identity[key], _identity(manifests[0])[key]) for key in IDENTITY_KEYS):
            mismatch = next(key for key in IDENTITY_KEYS if not _json_equal(identity[key], _identity(manifests[0])[key]))
            raise ValueError(f"{mismatch} mismatch between runs")
    return {
        "protocol": manifests[0]["protocol"],
        "measurementVersion": manifests[0]["measurementVersion"],
        "profileHash": manifests[0]["profileHash"],
        "runs": runs,
        "pairs": [
            {"pairId": "pair-1", "baseline": runs[0], "combined": runs[1]},
            {"pairId": "pair-2", "baseline": runs[3], "combined": runs[2]},
        ],
    }


def _attempt_kind(attempt: dict[str, Any]) -> str:
    status = str(attempt.get("status", attempt.get("outcome", attempt.get("ackStatus", "")))).lower()
    code = str(attempt.get("errorCode", "")).lower()
    if status in {"accepted", "success", "ok"} and attempt.get("httpStatus") != 429:
        return "accepted"
    if attempt.get("httpStatus") == 429 or code in {"rate_limited", "ratelimited", "429"}:
        return "rateLimited"
    if status in {"timeout", "timed_out"}:
        return "timeout"
    if status in {"indeterminate", "unresolved", "pending"} or code in {"connection_reset", "connection_refused", "transport_error", "socket_error", "unknown_ack"}:
        return "unresolved"
    return "other"


def summarize_rate(attempts: Iterable[dict[str, Any]]) -> dict[str, int]:
    result = {"total": 0, "accepted": 0, "rateLimited": 0, "timeout": 0, "unresolved": 0, "other": 0}
    for attempt in attempts or ():
        result["total"] += 1
        result[_attempt_kind(attempt)] += 1
    return result


def _percentile(values: list[float], percentile: float) -> float | None:
    if not values:
        return None
    values = sorted(values)
    # Nearest-rank percentile. This is intentionally calculated per run/phase.
    rank = max(1, math.ceil(percentile * len(values)))
    return values[rank - 1]


def _number(value: Any) -> float | None:
    return value if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def _run_report(run: dict[str, Any], root: Path) -> dict[str, Any]:
    manifest = run.get("manifest", {})
    artifact = Path(run.get("artifactDir", ""))
    if not artifact.is_absolute():
        artifact = root / artifact
    summary = run.get("summary") or {}
    if not summary and (artifact / "summary.json").is_file():
        summary = _read_json(artifact / "summary.json")
    verification = run.get("verification") or {}
    if not verification and (artifact / "verification.json").is_file():
        verification = _read_json(artifact / "verification.json")
    attempts = summary.get("attempts", []) if isinstance(summary, dict) else []
    if not isinstance(attempts, list):
        attempts = []
    deliveries = summary.get("deliveries", []) if isinstance(summary, dict) else []
    if not isinstance(deliveries, list):
        deliveries = []
    normal = [a for a in attempts if str(a.get("cohort", "")).lower() == "normal"]
    spam = [a for a in attempts if str(a.get("cohort", "")).lower() == "spam"]
    phases = sorted({str(a.get("phase")) for a in normal if a.get("phase") is not None})
    normal_phase = {}
    for phase in phases:
        accepted = [a for a in normal if str(a.get("phase")) == phase and _attempt_kind(a) == "accepted"]
        latencies = [_number(a.get("ackLatencyMs")) for a in accepted]
        latencies = [v for v in latencies if v is not None]
        peer = [d for d in deliveries if str(d.get("phase")) == phase]
        timely = []
        for delivery in peer:
            if delivery.get("receivedOnTime") is True or delivery.get("timely") is True:
                timely.append(delivery)
            elif isinstance(delivery.get("timely"), (int, float)) and not isinstance(delivery.get("timely"), bool):
                timely.append(delivery) if delivery["timely"] else None
            elif delivery.get("receivedAt") is not None and delivery.get("status", "delivered") not in {"timeout", "error"}:
                # Older public delivery evidence has no boolean; a received
                # timestamp establishes delivery while a supplied deadline
                # can still classify it as late.
                deadline = _number(delivery.get("deadlineMs"))
                latency = _number(delivery.get("latencyMs"))
                if deadline is None or latency is None or latency <= deadline:
                    timely.append(delivery)
        normal_phase[phase] = {
            "accepted": len(accepted), "ackP95Ms": _percentile(latencies, .95),
            "peerDeliveryPercent": (100 * len(timely) / len(peer)) if peer else None,
            "peerDelivered": len(timely), "peerDenominator": len(peer),
        }
    upload = [a for a in attempts if str(a.get("cohort", "")).lower() in {"uploader", "upload"}]
    app_bytes = [_number(a.get("appBodyBytes")) for a in upload]
    storage_bytes = [_number(a.get("storageBodyBytes")) for a in upload]
    app_values = [v for v in app_bytes if v is not None]
    storage_values = [v for v in storage_bytes if v is not None]
    upload_bytes = {
        "attempts": len(upload),
        "appBodyBytes": sum(app_values) if app_values else None,
        "storageBodyBytes": sum(storage_values) if storage_values else None,
    }
    resources = summary.get("resources", {}) if isinstance(summary, dict) else {}
    return {
        "runId": manifest.get("runId", run.get("runId")), "variant": manifest.get("variant", run.get("variant")),
        "status": run.get("status", manifest.get("status", summary.get("status", "NOT RUN"))),
        "normal": normal_phase, "uploads": upload_bytes,
        "spam": summarize_rate(spam), "deliveries": len(deliveries),
        "resources": resources if isinstance(resources, dict) else {},
        "verification": _public_value(verification),
    }


def _svg(chart_id: str, title: str) -> str:
    # A small deterministic placeholder chart is valid when no values were
    # captured. The report's JSON remains the authoritative data source.
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="900" height="300" role="img" '
            f'aria-label="{html.escape(title)}"><rect width="100%" height="100%" fill="white"/>'
            f'<text x="20" y="34" font-family="sans-serif" font-size="20">{html.escape(title)}</text>'
            f'<text x="20" y="70" font-family="sans-serif" font-size="13">{html.escape(chart_id)}</text></svg>')


def build_report(output_root: str | Path) -> dict[str, Any]:
    root = Path(output_root)
    index = _read_json(root / "index.json")
    rows = index.get("rows", [])
    loaded = []
    for row in rows:
        item = dict(row)
        artifact = Path(row.get("artifactDir", ""))
        if not artifact.is_absolute():
            artifact = root / artifact
        if (artifact / "manifest.json").is_file():
            item["manifest"] = _read_json(artifact / "manifest.json")
        if (artifact / "summary.json").is_file():
            item["summary"] = _read_json(artifact / "summary.json")
        if (artifact / "verification.json").is_file():
            item["verification"] = _read_json(artifact / "verification.json")
        loaded.append(item)
    reason = None
    comparison = None
    try:
        comparison = compare_runs(loaded)
    except (ValueError, TypeError) as exc:
        reason = str(exc)
    run_reports = [_run_report(run, root) for run in loaded]
    index_status = str(index.get("status", "")).upper()
    statuses = {str(run.get("status", "")).upper() for run in run_reports}
    if index_status in {"FAILED", "FAIL"} or "FAILED" in statuses or "FAIL" in statuses:
        status = "FAILED"
    elif reason or index_status in {"NOT RUN", "NOT_RUN"} or "NOT RUN" in statuses or "NOT_RUN" in statuses:
        status = "NOT RUN"
    else:
        status = "VALID"
    pair_summary = []
    if comparison:
        for pair in comparison["pairs"]:
            baseline = next((item for item in run_reports if item["runId"] == pair["baseline"].get("runId")), {})
            combined = next((item for item in run_reports if item["runId"] == pair["combined"].get("runId")), {})
            pair_summary.append({
                "pairId": pair["pairId"],
                "baselineRunId": baseline.get("runId"),
                "combinedRunId": combined.get("runId"),
                "delta": {"spamAccepted": (combined.get("spam", {}).get("accepted") - baseline.get("spam", {}).get("accepted")) if isinstance(combined.get("spam", {}).get("accepted"), int) and isinstance(baseline.get("spam", {}).get("accepted"), int) else None},
            })
    report = {
        "status": status, "reason": reason, "protocol": index.get("protocol", "comparison-v1"),
        "measurementVersion": index.get("measurementVersion", 3), "profile": index.get("profile"),
        "profileHash": index.get("profileHash"), "commit": index.get("commit"),
        "sourceChecksums": index.get("sourceChecksums", {}), "toolchain": index.get("toolchain", {}),
        "topology": index.get("topology", {}), "timing": index.get("timing", {}),
        "runs": run_reports, "pairs": pair_summary,
        "charts": [{"id": ident, "title": title, "series": []} for ident, title in CHARTS],
        "evidence": {"runCount": len(loaded), "indexStatus": index.get("status"), "failurePreserved": True},
    }
    chart_map = {chart["id"]: chart for chart in report["charts"]}
    for run in run_reports:
        for phase, values in run["normal"].items():
            chart_map["normal_ack_p95_peer_delivery"]["series"].append({"runId": run["runId"], "variant": run["variant"], "phase": phase, **{k: values[k] for k in ("ackP95Ms", "peerDeliveryPercent", "peerDenominator")}})
        chart_map["upload_body_bytes"]["series"].append({"runId": run["runId"], "variant": run["variant"], **run["uploads"]})
        chart_map["spam_outcomes"]["series"].append({"runId": run["runId"], "variant": run["variant"], **run["spam"]})
    public_report = _public_value(report)
    (root / "report.json").write_text(json.dumps(public_report, indent=2, sort_keys=True), encoding="utf-8")
    csv_lines = ["runId,variant,status,spamTotal,spamAccepted,spamRateLimited,spamTimeout,spamUnresolved,spamOther"]
    for run in run_reports:
        spam = run["spam"]
        csv_lines.append(",".join(str(run.get(key, "")).replace(",", " ") for key in ("runId", "variant", "status")) + "," + ",".join(str(spam.get(key, "")) for key in ("total", "accepted", "rateLimited", "timeout", "unresolved", "other")))
    (root / "report.csv").write_text("\n".join(csv_lines) + "\n", encoding="utf-8")
    body = ["<!doctype html><meta charset='utf-8'><title>Pattern comparison report</title>", f"<h1>Pattern comparison: {html.escape(status)}</h1>"]
    if reason:
        body.append(f"<p>Evidence validation: {html.escape(reason)}</p>")
    for chart in report["charts"]:
        body.append(f"<h2>{html.escape(chart['title'])}</h2><img src='charts/{chart['id']}.svg' alt='{html.escape(chart['title'])}'>")
    (root / "report.html").write_text("\n".join(body), encoding="utf-8")
    charts = root / "charts"
    charts.mkdir(exist_ok=True)
    for chart in report["charts"]:
        (charts / f"{chart['id']}.svg").write_text(_svg(chart["id"], chart["title"]), encoding="utf-8")
    return public_report


def export_public_zip(output_root: str | Path, destination: str | Path | None = None) -> Path:
    root = Path(output_root)
    destination = Path(destination) if destination else root / "results.zip"
    destination.parent.mkdir(parents=True, exist_ok=True)
    allow = [root / "report.json", root / "report.html", root / "report.csv"]
    allow.extend(sorted((root / "charts").glob("*.svg")))
    index = _read_json(root / "index.json")
    for row in index.get("rows", []):
        artifact = Path(row.get("artifactDir", ""))
        if not artifact.is_absolute():
            artifact = root / artifact
        for filename in ("manifest.json", "summary.json", "verification.json"):
            path = artifact / filename
            if path.is_file():
                allow.append(path)
    with zipfile.ZipFile(destination, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for path in allow:
            if not path.is_file():
                continue
            rel = path.relative_to(root).as_posix()
            if path.name in {"manifest.json", "summary.json", "verification.json"}:
                # Re-serialize the sanitized public projection; never copy raw
                # runtime evidence into the downloadable archive.
                archive.writestr(rel, json.dumps(_public_value(_read_json(path)), indent=2, sort_keys=True).encode("utf-8"))
            else:
                archive.write(path, rel)
    return destination


__all__ = ["build_report", "compare_runs", "export_public_zip", "summarize_rate"]
