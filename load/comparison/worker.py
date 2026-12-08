"""Measurement worker process.

Workers own only their assigned operations and write append-only evidence in
their own directory.  There is no retry loop: a transport error is one
indeterminate outcome for the scheduled operation.
"""
from __future__ import annotations

import json
import os
import time
import threading
from pathlib import Path
from typing import Any

from .capture import Capture


def _http_dispatch(runtime: dict[str, Any], operation: dict[str, Any]) -> dict[str, Any]:
    try:
        import requests
    except ImportError:
        return {"status": "indeterminate", "errorCode": "requests_unavailable"}
    base = runtime.get("baseUrl") or runtime.get("host")
    user = next((item for item in runtime.get("users", []) if item.get("index") == operation.get("userIndex")), None)
    if not base or not isinstance(base, str): return {"status": "indeterminate", "errorCode": "missing_base_url"}
    headers = {}
    if user and user.get("sessionId"): headers["Authorization"] = "Bearer " + str(user["sessionId"])
    try:
        response = requests.post(base.rstrip("/") + f"/api/chatrooms/{operation.get('roomId')}/messages",
                                 json={"content": operation.get("content", "")}, headers=headers,
                                 timeout=max(.001, float(runtime.get("messageTimeoutSeconds", 5))))
        status = response.status_code
        try: body = response.json()
        except Exception: body = {}
        if 200 <= status < 300: outcome = "accepted"
        elif 400 <= status < 500: outcome = "rejected"
        else: outcome = "indeterminate"
        item = {"status": outcome, "httpStatus": status, "response": body,
                "appBodyBytes": int(response.request.body and len(response.request.body) or 0)}
        if isinstance(body, dict):
            error = body.get("error")
            if isinstance(error, dict): item["errorCode"] = error.get("code")
            data = body.get("data")
            if isinstance(data, dict): item["messageId"] = data.get("id")
        return item
    except Exception as exc:
        return {"status": "indeterminate", "errorCode": type(exc).__name__}


def _dispatch(runtime: dict[str, Any], operation: dict[str, Any]) -> dict[str, Any]:
    # A caller can provide an executable command adapter in a child-process
    # config.  Python callables are not sent across spawn; runtime adapters use
    # HTTP and tests may use a local URL.
    if operation.get("kind") == "upload":
        return {"status": "indeterminate", "errorCode": "upload_workflow_requires_upload_adapter"}
    if operation.get("transport") == "http": return _http_dispatch(runtime, operation)
    # Socket.IO is optional at import time.  We intentionally do not silently
    # send a socket operation over HTTP, preserving transport accounting.
    try:
        import socketio
    except ImportError:
        return {"status": "indeterminate", "errorCode": "socketio_unavailable"}
    base = runtime.get("baseUrl") or runtime.get("host")
    user = next((item for item in runtime.get("users", []) if item.get("index") == operation.get("userIndex")), None)
    if not base or not user or not user.get("sessionId"): return {"status": "indeterminate", "errorCode": "missing_socket_runtime"}
    client = socketio.Client(reconnection=False, logger=False, engineio_logger=False)
    result: dict[str, Any] = {"status": "timeout"}
    try:
        client.connect(base, auth={"sessionId": user["sessionId"]}, transports=["websocket"], wait_timeout=5)
        done = threading.Event()
        def ack(value=None, *extra):
            nonlocal result
            if isinstance(value, dict) and value.get("ok") is True:
                result = {"status": "accepted", "messageId": (value.get("data") or {}).get("id")}
            elif isinstance(value, dict) and value.get("error"):
                error = value["error"]; result = {"status": "rejected" if int(error.get("status", 500)) < 500 else "indeterminate", "errorCode": error.get("code")}
            else: result = {"status": "indeterminate", "errorCode": "invalid_ack"}
            done.set()
        client.emit("message:send", {"roomId": operation.get("roomId"), "content": operation.get("content", "")}, callback=ack)
        done.wait(timeout=min(5, float(runtime.get("messageTimeoutSeconds", 5))))
        return result
    except Exception as exc:
        return {"status": "indeterminate", "errorCode": type(exc).__name__}
    finally:
        try: client.disconnect()
        except Exception: pass


def run_worker(config: dict[str, Any], legacy_config: dict[str, Any] | None = None) -> int:
    # Accept the compact K3 API and the historical ``(pipe, config)`` spawn
    # shape while keeping lifecycle ownership in the runner.  The legacy pipe
    # is intentionally unused because this worker reports via status.json.
    if legacy_config is not None:
        config = legacy_config
    output = Path(config["output"]); output.mkdir(parents=True, exist_ok=True)
    capture = Capture(output)
    runtime = config.get("runtime", {})
    operations = config.get("operations", [])
    errors: list[str] = []; accepted = 0
    try:
        for operation in operations:
            capture.scheduled(operation)
            # Operations are open-loop: sleep to expected time but never wait
            # for prior operation responses before scheduling the next.
            expected = float(operation.get("scheduledAt", time.monotonic()))
            if config.get("live", True): time.sleep(max(0, expected - time.monotonic()))
            dispatched = time.monotonic()
            result = {"status": "indeterminate", "errorCode": "dry_run"} if config.get("dryRun") else _dispatch(runtime, operation)
            completed = time.monotonic()
            row = capture.attempt(operation, dispatched_at=dispatched,
                                  completedAt=completed,
                                  ackLatencyMs=max(0, (completed - dispatched) * 1000),
                                  **{k: v for k, v in result.items() if k != "response"})
            if result.get("response") is not None: row["response"] = result["response"]
            accepted += int(result.get("status") == "accepted")
        capture.writers["worker-metrics"].write({"workerId": config.get("workerId"), "pid": os.getpid(),
                                                  "cpuPercent": None, "rssBytes": None, "sampledAt": time.monotonic()})
    except Exception as exc:
        errors.append(type(exc).__name__ + ":" + str(exc))
    finally:
        capture.close()
        status = {"workerId": config.get("workerId"), "pid": os.getpid(), "complete": not errors,
                  "errors": errors, "assignedOperations": len(operations), "accepted": accepted,
                  "capture": capture.stats}
        temporary = output / ".status.json.tmp"; temporary.write_text(json.dumps(status) + "\n"); os.replace(temporary, output / "status.json")
    return 0 if not errors else 1


__all__ = ["run_worker"]
