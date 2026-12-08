"""B/RV upload workflows with explicit stage and deadline evidence."""
from __future__ import annotations

import base64
import time
from pathlib import Path
from typing import Any, Callable


def _call(client: Any, method: str, path: str, **kwargs: Any) -> Any:
    if client is None: raise RuntimeError("upload client is required")
    if callable(client): return client(method, path, **kwargs)
    fn = getattr(client, method.lower(), None)
    if fn is None: fn = getattr(client, "request", None)
    if fn is None: raise TypeError("client must provide request/get/post or be callable")
    if fn.__name__ == "request": return fn(method, path, **kwargs)
    return fn(path, **kwargs)


def _json(response: Any) -> dict[str, Any]:
    if isinstance(response, dict): return response
    if hasattr(response, "json"):
        try:
            value = response.json()
            return value if isinstance(value, dict) else {}
        except Exception: return {}
    return {}


def _status(response: Any) -> int | None:
    value = response.get("status", response.get("status_code")) if isinstance(response, dict) else getattr(response, "status_code", None)
    try: return int(value) if value is not None else None
    except (TypeError, ValueError): return None


def _ok(response: Any) -> bool:
    code = _status(response)
    return code is not None and 200 <= code < 300


def run_upload_workflow(client: Any, variant: str, operation: dict[str, Any], file_fixture: dict[str, Any],
                        output_dir: str | Path | None = None, clock: Callable[[], float] = time.monotonic) -> dict[str, Any]:
    """Run exactly one upload workflow; no request is retried after an error.

    The client is intentionally duck-typed so the same workflow can be used by
    requests, a production adapter, and a local HTTP test server.
    """
    if variant not in ("baseline", "combined"): raise ValueError("variant must be baseline or combined")
    if not isinstance(file_fixture.get("bytes"), (bytes, bytearray)): raise ValueError("prepared bytes are required")
    scheduled = float(operation.get("scheduledAt", clock())); start = clock(); deadline = start + 30
    stages: list[dict[str, Any]] = []; workflow = {"operationId": operation.get("operationId"), "variant": variant,
        "scheduledAt": scheduled, "deadlineAt": deadline, "size": len(file_fixture["bytes"]), "sha256": file_fixture.get("sha256"),
        "status": "unresolved", "appBodyBytes": 0, "storageBodyBytes": 0, "messageId": None}
    def stage(name, began, response=None, status="completed", **extra):
        row = {"operationId": operation.get("operationId"), "stage": name, "startedAt": began,
               "completedAt": clock(), "status": status}; row.update(extra)
        if response is not None: row["httpStatus"] = _status(response)
        stages.append(row); return row
    try:
        raw = bytes(file_fixture["bytes"])
        if variant == "baseline":
            payload = {"content": operation.get("content", ""), "file": base64.b64encode(raw).decode("ascii"),
                       "fileName": operation.get("fileName", f"{operation.get('operationId', 'upload')}.bin"),
                       "sha256": file_fixture.get("sha256")}
            sent = clock(); response = _call(client, "POST", f"/api/chatrooms/{operation.get('roomId')}/messages", json=payload)
            stage("message", sent, response, "completed" if _ok(response) else "failed", requestBodyBytes=len(payload["file"].encode()))
            workflow["appBodyBytes"] = len(payload["file"].encode())
        else:
            issued_at = clock(); issued = _call(client, "POST", "/api/uploads", json={"size": len(raw), "sha256": file_fixture.get("sha256"), "roomId": operation.get("roomId")})
            stage("issue", issued_at, issued, "completed" if _ok(issued) else "failed")
            body = _json(issued); upload_id = body.get("uploadId") or body.get("id") or body.get("data", {}).get("uploadId")
            if not upload_id: raise RuntimeError("upload issue did not return upload id")
            put_at = clock(); storage_path = body.get("uploadUrl") or body.get("url") or f"/storage/{upload_id}"
            # The Valet storage endpoint uses a POST form/object upload.  Keep
            # its body bytes separate from the application message request.
            uploaded = _call(client, "POST", storage_path, data=raw, headers={"Content-Length": str(len(raw))})
            stage("storage-post", put_at, uploaded, "completed" if _ok(uploaded) else "failed", requestBodyBytes=len(raw))
            workflow["storageBodyBytes"] = len(raw)
            complete_at = clock(); completed = _call(client, "POST", f"/api/uploads/{upload_id}/complete", json={"sha256": file_fixture.get("sha256"), "size": len(raw)})
            stage("complete", complete_at, completed, "completed" if _ok(completed) else "failed")
            complete_body = _json(completed); ref = complete_body.get("attachment") or complete_body.get("data") or {"uploadId": upload_id}
            msg_at = clock(); response = _call(client, "POST", f"/api/chatrooms/{operation.get('roomId')}/messages", json={"content": operation.get("content", ""), "attachments": [ref]})
            stage("message", msg_at, response, "completed" if _ok(response) else "failed", requestBodyBytes=len(operation.get("content", "").encode()))
            workflow["appBodyBytes"] = len(operation.get("content", "").encode())
        if clock() > deadline: workflow["status"] = "timeout"
        elif _ok(response): workflow["status"] = "accepted"; workflow["messageId"] = _json(response).get("id") or _json(response).get("data", {}).get("id")
        else: workflow["status"] = "failed"; workflow["errorCode"] = _json(response).get("error", {}).get("code")
    except Exception as exc:
        workflow["status"] = "indeterminate"; workflow["errorCode"] = type(exc).__name__
        stage("error", clock(), None, "failed", errorCode=type(exc).__name__)
    workflow["completedAt"] = clock(); workflow["stages"] = stages
    if output_dir is not None:
        import json
        target = Path(output_dir); target.mkdir(parents=True, exist_ok=True)
        with (target / "workflows.jsonl").open("a", encoding="utf-8") as stream: stream.write(json.dumps(workflow) + "\n")
        with (target / "upload-stages.jsonl").open("a", encoding="utf-8") as stream:
            for item in stages: stream.write(json.dumps(item) + "\n")
        # Download verification is deliberately a post-measurement step.  A
        # workflow therefore records an unresolved object check until a caller
        # supplies downloaded bytes to ``files.verify_download``.
        check = {"operationId": workflow["operationId"], "status": "unresolved",
                 "expectedSize": workflow["size"], "expectedSha256": workflow["sha256"]}
        with (target / "object-checks.jsonl").open("a", encoding="utf-8") as stream: stream.write(json.dumps(check) + "\n")
    return workflow


__all__ = ["run_upload_workflow"]
