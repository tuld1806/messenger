#!/usr/bin/env python3
"""Single-worker Locust runner with explicit readiness/warm-up/reset/measure/drain."""
from gevent import monkey
monkey.patch_all()

import argparse
import csv
import html
import importlib.metadata
import json
import logging
import os
import platform
import sys
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

import gevent
import psutil
from locust.env import Environment
from locustfile import ReadApiUser, SharedRoomsChatUser, HotRoomChatUser
from socket_metrics import DeliveryRegistry

SCENARIOS = {"read-api": ReadApiUser, "shared-rooms-chat": SharedRoomsChatUser, "hot-room-chat": HotRoomChatUser}


def utc_now():
    return datetime.now(timezone.utc).isoformat()


def write_json(path, value):
    Path(path).write_text(json.dumps(value, indent=2) + "\n")


def hist_percentile(histogram, count, percentile):
    if not count:
        return None
    import math
    target = math.ceil(count * percentile)
    total = 0
    for latency, frequency in sorted(histogram.items()):
        total += frequency
        if total >= target:
            return latency
    return None


def group_stats(entries, seconds):
    count = sum(entry.num_requests for entry in entries)
    failed = sum(entry.num_failures for entry in entries)
    histogram = Counter()
    for entry in entries:
        histogram.update(entry.response_times)
    samples = sum(histogram.values())
    return {"requests": count, "failures": failed, "rps": count / seconds if seconds else 0,
            "latencyMs": {**{name: hist_percentile(histogram, samples, p)
                             for name, p in (("p50", .5), ("p95", .95), ("p99", .99))},
                          "max": max((entry.max_response_time for entry in entries), default=None)}}


class PhaseController:
    def __init__(self, runtime, output, scenario, users, timeout, clock=time.monotonic):
        self.runtime, self.output, self.scenario, self.users = runtime, Path(output), scenario, users
        self.timeout, self.clock = timeout, clock
        self.registry = DeliveryRegistry(output, runtime["runId"], timeout, clock)
        self.phase, self.phases, self.ready, self.frozen = "setup", [], {}, {}
        self.next_user, self.inflight, self.readiness_errors = 0, 0, 0
        self.user_errors = 0
        self.finished = False
        self.connects, self.disconnects, self.http_status = Counter(), 0, Counter()
        self.set_phase("setup")

    def allocate(self):
        index = self.next_user
        self.next_user += 1
        if index >= self.users:
            raise RuntimeError("Unexpected replacement user; run readiness invalid")
        return index

    def set_phase(self, phase):
        now = self.clock()
        if self.phases:
            previous = self.phases[-1]
            previous.update(endedAt=utc_now(), endedMonotonic=now,
                            durationSeconds=now - previous["startedMonotonic"])
        self.phase = self.registry.phase = phase
        self.phases.append({"phase": phase, "startedAt": utc_now(), "startedMonotonic": now})
        logging.info("phase=%s ready=%s inflight=%s", phase, len(self.ready), self.inflight)

    def freeze(self):
        if len(self.ready) != self.users or self.readiness_errors:
            raise RuntimeError("Readiness barrier missing requested users")
        self.frozen = dict(self.ready)

    def peers(self, sender_id, room_id):
        return [user_id for user_id, room in self.frozen.items() if room == room_id and user_id != sender_id]

    def reset(self, environment):
        if self.inflight:
            raise RuntimeError("Cannot reset while operations are in flight")
        if self.registry.overflow:
            raise RuntimeError("Warm-up correlation registry capacity exceeded")
        environment.stats.reset_all()
        self.registry.reset()
        self.http_status.clear()

    def close_phase(self):
        if self.phases and "endedAt" not in self.phases[-1]:
            now = self.clock()
            self.phases[-1].update(endedAt=utc_now(), endedMonotonic=now,
                durationSeconds=now - self.phases[-1]["startedMonotonic"])


def _assert_correlation(registry):
    if registry.overflow:
        raise RuntimeError("Correlation registry capacity exceeded")
    if registry.unauthorized:
        raise RuntimeError("Unauthorized message event observed")


def wait_until(predicate, timeout, message):
    deadline = time.monotonic() + timeout
    while not predicate():
        if time.monotonic() >= deadline:
            raise RuntimeError(message)
        gevent.sleep(.05)


def wait_duration(seconds):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        gevent.sleep(min(.1, max(0, deadline - time.monotonic())))


def resource_sampler(output, controller):
    process = psutil.Process()
    process.cpu_percent()
    with (output / "resources.csv").open("w", newline="", buffering=1) as stream:
        writer = csv.writer(stream)
        writer.writerow(("timestamp", "phase", "component", "pid", "cpuPercent", "rssBytes"))
        while not controller.finished:
            writer.writerow((utc_now(), controller.phase, "generator", os.getpid(), process.cpu_percent(), process.memory_info().rss))
            gevent.sleep(1)


def history_sampler(output, controller, environment):
    with (output / "locust-history.csv").open("w", newline="", buffering=1) as stream:
        writer = csv.writer(stream)
        writer.writerow(("Timestamp", "ElapsedSeconds", "Type", "Name", "Request Count", "Failure Count", "Requests/s"))
        while controller.phase in ("measurement", "drain"):
            elapsed = max(.001, time.monotonic() - controller.measurement_started)
            denominator = min(elapsed, controller.measurement_target)
            for (name, method), entry in sorted(environment.stats.entries.items()):
                writer.writerow((utc_now(), elapsed, method, name, entry.num_requests, entry.num_failures,
                                 entry.num_requests / denominator))
            gevent.sleep(1)


def export_stats(output, environment, seconds, summary):
    headers = ("Type", "Name", "Request Count", "Failure Count", "Median Response Time", "Average Response Time",
               "Min Response Time", "Max Response Time", "Average Content Size", "Requests/s", "Failures/s", "50%", "95%", "99%")
    rows = []
    for (name, method), entry in sorted(environment.stats.entries.items()):
        histogram_count = sum(entry.response_times.values())
        rows.append((method, name, entry.num_requests, entry.num_failures,
                     hist_percentile(entry.response_times, histogram_count, .5), entry.avg_response_time,
                     entry.min_response_time, entry.max_response_time, entry.avg_content_length,
                     entry.num_requests / seconds if seconds else 0, entry.num_failures / seconds if seconds else 0,
                     *[hist_percentile(entry.response_times, histogram_count, p) for p in (.5, .95, .99)]))
    with (output / "locust-stats.csv").open("w", newline="") as stream:
        writer = csv.writer(stream)
        writer.writerow(headers)
        writer.writerows(rows)
    with (output / "locust-failures.csv").open("w", newline="") as stream:
        writer = csv.writer(stream)
        writer.writerow(("Method", "Name", "Error", "Occurrences"))
        for error in environment.stats.errors.values():
            # Failure messages are controlled validators, never response body/token.
            writer.writerow((error.method, error.name, error.error, error.occurrences))
    # Render the same Locust histogram data, with measured duration denominator and
    # separate protocol rows; no misleading aggregate mixing requests and fan-out.
    table = "".join("<tr>" + "".join("<td>" + html.escape(str(cell)) + "</td>" for cell in row) + "</tr>" for row in rows)
    (output / "locust-report.html").write_text("<!doctype html><meta charset=utf-8><title>Messenger Locust report</title>"
        "<style>body{font:14px system-ui;margin:2rem}td,th{padding:.4rem;border:1px solid #bbb}table{border-collapse:collapse}</style>"
        "<h1>Messenger Locust measurement</h1><p>HTTP, socket ack and peer deliveries are separate metrics. "
        "Rates use measurement duration; drain is excluded. Percentiles in CSV use Locust response-time histograms. No product SLO.</p>"
        + "<table><tr>" + "".join("<th>" + html.escape(header) + "</th>" for header in headers) + "</tr>" + table + "</table>"
        + "<pre>" + html.escape(json.dumps(summary, indent=2)) + "</pre>")


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runtime", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--scenario", required=True, choices=SCENARIOS)
    parser.add_argument("--users", required=True, type=int)
    parser.add_argument("--spawn-rate", type=float, default=5)
    parser.add_argument("--warmup-seconds", type=float, default=60)
    parser.add_argument("--measure-seconds", type=float, default=180)
    parser.add_argument("--drain-seconds", type=float, default=10)
    parser.add_argument("--timeout-seconds", type=float, default=5)
    parser.add_argument("--smoke", action="store_true")
    args = parser.parse_args(argv)
    if not 1 <= args.users <= 100 or not 0 < args.spawn_rate <= 100:
        parser.error("users must be 1..100; spawn-rate must be >0 and <=100")
    if any(value <= 0 for value in (args.measure_seconds, args.drain_seconds, args.timeout_seconds)) or args.warmup_seconds < 0:
        parser.error("timings must be positive; warmup may be zero for smoke")
    if not args.smoke and (args.users not in (50, 100) or args.spawn_rate != 5 or args.warmup_seconds != 60
                           or args.measure_seconds != 180 or args.drain_seconds != 10):
        parser.error("nonstandard configuration requires --smoke; it is not a baseline")
    if args.drain_seconds < args.timeout_seconds:
        parser.error("drain-seconds must be >= timeout-seconds")
    return args


def main(argv=None):
    args = parse_args(argv)
    args.output.mkdir(parents=True, exist_ok=True)
    logging.basicConfig(filename=args.output / "runner.log", level=logging.INFO,
                        format="%(asctime)s %(levelname)s %(message)s", force=True)
    runtime = json.loads(args.runtime.read_text())
    if len(runtime["users"]) < args.users or not runtime.get("host", "").startswith("http://"):
        raise ValueError("Invalid fixture runtime")
    if args.smoke and args.scenario == "shared-rooms-chat" and args.users <= 10:
        # Exercise actual peer fan-out with 2–3 clients; baseline stays first 50/100.
        selected = runtime["users"][0:args.users * 10:10]
        if len(selected) != args.users:
            raise ValueError("Smoke fixture does not contain enough same-group users")
        runtime = {**runtime, "users": selected}
    controller = PhaseController(runtime, args.output, args.scenario, args.users, args.timeout_seconds)
    environment = Environment(user_classes=[SCENARIOS[args.scenario]], host=runtime["host"], stop_timeout=args.timeout_seconds + 1)
    environment.messenger_controller = controller
    def user_error(**kwargs):
        controller.user_errors += 1
    environment.events.user_error.add_listener(user_error)
    runner = environment.create_local_runner()
    resources = gevent.spawn(resource_sampler, args.output, controller)
    history = None
    status, reason, measured = "FAILED", None, 0
    started = utc_now()
    try:
        runner.start(args.users, args.spawn_rate)
        wait_until(lambda: len(controller.ready) == args.users or controller.readiness_errors > 0,
                   args.users / args.spawn_rate + args.timeout_seconds * 4 + 20, "Readiness timeout")
        controller.freeze()
        controller.set_phase("warmup")
        wait_duration(args.warmup_seconds)
        controller.set_phase("quiesce")
        wait_until(lambda: controller.inflight == 0, args.timeout_seconds + 2, "Warm-up operations did not quiesce")
        # Wait the full delivery observation window before resetting both stats.
        wait_duration(args.timeout_seconds)
        controller.reset(environment)
        controller.set_phase("measurement")
        controller.measurement_started = time.monotonic()
        controller.measurement_target = args.measure_seconds
        history = gevent.spawn(history_sampler, args.output, controller, environment)
        wait_duration(args.measure_seconds)
        measured = time.monotonic() - controller.measurement_started
        controller.set_phase("drain")
        wait_duration(args.drain_seconds)
        if controller.inflight:
            raise RuntimeError("Measurement operations remain in flight after drain")
        _assert_correlation(controller.registry)
        if controller.user_errors:
            raise RuntimeError("Unhandled Locust user task exception")
        controller.set_phase("complete")
        status = "DONE"
    except Exception as exc:
        reason = str(exc)
        logging.exception("Run failed")
        if controller.phase == "measurement":
            measured = time.monotonic() - controller.measurement_started
        controller.set_phase("failed")
    finally:
        controller.finished = True
        runner.quit()
        if history:
            history.kill(block=True)
        resources.kill(block=True)
        controller.close_phase()
        sends, delivery = controller.registry.summaries(args.measure_seconds if status == "DONE" else measured)
        try:
            _assert_correlation(controller.registry)
        except RuntimeError as exc:
            status, reason = "FAILED", reason or str(exc)
        entries = list(environment.stats.entries.values())
        summary = {"byTransport": sends, "httpSend": sends["http"], "socketSend": sends["socket"],
                   "http": group_stats([entry for entry in entries if entry.method != "SOCKET"], args.measure_seconds if status == "DONE" else measured),
                   "connections": {**controller.connects, "disconnects": controller.disconnects, "reconnects": 0},
                   "measurementSeconds": measured,
                   "httpStatusCounts": dict(controller.http_status),
                   "missingMetrics": ["app CPU/RSS (see wrapper resources if available)", "PostgreSQL CPU/RSS/connections/size", "event-loop lag (base has no instrumentation)"],
                   "python": platform.python_version(),
                   "versions": {name: importlib.metadata.version(name) for name in ("locust", "python-socketio", "python-engineio", "gevent", "websocket-client")}}
        write_json(args.output / "runtime-versions.json", {"python": summary["python"],
            **{key: summary["versions"][distribution] for key, distribution in
               (("locust", "locust"), ("pythonSocketio", "python-socketio"), ("pythonEngineio", "python-engineio"),
                ("gevent", "gevent"), ("websocketClient", "websocket-client"))}})
        write_json(args.output / "socket-summary.json", summary)
        write_json(args.output / "delivery-summary.json", delivery)
        phase_times = {"status": status, "valid": status == "DONE", "reason": reason,
                       "kind": "smoke" if args.smoke else "baseline", "scenario": args.scenario,
                       "requestedUsers": args.users, "readyUsers": len(controller.ready), "selectedUserIds": list(controller.frozen), "startedAt": started,
                       "finishedAt": utc_now(), "measurementSeconds": measured, "phases": controller.phases,
                       "timeoutSeconds": args.timeout_seconds, "userTaskErrors": controller.user_errors}
        write_json(args.output / "phase-times.json", phase_times)
        export_stats(args.output, environment, args.measure_seconds if status == "DONE" else measured, summary)
        controller.registry.close()
    print(json.dumps({"status": status, "reason": reason, "readyUsers": len(controller.ready), "measurementSeconds": measured}))
    return 0 if status == "DONE" else 1


if __name__ == "__main__":
    sys.exit(main())
