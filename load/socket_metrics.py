"""One-process send/event correlation. No production schema/correlation marker needed."""
import hashlib
import json
import math
import time
from collections import Counter, OrderedDict
from pathlib import Path


def percentiles(values):
    if not values:
        return {"p50": None, "p95": None, "p99": None, "max": None}
    values = sorted(values)
    return {**{name: values[max(0, math.ceil(p * len(values)) - 1)]
               for name, p in (("p50", .5), ("p95", .95), ("p99", .99))}, "max": values[-1]}


def message_dto(value, sender_id=None, room_id=None):
    """Validate the public message shape before declaring a send successful."""
    return (isinstance(value, dict) and isinstance(value.get("id"), str)
            and isinstance(value.get("roomId"), str) and isinstance(value.get("senderId"), str)
            and isinstance(value.get("sender"), dict) and isinstance(value.get("content"), str)
            and isinstance(value.get("attachments"), list) and isinstance(value.get("sentAt"), (int, float))
            and (sender_id is None or value["senderId"] == sender_id)
            and (room_id is None or value["roomId"] == room_id))


class DeliveryRegistry:
    """Bounded in-flight registry; first receiver event can precede response/ack.

    Raw rows stream to disk. Records expire after deadline + late observation window;
    summary latencies are retained for the finite measured run only.
    """
    def __init__(self, output, run_id, timeout=5, clock=time.monotonic, limit=50000):
        self.output = Path(output)
        self.output.mkdir(parents=True, exist_ok=True)
        self.run_id, self.timeout, self.clock, self.limit = run_id, timeout, clock, limit
        self.sequence = 0
        self.records, self.pending = OrderedDict(), OrderedDict()
        self.attempt_file = (self.output / "send-attempts.jsonl").open("w", buffering=1)
        self.sample_file = (self.output / "delivery-samples.jsonl").open("w", buffering=1)
        self.phase = "setup"
        self.retired = {}
        self.warmup_ids = set()
        self.reset()

    def reset(self):
        # Caller quiesces sends; retain bounded warm-up tombstones until run end.
        retire_until = float("inf")
        self.retired.update({key: retire_until for key in (*self.warmup_ids, *self.records, *self.pending)})
        self.warmup_ids.clear()
        self.records.clear()
        self.pending.clear()
        self.pending_count = 0
        self.next_prune = self.clock()
        self.counts = {transport: Counter() for transport in ("http", "socket")}
        self.latencies = {transport: {"timely": [], "late": [], "send": []} for transport in self.counts}
        self.unmatched = 0
        self.unauthorized = 0
        self.overflow = 0

    def begin(self, transport, sender_id, room_id, peers, content, phase):
        self.sequence += 1
        return {"runId": self.run_id, "sequence": self.sequence, "transport": transport,
                "senderId": sender_id, "roomId": room_id, "phase": phase,
                "tSend": self.clock(), "expected": frozenset(peers), "received": {},
                "contentHash": hashlib.sha256(content.encode("utf-8")).hexdigest(),
                "accounted": False, "messageId": None}

    def finish(self, attempt, outcome, message_id=None, response_ms=None, timed_out=False):
        attempt["messageId"] = message_id
        attempt["outcome"] = outcome
        measured = attempt["phase"] == "measurement"
        if measured:
            counts = self.counts[attempt["transport"]]
            counts["attempts"] += 1
            counts[outcome] += 1
            counts["timeout"] += int(timed_out)
            if outcome == "success" and response_ms is not None:
                self.latencies[attempt["transport"]]["send"].append(response_ms)
        row = {key: value for key, value in attempt.items()
               if key not in ("expected", "received", "accounted")}
        row.update(responseTimeMs=response_ms, timedOut=timed_out)
        self.attempt_file.write(json.dumps(row) + "\n")
        if message_id and outcome == "success":
            if attempt["phase"] == "warmup":
                self.warmup_ids.add(message_id)
            if measured:
                self.counts[attempt["transport"]]["expected"] += len(attempt["expected"])
            self.records[message_id] = attempt
            buffered = self.pending.pop(message_id, [])
            self.pending_count -= len(buffered)
            for event in buffered:
                self._receive(attempt, *event[:4])
            self.prune()

    def receive(self, receiver_id, payload):
        if not message_dto(payload):
            if self.phase in ("measurement", "drain"):
                self.unauthorized += 1
            return
        now = self.clock()
        message_id = payload["id"]
        if self.retired.get(message_id, 0) >= now:
            return
        event = (receiver_id, payload["roomId"], payload["senderId"], now, self.phase)
        record = self.records.get(message_id)
        if record:
            self._receive(record, *event[:4])
        elif receiver_id != payload["senderId"]:
            # Keep an event even before the sender obtains the ID from its response.
            self.pending.setdefault(message_id, []).append(event)
            self.pending_count += 1
            self.prune()

    def _receive(self, record, receiver_id, room_id, sender_id, now):
        if receiver_id == record["senderId"]:
            return
        measured = record["phase"] == "measurement"
        counts = self.counts[record["transport"]]
        if room_id != record["roomId"] or sender_id != record["senderId"] or receiver_id not in record["expected"]:
            if measured:
                self.unauthorized += 1
            return
        if receiver_id in record["received"]:
            if measured:
                counts["duplicate"] += 1
            return
        latency_ms = max(0, (now - record["tSend"]) * 1000)
        timely = now <= record["tSend"] + self.timeout
        record["received"][receiver_id] = timely
        if measured:
            kind = "timely" if timely else "late"
            counts[kind] += 1
            self.latencies[record["transport"]][kind].append(latency_ms)
            self.sample_file.write(json.dumps({"messageId": record["messageId"], "receiverId": receiver_id,
                "transport": record["transport"], "phase": record["phase"], "tSend": record["tSend"],
                "tReceive": now, "latencyMs": latency_ms, "timely": timely}) + "\n")

    def prune(self, final=False):
        now = self.clock()
        if not final and now < self.next_prune and len(self.records) + self.pending_count + len(self.retired) + len(self.warmup_ids) <= self.limit:
            return
        self.next_prune = now + .25
        self.retired = {key: until for key, until in self.retired.items() if until >= now}
        for message_id, record in list(self.records.items()):
            if not record["accounted"] and (final or now > record["tSend"] + self.timeout):
                if record["phase"] == "measurement":
                    timely = sum(record["received"].values())
                    self.counts[record["transport"]]["missing"] += len(record["expected"]) - timely
                record["accounted"] = True
            if final or now > record["tSend"] + self.timeout + 10:
                del self.records[message_id]
        for message_id, events in list(self.pending.items()):
            if final or now > events[0][3] + self.timeout + 10:
                self.unmatched += sum(event[4] in ("measurement", "drain") for event in events)
                self.pending_count -= len(events)
                del self.pending[message_id]
        # Never silently drop correlation on saturation; mark run invalid.
        while len(self.records) + self.pending_count + len(self.retired) + len(self.warmup_ids) > self.limit:
            self.overflow += 1
            if self.retired:
                del self.retired[next(iter(self.retired))]
            elif self.warmup_ids:
                self.warmup_ids.pop()
            elif self.pending:
                _, events = self.pending.popitem(last=False)
                self.pending_count -= len(events)
                self.unmatched += sum(event[4] in ("measurement", "drain") for event in events)
            else:
                _, record = self.records.popitem(last=False)
                if record["phase"] == "measurement" and not record["accounted"]:
                    self.counts[record["transport"]]["missing"] += len(record["expected"]) - sum(record["received"].values())

    def summaries(self, seconds):
        self.prune(final=True)
        sends, deliveries = {}, {}
        for transport, counter in self.counts.items():
            sends[transport] = {key: counter[key] for key in ("attempts", "success", "error", "timeout", "indeterminate")}
            sends[transport].update(successfulSendsPerSecond=counter["success"] / seconds if seconds else 0,
                                    latencyMs=percentiles(self.latencies[transport]["send"]))
            deliveries[transport] = {key: counter[key] for key in ("expected", "timely", "missing", "late", "duplicate")}
            deliveries[transport].update(unique=counter["timely"],
                rate=counter["timely"] / counter["expected"] if counter["expected"] else None,
                indeterminateSends=counter["indeterminate"],
                latencyMs=percentiles(self.latencies[transport]["timely"]),
                lateLatencyMs=percentiles(self.latencies[transport]["late"]))
        return sends, {"byTransport": deliveries, "unmatched": self.unmatched,
                       "unauthorized": self.unauthorized, "registryOverflow": self.overflow}

    def close(self):
        self.attempt_file.close()
        self.sample_file.close()


class SocketMetricsClient:
    def __init__(self, environment, controller, user):
        # Imported after runner/locustfile monkey-patch, never from a network import above.
        import socketio
        from gevent.event import Event
        self.environment, self.controller, self.user = environment, controller, user
        self.ready = Event()
        self.client = socketio.Client(reconnection=False, request_timeout=controller.timeout,
                                      logger=False, engineio_logger=False)
        self.client.on("realtime:event", self._event)
        self.client.on("disconnect", self._disconnect)
        self.closed = False

    def _event(self, event):
        if not isinstance(event, dict):
            return
        payload = event.get("payload")
        if event.get("type") == "CONNECTED" and isinstance(payload, dict) and payload.get("userId") == self.user["id"]:
            self.ready.set()
        elif event.get("type") == "MESSAGE_CREATED":
            if (self.controller.phase in ("measurement", "drain") and isinstance(payload, dict)
                    and payload.get("roomId") != self.controller.frozen.get(self.user["id"])):
                self.controller.registry.unauthorized += 1
                return
            self.controller.registry.receive(self.user["id"], payload)

    def _disconnect(self, *args):
        if not self.closed:
            self.controller.disconnects += 1

    def connect(self, host):
        started = time.monotonic()
        error = None
        try:
            self.controller.connects["attempts"] += 1
            self.client.connect(host, auth={"sessionId": self.user["sessionId"]},
                                transports=["websocket"], wait_timeout=self.controller.timeout)
            if not self.ready.wait(timeout=self.controller.timeout):
                raise TimeoutError("CONNECTED event deadline exceeded")
            if self.client.transport() != "websocket":
                raise RuntimeError("Unexpected Socket.IO transport")
            self.controller.connects["success"] += 1
        except Exception as exc:
            error = exc
            self.controller.connects["failure"] += 1
            raise
        finally:
            self.environment.events.request.fire(request_type="SOCKET", name="connect",
                response_time=(time.monotonic() - started) * 1000, response_length=0,
                exception=error, context={"phase": "setup"})

    def send(self, attempt, content):
        import socketio
        error, outcome, message_id, timed_out = None, "indeterminate", None, False
        try:
            ack = self.client.call("message:send", {"roomId": attempt["roomId"], "content": content},
                                   timeout=self.controller.timeout)
            if not isinstance(ack, dict) or ack.get("ok") is not True:
                outcome = "error" if isinstance(ack, dict) and ack.get("ok") is False and isinstance(ack.get("error"), dict) else "indeterminate"
                raise ValueError("Socket command rejected or invalid ack")
            if not message_dto(ack.get("data"), attempt["senderId"], attempt["roomId"]) or ack["data"]["content"] != content:
                outcome = "indeterminate"
                raise ValueError("Invalid MessageDTO in ack")
            message_id, outcome = ack["data"]["id"], "success"
        except socketio.exceptions.TimeoutError as exc:
            error, outcome, timed_out = exc, "indeterminate", True
        except (socketio.exceptions.SocketIOError, OSError) as exc:
            error, outcome = exc, "indeterminate"
        except Exception as exc:
            error = exc
        finally:
            response_ms = (time.monotonic() - attempt["tSend"]) * 1000
            self.controller.registry.finish(attempt, outcome, message_id, response_ms, timed_out)
            self.environment.events.request.fire(request_type="SOCKET", name="message:send ack",
                response_time=response_ms, response_length=0, exception=error,
                context={"phase": attempt["phase"]})

    def close(self):
        self.closed = True
        self.client.disconnect()
