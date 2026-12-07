"""Real capture with deterministic fake transport and event clock."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from v2.capture import Capture
from v2.socket_client import SocketClient


class SocketTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.now = 100.0
        self.capture = Capture(Path(self.directory.name), 'a' * 32, 0, clock=lambda: self.now)
        self.controller = SimpleNamespace(capture=self.capture, phase='measurement', clock=lambda: self.now,
                                          timeout=5, request_results=[], socket_lost=lambda user_id: None)
        self.attempt = self.capture.begin('socket', {'id': 'a'}, 0, 'r', 'measurement')

    def tearDown(self):
        self.capture.close()
        self.directory.cleanup()

    def make_client(self, connected=True, ack=None):
        owner = self
        class Event:
            def clear(self):
                self.cleared = True
            def set(self):
                pass
            def wait(self, timeout):
                owner.now += timeout
                return False
        class Transport:
            namespaces = {'/': 'sid'} if connected else {}
            def on(self, *args):
                pass
            def emit(self, name, data, callback):
                self.callback = callback
                if ack is not None:
                    callback(ack)
        transport = Transport()
        transport.connected = connected
        client = SocketClient(self.controller, {'id': 'a'}, transport=transport, event_factory=Event)
        return client, transport

    def test_late_ack_callback_is_retained_without_second_request(self):
        client, transport = self.make_client()
        client.send(self.attempt)
        self.now = 107.0
        transport.callback({'ok': True, 'data': {'id': 'm', 'senderId': 'a', 'roomId': 'r',
            'content': self.attempt['content'], 'sender': {}, 'attachments': [], 'sentAt': 1}})
        self.capture.flush()
        requests = (Path(self.directory.name) / 'requests.jsonl').read_text().splitlines()
        responses = [json.loads(line) for line in (Path(self.directory.name) / 'responses.jsonl').read_text().splitlines()]
        self.assertEqual(len(requests), 1)
        self.assertEqual([row['kind'] for row in responses], ['deadline', 'response'])

    def test_disconnected_before_emit_is_explicit_local_failure(self):
        client, transport = self.make_client(False)
        result = client.send(self.attempt)
        self.assertEqual(result['outcome'], 'error')
        self.assertFalse(hasattr(transport, 'callback'))

    def test_malformed_ack_does_not_claim_persistence(self):
        client, transport = self.make_client(ack={'ok': True, 'data': {}})
        result = client.send(self.attempt)
        self.assertEqual(result['outcome'], 'indeterminate')

    def test_unexpected_disconnect_and_session_end_revoke_readiness(self):
        lost = []
        self.controller.socket_lost = lost.append
        client, _ = self.make_client()
        client._disconnect('transport close')
        self.assertTrue(client.ready.cleared)
        client._session_ended({'reason': 'expired'})
        self.assertEqual(lost, ['a', 'a'])

    def test_intentional_shutdown_does_not_invalidate_readiness(self):
        lost = []
        self.controller.socket_lost = lost.append
        client, _ = self.make_client()
        client.closed = True
        client._disconnect('client disconnect')
        self.assertEqual(lost, [])


if __name__ == '__main__':
    unittest.main()
