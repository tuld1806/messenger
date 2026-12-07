"""Independent sampler tests: no gevent/global module patching."""
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace

SPEC = importlib.util.spec_from_file_location('external_monitor_v2', Path(__file__).resolve().parents[1] / 'monitor.py')
monitor = importlib.util.module_from_spec(SPEC)
if SPEC.loader:
    SPEC.loader.exec_module(monitor)


class Gone(Exception):
    pass


class Process:
    def __init__(self, pid, created=10, cpu=1, rss=100, children=()):
        self.pid, self.created, self.cpu, self.rss, self.descendants = pid, created, cpu, rss, children

    def create_time(self):
        return self.created

    def cpu_times(self):
        return SimpleNamespace(user=self.cpu, system=0)

    def memory_info(self):
        return SimpleNamespace(rss=self.rss)

    def children(self, recursive=True):
        return list(self.descendants)


class SamplerTests(unittest.TestCase):
    def setUp(self):
        self.child = Process(20, cpu=2, rss=200)
        self.root = Process(10, children=[self.child])
        self.processes = {10: self.root}
        self.sampler = monitor.ProcessTreeSampler(self.process, (Gone,))
        self.roots = [{'component': 'postgres', 'pid': 10}]

    def process(self, pid):
        if pid not in self.processes:
            raise Gone()
        return self.processes[pid]

    def test_cpu_uses_actual_interval_and_includes_postgres_descendants(self):
        first = self.sampler.sample(self.roots, 100)[0]
        self.assertIsNone(first['cpuPercent'])
        self.assertEqual(first['rssBytes'], 300)
        self.root.cpu += .4
        self.child.cpu += .8
        second = self.sampler.sample(self.roots, 102)[0]
        self.assertAlmostEqual(second['cpuPercent'], 60)
        self.assertEqual(second['intervalSeconds'], 2)
        self.assertEqual(len(second['processes']), 2)
        self.assertIn('shared', second['rssAggregation'])

    def test_missing_or_reused_root_is_unavailable_never_zero(self):
        self.sampler.sample(self.roots, 100)
        self.root.created = 11
        reused = self.sampler.sample(self.roots, 101)[0]
        self.assertFalse(reused['available'])
        self.assertIsNone(reused['cpuPercent'])
        self.assertIsNone(reused['rssBytes'])
        self.processes.clear()
        missing = self.sampler.sample(self.roots, 102)[0]
        self.assertFalse(missing['available'])
        self.assertIsNone(missing['rssBytes'])

    def test_new_descendant_has_unknown_cpu_until_second_observation(self):
        self.sampler.sample(self.roots, 100)
        self.root.descendants = [self.child, Process(21)]
        row = self.sampler.sample(self.roots, 101)[0]
        self.assertIsNone(row['cpuPercent'])
        self.assertEqual(row['rssBytes'], 400)
        self.assertIsNone(row['processes'][-1]['cpuPercent'])

    def test_failed_descendant_read_cannot_be_reported_as_complete(self):
        self.child.memory_info = lambda: (_ for _ in ()).throw(Gone())
        row = self.sampler.sample(self.roots, 100)[0]
        self.assertFalse(row['available'])
        self.assertIsNone(row['rssBytes'])

    def test_atomic_runtime_files_join_workers_and_retain_phase(self):
        with tempfile.TemporaryDirectory() as folder:
            output = Path(folder)
            roots = output / '.monitor-roots.json'
            roots.write_text(json.dumps(self.roots))
            (output / 'worker-pids.json').write_text(json.dumps([{'component': 'worker-0', 'pid': 42}]))
            (output / 'phase-state.json').write_text('{"phase":"measurement","at":20}')
            found, phase, errors = monitor.read_runtime(output, roots)
            self.assertEqual([row['component'] for row in found], ['postgres', 'worker-0'])
            self.assertEqual(phase, 'measurement')
            self.assertEqual(errors, [])
            (output / 'worker-pids.json').write_text('{')
            self.assertTrue(monitor.read_runtime(output, roots)[2])

    def test_cpu_quota_and_affinity_are_reported_separately(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / 'cpu.max').write_text('150000 100000\n')
            result = monitor.cpu_allocation(SimpleNamespace(cpu_count=lambda: 8), affinity=[0, 1, 2, 3], cgroup_root=root)
            self.assertEqual(result['logicalCpuCount'], 8)
            self.assertEqual(result['affinityCpuCount'], 4)
            self.assertEqual(result['quotaCpuCount'], 1.5)
            self.assertEqual(result['availableCpuCount'], 1.5)


class ProcessIntegrationTests(unittest.TestCase):
    @unittest.skipUnless(importlib.util.find_spec('psutil'), 'requires the existing psutil dependency')
    def test_external_sampler_writes_rows_and_exits_on_signal(self):
        import os
        import signal
        import subprocess
        import sys
        import time
        with tempfile.TemporaryDirectory() as folder:
            output = Path(folder)
            roots = output / '.monitor-roots.json'
            roots.write_text(json.dumps([{'component': 'app', 'pid': os.getpid()}, {'component': 'postgres', 'pid': os.getpid()}]))
            child = subprocess.Popen([sys.executable, str(Path(__file__).resolve().parents[1] / 'monitor.py'), '--output', folder, '--roots', str(roots)],
                                     stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            try:
                self.assertEqual(json.loads(child.stdout.readline()), {'ready': True})
                time.sleep(1.05)
                child.send_signal(signal.SIGTERM)
                _, error = child.communicate(timeout=4)
                self.assertEqual(child.returncode, 0, error)
                rows = [json.loads(line) for line in (output / 'external-processes.jsonl').read_text().splitlines()]
                self.assertGreaterEqual(len(rows), 2)
                self.assertIsNone(rows[0]['intervalSeconds'])
                self.assertGreater(rows[1]['intervalSeconds'], .8)
                self.assertLess(rows[1]['intervalSeconds'], 1.3)
                self.assertTrue(rows[1]['components'][0]['available'])
                summary = json.loads((output / '.monitor-process-summary.json').read_text())
                self.assertTrue(summary['complete'])
                self.assertEqual(summary['components'], ['app', 'postgres'])
            finally:
                if child.poll() is None:
                    child.kill()
                    child.communicate()


if __name__ == '__main__':
    unittest.main()
