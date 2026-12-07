#!/usr/bin/env python3
"""Two-process, same-host Locust capture; no users run in this coordinator."""
import argparse
import json
import multiprocessing
import os
from pathlib import Path
import secrets
import signal
import sys
import time
from datetime import datetime, timezone


def utc_now():
    return datetime.now(timezone.utc).isoformat()


def atomic_json(path, value):
    path = Path(path)
    temporary = path.with_name(f'.{path.name}.{os.getpid()}.tmp')
    temporary.write_text(json.dumps(value, indent=2) + '\n')
    os.replace(temporary, path)


def build_assignments(runtime, scenario, users, smoke, epoch, spawn_rate):
    indices = list(range(users))
    if smoke and scenario == 'shared-rooms-chat' and users <= 10:
        indices = list(range(0, users * 10, 10))
    if not 3 <= users <= 100 or any(index >= len(runtime['users']) for index in indices):
        raise ValueError('Insufficient fixture users for two workers.')
    groups = [[], []]
    for position, index in enumerate(indices):
        user = runtime['users'][index]
        groups[position % 2].append({'index': index, 'userId': user['id'],
                                    'roomId': runtime['hotRoomId'] if scenario == 'hot-room-chat' else user['roomId'],
                                    'spawnAt': epoch + position / spawn_rate})
    return groups


def valid_release(path, nonce):
    try:
        return json.loads(Path(path).read_text()).get('runNonce') == nonce
    except (OSError, ValueError, AttributeError):
        return False


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--reconcile', type=Path)
    parser.add_argument('--snapshot', type=Path)
    parser.add_argument('--runtime', type=Path)
    parser.add_argument('--output', type=Path)
    parser.add_argument('--scenario', choices=('read-api', 'shared-rooms-chat', 'hot-room-chat'))
    parser.add_argument('--users', type=int)
    parser.add_argument('--workers', type=int, default=2)
    parser.add_argument('--spawn-rate', type=float, default=5)
    parser.add_argument('--kind', choices=('smoke', 'calibration', 'baseline'), default='baseline')
    parser.add_argument('--warmup-seconds', type=float)
    parser.add_argument('--measure-seconds', type=float)
    parser.add_argument('--timeout-seconds', type=float, default=5)
    parser.add_argument('--observation-seconds', type=float, default=30)
    parser.add_argument('--managed-lifecycle', action='store_true')
    args = parser.parse_args(argv)
    if args.reconcile:
        if not args.snapshot:
            parser.error('--reconcile requires --snapshot')
        return args
    if not args.runtime or not args.output or not args.scenario or args.users is None:
        parser.error('--runtime, --output, --scenario and --users are required')
    if args.workers != 2 or args.spawn_rate != 5 or args.timeout_seconds != 5 or args.observation_seconds != 30:
        parser.error('Baseline v2 requires two workers, total spawn-rate 5, deadline 5s and observation 30s')
    defaults = {'smoke': (2, 5), 'calibration': (15, 30), 'baseline': (60, 180)}[args.kind]
    if args.warmup_seconds is None:
        args.warmup_seconds = defaults[0]
    if args.measure_seconds is None:
        args.measure_seconds = defaults[1]
    if not 3 <= args.users <= 100 or args.warmup_seconds < 0 or args.measure_seconds <= 0:
        parser.error('Invalid user count or phase durations')
    if args.kind == 'baseline' and (args.users not in (50, 100) or (args.warmup_seconds, args.measure_seconds) != defaults):
        parser.error('Baseline requires 50/100 users, warmup 60 and measurement 180; use --kind smoke for short checks')
    if args.kind == 'calibration' and (args.users != 100 or args.scenario != 'hot-room-chat'
                                       or (args.warmup_seconds, args.measure_seconds) != defaults):
        parser.error('Calibration requires hot-room-chat 100, warmup 15 and measurement 30')
    return args


class Coordinator:
    def __init__(self, args, runtime):
        self.args, self.runtime, self.output = args, runtime, args.output
        self.nonce = secrets.token_hex(16)
        self.processes, self.pipes, self.messages = [], [], []
        self.ready, self.phases, self.errors = {}, [], []
        self.phase = 'setup'
        self.manifest = {'measurementVersion': 2, 'runId': runtime['runId'], 'runNonce': self.nonce,
                         'scenario': args.scenario, 'users': args.users, 'workers': 2, 'workerIds': [0, 1],
                         'kind': args.kind, 'timeoutSeconds': 5, 'observationSeconds': 30,
                         'measureSeconds': args.measure_seconds, 'executionStatus': 'FAILED',
                         'roomMap': {}, 'phases': self.phases, 'errors': self.errors}

    def pump(self, check_alive=True):
        for index, pipe in enumerate(self.pipes):
            while pipe.poll():
                try:
                    message = pipe.recv()
                except EOFError:
                    break
                if not isinstance(message, dict):
                    raise RuntimeError('Malformed worker control message')
                message['workerId'] = index
                self.messages.append(message)
                if message.get('event') == 'ready':
                    user_id, room = message.get('userId'), message.get('roomId')
                    if user_id in self.ready:
                        raise RuntimeError('Duplicate ready account across workers')
                    self.ready[user_id] = room
                if message.get('event') == 'unready':
                    start, at = self.manifest.get('measurementStart'), message.get('at')
                    before_measurement = (at < start if isinstance(at, (int, float)) and start is not None
                                          else self.phase in ('setup', 'warmup', 'quiesce'))
                    if before_measurement:
                        self.ready.pop(message.get('userId'), None)
                        raise RuntimeError('Socket readiness lost before measurement')
                if message.get('event') == 'error':
                    raise RuntimeError(f'Worker {index} failed; inspect its status/log')
        if check_alive:
            for index, process in enumerate(self.processes):
                if process.exitcode is not None:
                    raise RuntimeError(f'Worker {index} exited before coordinated completion ({process.exitcode})')

    def until(self, condition, timeout, reason):
        end = time.monotonic() + timeout
        while not condition():
            self.pump()
            if time.monotonic() >= end:
                raise TimeoutError(reason)
            time.sleep(.01)
        self.pump()

    def wait_until(self, end):
        while time.monotonic() < end:
            self.pump()
            time.sleep(min(.02, max(0, end - time.monotonic())))

    def set_phase(self, phase, duration=None):
        at = time.monotonic() + .25
        end = at + duration if duration is not None else None
        if phase == 'measurement':
            self.manifest.update(measurementStart=at, measurementEnd=end)
        for pipe in self.pipes:
            pipe.send({'command': 'phase', 'phase': phase, 'at': at, 'endsAt': end})
        self.until(lambda: all(any(message.get('event') == 'phase' and message.get('phase') == phase
                                  and message.get('workerId') == index for message in self.messages)
                               for index in (0, 1)), 10, f'Worker phase barrier failed: {phase}')
        if self.phases:
            self.phases[-1].update(endedMonotonic=at, durationSeconds=at - self.phases[-1]['startedMonotonic'])
        self.phase = phase
        self.phases.append({'phase': phase, 'startedMonotonic': at, 'startedAt': utc_now()})
        atomic_json(self.output / 'phase-state.json', {'phase': phase, 'at': at})
        atomic_json(self.output / 'capture-manifest.json', self.manifest)
        return end

    def run(self):
        from v2.worker import run_worker
        self.output.mkdir(parents=True, exist_ok=True)
        (self.output / 'workers').mkdir()  # fail closed on reused capture directories
        selected = build_assignments(self.runtime, self.args.scenario, self.args.users,
                                     self.args.kind == 'smoke', 0, 5)
        self.manifest['roomMap'] = {item['userId']: item['roomId'] for group in selected for item in group}
        self.manifest['selectedIndices'] = [item['index'] for item in sorted(
            selected[0] + selected[1], key=lambda item: item['spawnAt'])]
        self.manifest['startedAt'] = utc_now()
        context = multiprocessing.get_context('spawn')
        try:
            for index in (0, 1):
                parent, child = context.Pipe()
                config = {'workerId': index, 'runtime': self.runtime, 'scenario': self.args.scenario,
                          'output': str(self.output / 'workers' / f'worker-{index}'),
                          'runNonce': self.nonce, 'roomMap': self.manifest['roomMap'],
                          'timeoutSeconds': 5, 'observationSeconds': 30,
                          'assignedIndices': [item['index'] for item in selected[index]]}
                process = context.Process(target=run_worker, args=(child, config), name=f'load-worker-{index}')
                process.start()
                child.close()
                self.processes.append(process)
                self.pipes.append(parent)
            atomic_json(self.output / 'worker-pids.json', [{'component': 'coordinator', 'pid': os.getpid()},
                        *[{'component': f'worker-{index}', 'pid': process.pid} for index, process in enumerate(self.processes)]])
            self.until(lambda: sum(message.get('event') == 'initialized' for message in self.messages) == 2,
                       45, 'Worker initialization timed out')
            selected = build_assignments(self.runtime, self.args.scenario, self.args.users,
                                         self.args.kind == 'smoke', time.monotonic() + .3, 5)
            for index, pipe in enumerate(self.pipes):
                pipe.send({'command': 'spawn', 'assignments': selected[index]})
            self.until(lambda: len(self.ready) == self.args.users,
                       self.args.users / 5 + 40, 'Global readiness barrier failed')
            if self.ready != self.manifest['roomMap']:
                raise RuntimeError('Ready users differ from frozen global room map')
            warmup_end = self.set_phase('warmup', self.args.warmup_seconds)
            self.wait_until(warmup_end)
            quiesce_end = self.set_phase('quiesce', self.args.observation_seconds)
            self.wait_until(quiesce_end)
            measurement_end = self.set_phase('measurement', self.args.measure_seconds)
            self.wait_until(measurement_end)
            drain_end = self.set_phase('drain', self.args.observation_seconds)
            self.wait_until(drain_end)
            self.set_phase('observed')
            if self.args.managed_lifecycle:
                atomic_json(self.output / 'capture-ready.json', {'runNonce': self.nonce, 'at': time.monotonic()})
                self.until(lambda: valid_release(self.output / 'release-workers.json', self.nonce),
                           60, 'Managed lifecycle release timed out')
            for pipe in self.pipes:
                pipe.send({'command': 'stop'})
            for process in self.processes:
                process.join(timeout=15)
            if any(process.is_alive() or process.exitcode != 0 for process in self.processes):
                raise RuntimeError('Worker shutdown was incomplete')
            for index in (0, 1):
                status = json.loads((self.output / 'workers' / f'worker-{index}' / 'status.json').read_text())
                if not status.get('complete') or status.get('errors'):
                    raise RuntimeError(f'Worker {index} reported incomplete evidence')
            self.manifest['executionStatus'] = 'DONE'
        except BaseException as error:
            self.errors.append(type(error).__name__ + ': ' + str(error))
            self.manifest['executionStatus'] = 'FAILED'
        finally:
            for pipe in self.pipes:
                try:
                    pipe.send({'command': 'abort'})
                except (OSError, EOFError, BrokenPipeError):
                    pass
            for process in self.processes:
                if process.is_alive():
                    process.terminate()
                process.join(timeout=5)
                if process.is_alive():
                    process.kill()
                    process.join(timeout=5)
            for pipe in self.pipes:
                pipe.close()
            self.manifest['finishedAt'] = utc_now()
            if self.phases:
                end = time.monotonic()
                self.phases[-1].update(endedMonotonic=end, durationSeconds=end - self.phases[-1]['startedMonotonic'])
            atomic_json(self.output / 'capture-manifest.json', self.manifest)
            complete = self.manifest['executionStatus'] == 'DONE'
            measured = max(0, min(time.monotonic(), self.manifest.get('measurementEnd', 0))
                           - self.manifest.get('measurementStart', 0)) if 'measurementStart' in self.manifest else 0
            atomic_json(self.output / 'phase-times.json', {'measurementVersion': 2, 'status': 'DONE' if complete else 'FAILED',
                        'valid': complete, 'kind': self.args.kind, 'readyUsers': len(self.ready),
                        'requestedUsers': self.args.users, 'measurementSeconds': measured,
                        'phases': self.phases, 'reason': '; '.join(self.errors) or None,
                        'timeoutSeconds': 5, 'observationSeconds': 30, 'userTaskErrors': 0})
        return 0 if self.manifest['executionStatus'] == 'DONE' else 1


def main(argv=None):
    args = parse_args(argv)
    if args.reconcile:
        from v2.evidence import reconcile
        result = reconcile(args.reconcile, json.loads(args.snapshot.read_text()))
        print(json.dumps({'measurementVersion': 2, 'reconciled': True}))
        return 0
    runtime = json.loads(args.runtime.read_text())
    if not isinstance(runtime.get('host'), str) or not runtime['host'].startswith('http://'):
        raise ValueError('Invalid private runtime host')
    coordinator = Coordinator(args, runtime)
    def interrupt(signum, frame):
        raise KeyboardInterrupt('Interrupted by signal')
    for name in (signal.SIGINT, signal.SIGTERM):
        signal.signal(name, interrupt)
    code = coordinator.run()
    print(json.dumps({'measurementVersion': 2, 'status': coordinator.manifest['executionStatus']}))
    return code


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception as error:
        print(json.dumps({'status': 'FAILED', 'reason': type(error).__name__ + '; inspect capture artifacts'}))
        sys.exit(1)
