"""Capture records deadlines once while preserving late evidence."""
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from v2.capture import Capture


class CaptureTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.now = 100.0
        self.capture = Capture(Path(self.tmp.name), 'a' * 32, 0, clock=lambda: self.now)

    def tearDown(self):
        self.capture.close()
        self.tmp.cleanup()

    def rows(self, name):
        self.capture.flush()
        return [json.loads(line) for line in (Path(self.tmp.name) / (name + '.jsonl')).read_text().splitlines()]

    def attempt(self):
        return self.capture.begin('socket', {'id': 'alice'}, 0, 'room', 'measurement')

    def test_timely_ack_produces_one_request(self):
        attempt = self.attempt()
        self.now += .05
        self.capture.response(attempt, 'success', 'message')
        self.assertEqual(self.capture.finish(attempt)['outcome'], 'success')
        self.capture.finish(attempt)
        self.assertEqual(len(self.rows('requests')), 1)
        self.assertEqual(len(self.rows('attempts')), 1)

    def test_late_ack_preserves_deadline_and_does_not_issue_second_request(self):
        attempt = self.attempt()
        self.now += 5.1
        self.assertEqual(self.capture.finish(attempt)['outcome'], 'timeout')
        self.now += 1
        self.capture.response(attempt, 'success', 'late-message')
        self.assertEqual(len(self.rows('requests')), 1)
        rows = self.rows('responses')
        self.assertEqual([row['kind'] for row in rows], ['deadline', 'response'])
        self.assertEqual(rows[1]['messageId'], 'late-message')

    def test_callback_after_horizon_is_not_correlated_as_in_window(self):
        attempt = self.attempt()
        self.now += 31
        self.capture.response(attempt, 'success', 'too-late')
        self.assertGreater(self.rows('responses')[0]['tResponse'], attempt['observationEnd'])

    def test_no_dispatch_failure_is_not_timeout(self):
        attempt = self.attempt()
        result = self.capture.finish(attempt, 'local_failure_before_dispatch', error='not_connected')
        self.assertEqual(result['outcome'], 'error')
        self.assertEqual(self.rows('responses')[0]['kind'], 'local_failure')

    def test_valid_event_keeps_marker_hash_and_original_receive_clock(self):
        attempt = self.attempt()
        self.now += .02
        self.capture.delivery('bob', {'id': 'm', 'senderId': 'alice', 'roomId': 'room',
            'content': attempt['content'], 'sender': {'id': 'alice'}, 'attachments': [], 'sentAt': 1})
        row = self.rows('deliveries')[0]
        self.assertEqual(row['marker'], attempt['marker'])
        self.assertEqual(row['contentHash'], hashlib.sha256(attempt['content'].encode()).hexdigest())
        self.assertAlmostEqual(row['tReceive'], 100.02)
        self.assertTrue(row['validDto'])

    def test_malformed_event_is_retained(self):
        self.capture.delivery('bob', {})
        self.assertFalse(self.rows('deliveries')[0]['validDto'])

    def test_phase_boundary_does_not_create_out_of_window_attempt(self):
        result = self.capture.begin('socket', {'id': 'alice'}, 0, 'room', 'measurement', phase_end=100)
        self.assertIsNone(result)
        self.assertEqual(self.rows('attempts'), [])

    def test_deadline_request_keeps_timer_lateness_as_separate_evidence(self):
        attempt = self.attempt()
        self.now += 5.25
        row = self.capture.finish(attempt)
        self.assertEqual(row['responseTimeMs'], 5000)
        self.assertEqual(self.rows('responses')[0]['observedAt'], 105.25)


if __name__ == '__main__':
    unittest.main()
