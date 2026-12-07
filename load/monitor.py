"""External, unpatched process-tree sampling for same-host load measurement v2.

CPU percentages use one logical core as 100%; RSS sums double-count shared pages.
No application internals, pool timing, or event-loop timing are inferred here.
"""
import argparse
import json
import math
import os
from pathlib import Path
import signal
import threading
import time

INTERVAL_SECONDS = 1.0
RSS_AGGREGATION = 'sum of process RSS bytes; shared physical pages may be double-counted'
COMPONENT_AGGREGATION = 'independent process trees; nested roots overlap, so do not sum component totals'


class ProcessTreeSampler:
    def __init__(self, process_factory, process_errors):
        self.process_factory = process_factory
        self.process_errors = process_errors
        self.identities = {}
        self.previous = {}
        self.previous_at = None

    def sample(self, roots, at):
        interval = None if self.previous_at is None else at - self.previous_at
        current, rows = {}, []
        for root in roots:
            name, pid = root['component'], root['pid']
            row = dict(component=name, pid=pid, createTime=None, available=False,
                       intervalSeconds=interval, cpuPercent=None, rssBytes=None,
                       rssAggregation=RSS_AGGREGATION, processes=[], errors=[])
            try:
                process = self.process_factory(pid)
                created = process.create_time()
                row['createTime'] = created
                identity = (pid, created)
                if name in self.identities and self.identities[name] != identity:
                    raise ValueError('root process identity changed')
                self.identities[name] = identity
                processes = [process] + process.children(recursive=True)
                seen = set()
                for child in processes:
                    try:
                        child_id = (child.pid, child.create_time())
                        if child_id in seen:
                            continue
                        seen.add(child_id)
                        cpu = child.cpu_times()
                        total = cpu.user + cpu.system
                        rss = child.memory_info().rss
                        old = self.previous.get(child_id)
                        percent = ((total - old) * 100 / interval
                                   if old is not None and interval and interval > 0 and total >= old else None)
                        current[child_id] = total
                        row['processes'].append(dict(pid=child.pid, createTime=child_id[1],
                                                     cpuPercent=percent, rssBytes=rss))
                    except self.process_errors:
                        row['errors'].append('descendant unavailable')
                if row['errors']:
                    raise ValueError('incomplete process tree')
                # Guard against exit/PID reuse while enumerating a tree.
                if process.create_time() != created:
                    raise ValueError('root process identity changed')
                row['available'] = True
                row['rssBytes'] = sum(item['rssBytes'] for item in row['processes'])
                if row['processes'] and all(item['cpuPercent'] is not None for item in row['processes']):
                    row['cpuPercent'] = sum(item['cpuPercent'] for item in row['processes'])
            except self.process_errors + (ValueError,):
                row['errors'].append('root or process tree unavailable')
            rows.append(row)
        self.previous, self.previous_at = current, at
        return rows


def cpu_allocation(psutil, affinity=None, cgroup_root=Path('/sys/fs/cgroup')):
    unavailable = []
    logical = psutil.cpu_count()
    if affinity is None:
        try:
            affinity = psutil.Process().cpu_affinity()
        except (AttributeError, OSError, psutil.Error):
            unavailable.append('CPU affinity unavailable')
    quota = None
    try:
        maximum, period = (cgroup_root / 'cpu.max').read_text().split()
        quota = None if maximum == 'max' else int(maximum) / int(period)
    except (OSError, ValueError, ZeroDivisionError):
        try:
            maximum = int((cgroup_root / 'cpu/cpu.cfs_quota_us').read_text())
            period = int((cgroup_root / 'cpu/cpu.cfs_period_us').read_text())
            quota = maximum / period if maximum > 0 else None
        except (OSError, ValueError, ZeroDivisionError):
            unavailable.append('cgroup CPU quota unavailable')
    counts = [value for value in (logical, len(affinity) if affinity else None, quota) if value is not None and value > 0]
    return dict(logicalCpuCount=logical, affinity=affinity,
                affinityCpuCount=len(affinity) if affinity else None,
                quotaCpuCount=quota, availableCpuCount=min(counts) if counts else None,
                cpuPercentBasis='one logical CPU = 100%', unavailable=unavailable)


def read_runtime(output, roots_path):
    roots, errors, phase = [], [], 'startup'
    for path, mandatory in ((roots_path, True), (output / 'worker-pids.json', False)):
        try:
            values = json.loads(path.read_text())
            if not isinstance(values, list):
                raise ValueError()
            for row in values:
                if not isinstance(row, dict) or not isinstance(row.get('component'), str) or type(row.get('pid')) is not int or row['pid'] <= 0:
                    raise ValueError()
                if any(prior['component'] == row['component'] for prior in roots):
                    raise ValueError()
                roots.append({'component': row['component'], 'pid': row['pid']})
        except FileNotFoundError:
            if mandatory:
                errors.append('monitor roots unavailable')
        except (OSError, ValueError, TypeError):
            errors.append('invalid ' + path.name)
    try:
        state = json.loads((output / 'phase-state.json').read_text())
        phase = state['phase']
        if not isinstance(phase, str):
            raise ValueError()
    except FileNotFoundError:
        pass
    except (OSError, ValueError, KeyError, TypeError):
        phase = 'unknown'
        errors.append('invalid phase-state.json')
    return roots, phase, errors


def run(output, roots_path):
    # Deliberately import only inside the independent subprocess, never gevent.
    import psutil
    output = Path(output)
    stopped = threading.Event()
    for name in (signal.SIGTERM, signal.SIGINT):
        signal.signal(name, lambda *_: stopped.set())
    sampler = ProcessTreeSampler(psutil.Process, (psutil.Error, OSError))
    allocation = cpu_allocation(psutil)
    summary = dict(samples=0, measurementSamples=0, complete=True,
                   cpuAllocation=allocation, components=[], errors=[],
                   rssAggregation=RSS_AGGREGATION, componentAggregation=COMPONENT_AGGREGATION,
                   physicalMemoryTotalBytes=psutil.virtual_memory().total,
                   physicalMemoryScope='host physical RAM; not process RSS or cgroup usage')
    observed = set()
    expected = set()
    due = time.monotonic()
    with (output / 'external-processes.jsonl').open('x', buffering=1) as stream:
        while not stopped.is_set():
            at = time.monotonic()
            roots, phase, errors = read_runtime(output, Path(roots_path))
            expected.update(root['component'] for root in roots)
            components = sampler.sample(roots, at)
            if phase == 'measurement':
                summary['measurementSamples'] += 1
                present = {item['component'] for item in components}
                if not {'app', 'postgres', 'worker-0', 'worker-1', 'coordinator'}.issubset(present):
                    errors.append('mandatory measurement component missing')
                if any(not item['available'] for item in components):
                    errors.append('mandatory measurement process unavailable')
            row = dict(measurementVersion=2, at=at, phase=phase,
                       intervalSeconds=None if summary['samples'] == 0 else at - previous_at,
                       components=components, errors=errors, cpuAllocation=allocation,
                       componentAggregation=COMPONENT_AGGREGATION)
            stream.write(json.dumps(row, allow_nan=False, separators=(',', ':')) + '\n')
            stream.flush()
            summary['samples'] += 1
            observed.update(item['component'] for item in components if item['available'])
            for error in errors:
                if error not in summary['errors']:
                    summary['errors'].append(error)
            if summary['samples'] == 1:
                print(json.dumps({'ready': True}), flush=True)
            previous_at = at
            due += INTERVAL_SECONDS
            # Do not create fake catch-up rows after a delayed observation.
            now = time.monotonic()
            if due <= now:
                due += (math.floor((now - due) / INTERVAL_SECONDS) + 1) * INTERVAL_SECONDS
            stopped.wait(max(0, due - time.monotonic()))
    missing = expected - observed
    if missing:
        summary['errors'].append('components never observed: ' + ', '.join(sorted(missing)))
    summary['components'] = sorted(observed)
    summary['complete'] = summary['samples'] > 0 and not summary['errors']
    target = output / '.monitor-process-summary.json'
    temporary = target.with_suffix('.tmp')
    temporary.write_text(json.dumps(summary, allow_nan=False))
    os.chmod(temporary, 0o600)
    temporary.replace(target)
    return 0 if summary['complete'] else 1


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--roots', type=Path, required=True)
    args = parser.parse_args()
    raise SystemExit(run(args.output, args.roots))
