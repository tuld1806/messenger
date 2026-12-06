"""Verify correlation and phase isolation independently from a live application."""
from gevent import monkey
monkey.patch_all()

import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from socket_metrics import DeliveryRegistry, SocketMetricsClient, percentiles, message_dto
from runner import PhaseController, parse_args, _assert_correlation
from locust.env import Environment
from locustfile import PAYLOAD


class Clock:
    def __init__(self):
        self.now = 100

    def __call__(self):
        return self.now

    def advance(self, seconds):
        self.now += seconds


def dto(message_id="m", room_id="r", sender_id="a"):
    return {"id": message_id, "roomId": room_id, "senderId": sender_id,
            "sender": {"id": sender_id}, "content": "text", "attachments": [], "sentAt": 100}


class DeliveryTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.clock = Clock()
        self.registry = DeliveryRegistry(self.directory.name, "run", clock=self.clock)
        self.registry.phase = "measurement"

    def tearDown(self):
        self.registry.close()
        self.directory.cleanup()

    def begin(self, transport="socket", peers=("b", "c"), phase="measurement"):
        return self.registry.begin(transport, "a", "r", peers, "text", phase)

    def test_events_before_ack_are_correlated_and_sender_excluded(self):
        attempt = self.begin()
        self.clock.advance(.02)
        for user in ("a", "b", "c"):
            self.registry.receive(user, dto())
        self.clock.advance(.03)
        self.registry.finish(attempt, "success", "m", 50)
        sends, delivery = self.registry.summaries(180)
        self.assertEqual(sends["socket"]["success"], 1)
        self.assertEqual(delivery["byTransport"]["socket"]["expected"], 2)
        self.assertEqual(delivery["byTransport"]["socket"]["timely"], 2)
        self.assertEqual(delivery["byTransport"]["socket"]["missing"], 0)
        self.assertAlmostEqual(delivery["byTransport"]["socket"]["latencyMs"]["p95"], 20)

    def test_duplicate_wrong_room_and_unexpected_receiver_are_separate(self):
        attempt = self.begin()
        self.registry.finish(attempt, "success", "m", 1)
        for user, room in (("b", "r"), ("b", "r"), ("e", "r"), ("c", "wrong")):
            self.registry.receive(user, dto(room_id=room))
        _, result = self.registry.summaries(180)
        self.assertEqual(result["byTransport"]["socket"]["duplicate"], 1)
        self.assertEqual(result["unauthorized"], 2)
        self.assertEqual(result["byTransport"]["socket"]["missing"], 1)

    def test_disconnect_does_not_remove_frozen_expected_peer(self):
        peers = ["b", "c"]
        attempt = self.begin(peers=peers)
        peers.remove("c")
        self.registry.finish(attempt, "success", "m", 1)
        self.registry.receive("b", dto())
        _, result = self.registry.summaries(180)
        self.assertEqual(result["byTransport"]["socket"]["expected"], 2)
        self.assertEqual(result["byTransport"]["socket"]["rate"], .5)

    def test_late_first_event_counts_missing_deadline_not_timely_latency(self):
        attempt = self.begin(peers=("b",))
        self.registry.finish(attempt, "success", "m", 1)
        self.clock.advance(6)
        self.registry.prune()
        self.registry.receive("b", dto())
        _, result = self.registry.summaries(180)
        group = result["byTransport"]["socket"]
        self.assertEqual((group["late"], group["missing"], group["timely"]), (1, 1, 0))
        self.assertIsNone(group["latencyMs"]["p95"])
        self.assertEqual(group["lateLatencyMs"]["p95"], 6000)

    def test_unknown_ack_does_not_claim_delivery_or_resend(self):
        attempt = self.begin()
        self.registry.receive("b", dto())
        self.registry.finish(attempt, "indeterminate", timed_out=True)
        sends, result = self.registry.summaries(180)
        self.assertEqual(sends["socket"]["attempts"], 1)
        self.assertEqual(sends["socket"]["timeout"], 1)
        self.assertEqual(sends["socket"]["indeterminate"], 1)
        self.assertEqual(result["byTransport"]["socket"]["expected"], 0)
        self.assertEqual(result["unmatched"], 1)

    def test_transport_outcomes_do_not_mix_with_peer_fanout(self):
        for transport, message_id in (("http", "m1"), ("socket", "m2")):
            attempt = self.begin(transport)
            self.registry.finish(attempt, "success", message_id, 10)
            for user in ("b", "c"):
                self.registry.receive(user, dto(message_id=message_id))
        sends, result = self.registry.summaries(180)
        for transport in ("http", "socket"):
            self.assertEqual(sends[transport]["attempts"], 1)
            self.assertEqual(result["byTransport"][transport]["expected"], 2)
            self.assertAlmostEqual(sends[transport]["successfulSendsPerSecond"], 1 / 180)

    def test_reset_discards_warmup_counters_but_attempt_log_keeps_phase(self):
        attempt = self.begin(phase="warmup")
        self.registry.finish(attempt, "success", "warmup", 1)
        self.registry.receive("b", dto(message_id="warmup"))
        self.registry.reset()
        attempt = self.begin()
        self.registry.finish(attempt, "success", "measured", 2)
        sends, result = self.registry.summaries(180)
        self.assertEqual(sends["socket"]["attempts"], 1)
        self.assertEqual(result["byTransport"]["socket"]["expected"], 2)
        rows = [json.loads(line) for line in Path(self.directory.name, "send-attempts.jsonl").read_text().splitlines()]
        self.assertEqual([row["phase"] for row in rows], ["warmup", "measurement"])
        self.assertTrue(all("sessionId" not in row for row in rows))

    def test_warmup_event_after_reset_is_excluded_by_tombstone(self):
        attempt = self.begin(phase="warmup")
        self.registry.finish(attempt, "success", "warmup", 1)
        self.registry.reset()
        self.clock.advance(1)
        self.registry.receive("b", dto(message_id="warmup"))
        _, result = self.registry.summaries(180)
        self.assertEqual(result["unmatched"], 0)
        self.assertEqual(result["byTransport"]["socket"]["expected"], 0)

    def test_inflight_registry_bound_marks_overflow(self):
        self.registry.limit = 3
        for index in range(10):
            self.registry.receive("b", dto(message_id=str(index)))
        self.assertLessEqual(len(self.registry.records) + self.registry.pending_count, 3)
        self.assertGreater(self.registry.overflow, 0)

    def test_expired_unmatched_events_are_pruned(self):
        self.registry.receive("b", dto())
        self.clock.advance(16)
        self.registry.prune()
        self.assertEqual(len(self.registry.pending), 0)
        self.assertEqual(self.registry.unmatched, 1)

    def test_measurement_unmatched_counts_after_complete_phase(self):
        self.registry.receive("b", dto())
        self.registry.phase = "complete"
        _, result = self.registry.summaries(180)
        self.assertEqual(result["unmatched"], 1)

    def test_old_warmup_id_remains_excluded_after_record_retention(self):
        attempt = self.begin(phase="warmup")
        self.registry.finish(attempt, "success", "warmup", 1)
        self.clock.advance(40)
        self.registry.prune()
        self.assertFalse(self.registry.records)
        self.registry.reset()
        self.clock.advance(100)
        self.registry.receive("b", dto(message_id="warmup"))
        self.registry.phase = "complete"
        _, result = self.registry.summaries(180)
        self.assertEqual(result["unmatched"], 0)

    def test_payload_has_128_codepoints_and_survives_production_trim(self):
        self.assertEqual(len(PAYLOAD), 128)
        self.assertEqual(PAYLOAD, PAYLOAD.strip())

    def test_event_at_exact_deadline_is_timely_without_missing_double_count(self):
        attempt = self.begin(peers=("b",))
        self.registry.finish(attempt, "success", "m", 1)
        self.clock.advance(5)
        self.registry.prune()
        self.registry.receive("b", dto())
        _, result = self.registry.summaries(180)
        group = result["byTransport"]["socket"]
        self.assertEqual((group["timely"], group["missing"]), (1, 0))

    def test_malformed_ack_is_unknown_while_explicit_rejection_is_error(self):
        from types import SimpleNamespace
        environment = Environment()
        events = []
        environment.events.request.add_listener(lambda **kwargs: events.append(kwargs))
        for ack, expected in (({}, "indeterminate"), ({"ok": False, "error": {"code": "ROOM_BANNED"}}, "error")):
            client = object.__new__(SocketMetricsClient)
            client.environment = environment
            client.controller = SimpleNamespace(timeout=5, registry=self.registry)
            client.client = SimpleNamespace(call=lambda *args, result=ack, **kwargs: result)
            client.send(self.begin(), "text")
            row = json.loads(Path(self.directory.name, "send-attempts.jsonl").read_text().splitlines()[-1])
            self.assertEqual(row["outcome"], expected)
        self.assertEqual(len(events), 2)
        self.assertTrue(all(event["exception"] is not None for event in events))
        self.assertTrue(all(event["request_type"] == "SOCKET" for event in events))

    def test_errors_are_counted_without_expected_delivery(self):
        self.registry.finish(self.begin("http"), "error", response_ms=10)
        sends, result = self.registry.summaries(180)
        self.assertEqual(sends["http"]["error"], 1)
        self.assertEqual(result["byTransport"]["http"]["expected"], 0)


class PhaseTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.clock = Clock()
        self.controller = PhaseController({"runId": "test", "users": []}, self.directory.name,
                                           "shared-rooms-chat", 2, 5, clock=self.clock)

    def tearDown(self):
        self.controller.registry.close()
        self.directory.cleanup()

    def test_unauthorized_events_invalidate_even_with_perfect_delivery_rate(self):
        self.controller.registry.unauthorized = 1
        with self.assertRaisesRegex(RuntimeError, "Unauthorized"):
            _assert_correlation(self.controller.registry)
        self.controller.registry.unauthorized = 0
        self.controller.registry.counts["socket"]["missing"] = 5
        # Missing deliveries alone are an observation, not an unstated SLO failure.
        _assert_correlation(self.controller.registry)

    def test_barrier_rejects_partial_readiness(self):
        self.controller.ready["a"] = "room"
        with self.assertRaisesRegex(RuntimeError, "Readiness"):
            self.controller.freeze()

    def test_freeze_preserves_audience_after_disconnect(self):
        self.controller.ready.update(a="r", b="r")
        self.controller.freeze()
        self.controller.ready.pop("b")
        self.assertEqual(self.controller.peers("a", "r"), ["b"])

    def test_phase_durations_and_reset_both_metrics(self):
        env = Environment()
        self.controller.set_phase("warmup")
        env.stats.log_request("GET", "/api/auth/me", 10, 100)
        self.controller.registry.finish(self.controller.registry.begin("http", "a", "r", [], "text", "measurement"), "error")
        self.clock.advance(60)
        self.controller.set_phase("quiesce")
        self.controller.reset(env)
        self.assertEqual(env.stats.total.num_requests, 0)
        self.assertEqual(self.controller.registry.counts["http"]["attempts"], 0)
        self.assertEqual(self.controller.phases[-2]["durationSeconds"], 60)
        self.controller.inflight = 1
        with self.assertRaisesRegex(RuntimeError, "in flight"):
            self.controller.reset(env)

    def test_smoke_cannot_be_mislabeled_baseline(self):
        argv = ["--runtime", "r.json", "--output", "out", "--scenario", "read-api", "--users", "3",
                "--warmup-seconds", "1", "--measure-seconds", "2"]
        with self.assertRaises(SystemExit):
            parse_args(argv)
        self.assertTrue(parse_args(argv + ["--smoke"]).smoke)

    def test_drain_must_cover_send_deadline(self):
        argv = ["--runtime", "r.json", "--output", "out", "--scenario", "read-api", "--users", "50", "--drain-seconds", "1", "--smoke"]
        with self.assertRaises(SystemExit):
            parse_args(argv)

    def test_percentile_uses_observed_samples_not_timeout_placeholder(self):
        self.assertEqual(percentiles([1, 2, 10])["p95"], 10)
        self.assertIsNone(percentiles([])["p95"])

    def test_message_validator_rejects_partial_dto(self):
        self.assertFalse(message_dto({"id": "m"}))
        self.assertTrue(message_dto(dto(), sender_id="a", room_id="r"))
        self.assertFalse(message_dto(dto(), sender_id="other"))


if __name__ == "__main__":
    unittest.main()
