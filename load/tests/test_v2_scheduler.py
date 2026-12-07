"""Scheduler lag retains the expected tick's phase across a stalled boundary."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from v2.worker import PhaseTimeline, scheduler_sample


class SchedulerTests(unittest.TestCase):
    def test_stall_crossing_measurement_end_remains_measured(self):
        timeline = PhaseTimeline()
        timeline.record('measurement', 100, 110)
        timeline.record('drain', 110.25, 140.25)
        row = scheduler_sample(timeline, expected=109, actual=120)
        self.assertEqual(row, {'phase': 'measurement', 'expectedAt': 109, 'at': 120, 'lagMs': 11000})
        self.assertEqual(scheduler_sample(timeline, 120.1, 120.2)['phase'], 'drain')

    def test_future_command_does_not_relabel_earlier_tick(self):
        timeline = PhaseTimeline()
        timeline.record('warmup', 10, 12)
        timeline.record('quiesce', 12.25, 42.25)
        timeline.record('measurement', 42.5, 45.5)
        self.assertEqual(timeline.phase_at(9), 'setup')
        self.assertEqual(timeline.phase_at(11), 'warmup')
        self.assertEqual(timeline.phase_at(12.1), 'quiesce')
        self.assertEqual(timeline.phase_at(43), 'measurement')
        self.assertEqual(timeline.phase_at(46), 'drain')
