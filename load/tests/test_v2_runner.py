"""Coordinator invariants, independent of a running application."""
import importlib.util
import contextlib
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from types import SimpleNamespace

LOAD = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(LOAD))


def load_runner():
    spec = importlib.util.spec_from_file_location('v2_runner_under_test', LOAD / 'v2_runner.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class CoordinatorTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.runner = load_runner()

    def runtime(self):
        return {'users': [{'id': f'u{i}', 'roomId': f'r{i % 10}'} for i in range(100)], 'hotRoomId': 'hot'}

    def test_assignments_are_unique_preserve_fixture_index_and_global_rate(self):
        result = self.runner.build_assignments(self.runtime(), 'hot-room-chat', 50, False, 100.0, 5)
        flat = sorted(result[0] + result[1], key=lambda item: item['spawnAt'])
        self.assertEqual([item['index'] for item in flat], list(range(50)))
        self.assertEqual([len(group) for group in result], [25, 25])
        self.assertEqual([item['roomId'] for item in flat], ['hot'] * 50)
        for i, item in enumerate(flat):
            self.assertAlmostEqual(item['spawnAt'], 100 + i / 5)

    def test_shared_smoke_is_same_room_on_both_workers(self):
        groups = self.runner.build_assignments(self.runtime(), 'shared-rooms-chat', 3, True, 0, 5)
        self.assertEqual([[item['index'] for item in group] for group in groups], [[0, 20], [10]])
        self.assertEqual({item['roomId'] for group in groups for item in group}, {'r0'})

    def test_profile_rejects_shortened_baseline_and_observation_deadline(self):
        base = ['--runtime', '/tmp/runtime', '--output', '/tmp/output', '--scenario', 'hot-room-chat',
                '--users', '100', '--spawn-rate', '5', '--kind', 'baseline']
        args = self.runner.parse_args(base)
        self.assertEqual((args.workers, args.timeout_seconds, args.observation_seconds), (2, 5, 30))
        for extra in (['--measure-seconds', '5'], ['--workers', '1'], ['--observation-seconds', '5']):
            with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                self.runner.parse_args(base + extra)

    def test_calibration_profile_defaults_and_smoke_minimum(self):
        base = ['--runtime', '/tmp/runtime', '--output', '/tmp/output', '--scenario', 'hot-room-chat', '--users', '100']
        args = self.runner.parse_args(base + ['--kind', 'calibration'])
        self.assertEqual((args.warmup_seconds, args.measure_seconds), (15, 30))
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            self.runner.parse_args([*base[:-1], '2', '--kind', 'smoke', '--measure-seconds', '1'])

    def test_release_requires_current_nonce(self):
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / 'release-workers.json'
            target.write_text(json.dumps({'runNonce': 'old'}))
            self.assertFalse(self.runner.valid_release(target, 'new'))
            target.write_text(json.dumps({'runNonce': 'new'}))
            self.assertTrue(self.runner.valid_release(target, 'new'))
            target.write_text('{')
            self.assertFalse(self.runner.valid_release(target, 'new'))

    def test_setup_disconnect_revokes_global_readiness(self):
        with tempfile.TemporaryDirectory() as directory:
            coordinator = self.runner.Coordinator(SimpleNamespace(output=Path(directory), scenario='hot-room-chat',
                users=3, kind='smoke', measure_seconds=1), {'runId': 'test'})
            messages = iter([{'event': 'ready', 'userId': 'u0', 'roomId': 'r'},
                             {'event': 'unready', 'userId': 'u0'}])
            class Pipe:
                remaining = 2
                def poll(self):
                    return self.remaining > 0
                def recv(self):
                    self.remaining -= 1
                    return next(messages)
            coordinator.pipes = [Pipe()]
            with self.assertRaisesRegex(RuntimeError, 'readiness'):
                coordinator.pump(check_alive=False)
            self.assertNotIn('u0', coordinator.ready)

    def test_measurement_disconnect_preserves_frozen_expected_receivers(self):
        with tempfile.TemporaryDirectory() as directory:
            coordinator = self.runner.Coordinator(SimpleNamespace(output=Path(directory), scenario='hot-room-chat',
                users=3, kind='smoke', measure_seconds=1), {'runId': 'test'})
            coordinator.phase = 'measurement'
            coordinator.ready = {'u0': 'r'}
            class Pipe:
                remaining = True
                def poll(self):
                    return self.remaining
                def recv(self):
                    self.remaining = False
                    return {'event': 'unready', 'userId': 'u0'}
            coordinator.pipes = [Pipe()]
            coordinator.pump(check_alive=False)
            self.assertEqual(coordinator.ready, {'u0': 'r'})

    def test_measurement_disconnect_during_phase_ack_barrier_is_not_setup_failure(self):
        with tempfile.TemporaryDirectory() as directory:
            coordinator = self.runner.Coordinator(SimpleNamespace(output=Path(directory), scenario='hot-room-chat',
                users=3, kind='smoke', measure_seconds=1), {'runId': 'test'})
            coordinator.phase = 'quiesce'
            coordinator.manifest['measurementStart'] = 100
            coordinator.ready = {'u0': 'r'}
            class Pipe:
                remaining = True
                def poll(self):
                    return self.remaining
                def recv(self):
                    self.remaining = False
                    return {'event': 'unready', 'userId': 'u0', 'at': 100.1}
            coordinator.pipes = [Pipe()]
            coordinator.pump(check_alive=False)
            self.assertEqual(coordinator.ready, {'u0': 'r'})


if __name__ == '__main__':
    unittest.main()
