"""Spawn target: monkey patch inside the worker, never in its coordinator."""
import json
import math
import os
from pathlib import Path
import random
import time


class PhaseTimeline:
    """Use scheduled monotonic boundaries even when the worker wakes late."""
    def __init__(self):
        self.windows = []

    def record(self, phase, at, ends_at):
        self.windows.append((phase, at, ends_at))

    def phase_at(self, at):
        for phase, start, end in reversed(self.windows):
            if at >= start:
                if end is not None and at >= end:
                    return {'measurement': 'drain', 'warmup': 'quiesce'}.get(phase, phase)
                return phase
        return 'setup'


def scheduler_sample(timeline, expected, actual):
    return {'phase': timeline.phase_at(expected), 'expectedAt': expected, 'at': actual,
            'lagMs': max(0, actual - expected) * 1000}


def run_worker(pipe, config):
    from gevent import monkey
    monkey.patch_all()
    import gevent
    from gevent.event import Event
    from locust import HttpUser, task
    from locust.env import Environment
    from locust.exception import StopUser
    from .dto import user_dto, room_dto, message_dto
    from .capture import Capture
    from .socket_client import SocketClient, valid_message

    output = Path(config['output'])
    output.mkdir(parents=True, exist_ok=False)
    capture = Capture(output, config['runNonce'], config['workerId'])
    class Controller:
        def __init__(self):
            self.capture, self.phase = capture, 'setup'
            self.phase_end, self.finished, self.timeout = None, False, 5
            self.clock, self.phase_event = time.monotonic, Event()
            self.allocation, self.ready, self.errors = [], [], []
            self.pending_jobs = []
            self.observed_at = None
            self.timeline = PhaseTimeline()

        def fail(self, error):
            reason = type(error).__name__
            self.errors.append(reason)
            pipe.send({'event': 'error', 'reason': reason})

        def active(self):
            return (self.phase in ('warmup', 'measurement') and not self.finished
                    and (self.phase_end is None or self.clock() < self.phase_end))

        def phase_at(self, at):
            return self.timeline.phase_at(at)

        def socket_lost(self, user_id):
            at = self.clock()
            if self.phase_at(at) in ('setup', 'warmup', 'quiesce'):
                if user_id in self.ready:
                    self.ready.remove(user_id)
                self.errors.append('SocketReadinessLost')
            pipe.send({'event': 'unready', 'userId': user_id, 'at': at})

    controller = Controller()

    class FixtureUser(HttpUser):
        abstract = False
        host = config['runtime']['host']

        def wait_time(self):
            return self.rng.uniform(.5, 2) if hasattr(self, 'rng') else 1

        def read(self, path, name, check):
            at = controller.clock()
            phase = controller.phase_at(at)
            with self.client.get(path, name=name, timeout=5, catch_response=True,
                                 context={'phase': phase, 'issuedAt': at}) as response:
                if response.status_code == 0:
                    response.failure('transport_failure')
                    return None
                try:
                    body = response.json()
                    paged = not name.endswith(('/history', '/search')) or (
                        isinstance(body.get('page'), dict) and isinstance(body['page'].get('hasMore'), bool)
                        and (body['page'].get('nextBeforeMessageId') is None
                             or isinstance(body['page']['nextBeforeMessageId'], str)))
                    if response.status_code != 200 or not isinstance(body, dict) or not check(body.get('data')) or not paged:
                        response.failure('invalid_status_or_dto')
                        return None
                    return body['data']
                except (ValueError, TypeError, AttributeError):
                    response.failure('invalid_json_dto')
                    return None

        def on_start(self):
            self.socket = None
            try:
                self.index = controller.allocation.pop(0)
                self.fixture = config['runtime']['users'][self.index]
                self.rng = random.Random(config['runtime']['seed'] + self.index)
                self.room_id = config['roomMap'][self.fixture['id']]
                self.client.headers['Authorization'] = 'Bearer ' + self.fixture['sessionId']
                self.cursor = next((room.get('cursorMessageId') for room in config['runtime']['rooms']
                                    if room['id'] == self.room_id), None)
                me = self.read('/api/auth/me', '/api/auth/me', user_dto)
                overview = self.read(f'/api/chatrooms/{self.room_id}/overview', '/api/chatrooms/:id/overview', room_dto)
                membership = overview.get('viewerMembership') if overview else None
                if not me or me['id'] != self.fixture['id'] or not membership or membership.get('userId') != self.fixture['id'] or membership.get('isInRoom') is not True:
                    raise ValueError('Invalid fixture readiness')
                if config['scenario'] != 'read-api':
                    self.socket = SocketClient(controller, self.fixture)
                    self.socket.connect(self.host)
                controller.ready.append(self.fixture['id'])
                pipe.send({'event': 'ready', 'userId': self.fixture['id'], 'roomId': self.room_id})
            except Exception as error:
                controller.fail(error)
                raise StopUser()

        def on_stop(self):
            if self.socket:
                self.socket.close()

        def send_http(self):
            attempt = capture.begin('http', self.fixture, self.index, self.room_id, controller.phase, controller.phase_end)
            if attempt is None:
                return
            try:
                with self.client.post(f'/api/chatrooms/{self.room_id}/messages',
                        json={'content': attempt['content']}, name='/api/chatrooms/:id/messages',
                        timeout=max(.001, attempt['ackDeadline'] - controller.clock()), catch_response=True,
                        context={'captured': True, 'phase': attempt['phase']}) as response:
                    at = controller.clock()
                    if response.status_code == 0:
                        if at >= attempt['ackDeadline']:
                            capture.finish(attempt, error='http_transport_failure', http_status=0)
                        else:
                            capture.finish(attempt, 'indeterminate', error='http_transport_failure', http_status=0)
                        response.failure('http_transport_failure')
                        return
                    try:
                        body = response.json()
                        if response.status_code == 201 and isinstance(body, dict) and valid_message(body.get('data'), attempt):
                            capture.response(attempt, 'success', body['data']['id'], http_status=201, at=at)
                        else:
                            outcome = 'rejected' if 400 <= response.status_code < 500 else 'indeterminate'
                            capture.response(attempt, outcome, http_status=response.status_code, error='http_status_or_dto', at=at)
                            response.failure('http_status_or_dto')
                    except (ValueError, TypeError, AttributeError):
                        capture.response(attempt, 'indeterminate', http_status=response.status_code, error='invalid_send_json', at=at)
                        response.failure('invalid_send_json')
                capture.finish(attempt)
            except Exception as error:
                capture.finish(attempt, 'indeterminate', error=type(error).__name__)

        @task
        def execute(self):
            while not controller.active():
                if controller.finished:
                    raise StopUser()
                controller.phase_event.clear()
                controller.phase_event.wait(timeout=.1)
            if config['scenario'] == 'read-api':
                operation = self.rng.choices(('me', 'listing', 'mine', 'overview', 'history'), (1, 1, 1, 2, 5))[0]
            else:
                operation = self.rng.choices(('socket', 'http', 'history', 'search'), (60, 20, 15, 5))[0]
            if operation == 'socket':
                attempt = capture.begin('socket', self.fixture, self.index, self.room_id, controller.phase, controller.phase_end)
                if attempt is None:
                    return
                result = self.socket.send(attempt)
                self.environment.events.request.fire(request_type='SOCKET', name='message:send ack',
                    response_time=result['responseTimeMs'], response_length=0,
                    exception=None if result['outcome'] == 'success' else RuntimeError(result['outcome']),
                    context={'captured': True, 'phase': attempt['phase']})
            elif operation == 'http':
                self.send_http()
            elif operation == 'me':
                self.read('/api/auth/me', '/api/auth/me', user_dto)
            elif operation in ('listing', 'mine'):
                self.read(f'/api/chatrooms/{operation}?limit=50', f'/api/chatrooms/{operation}',
                          lambda rows: isinstance(rows, list) and all(room_dto(row) for row in rows))
            elif operation == 'overview':
                self.read(f'/api/chatrooms/{self.room_id}/overview', '/api/chatrooms/:id/overview', room_dto)
            elif operation == 'history':
                suffix = f'&beforeMessageId={self.cursor}' if self.cursor else ''
                self.read(f'/api/chatrooms/{self.room_id}/history?limit=50{suffix}', '/api/chatrooms/:id/history',
                          lambda rows: isinstance(rows, list) and all(message_dto(row) for row in rows))
            else:
                self.read(f'/api/chatrooms/{self.room_id}/search?q=Fixture&limit=50', '/api/chatrooms/:id/search',
                          lambda rows: isinstance(rows, list) and all(message_dto(row) for row in rows))

    environment = Environment(user_classes=[FixtureUser], host=config['runtime']['host'], stop_timeout=6)
    runner = environment.create_local_runner()

    def request_result(request_type, name, response_time, response_length, exception=None, context=None, response=None, **kwargs):
        context = context or {}
        if context.get('captured'):
            return
        row = {'phase': context.get('phase', controller.phase), 'requestType': request_type, 'name': name,
               'responseTimeMs': response_time, 'responseLength': response_length,
               'outcome': 'success' if exception is None else 'error',
               'tStart': context.get('issuedAt', controller.clock() - response_time / 1000)}
        if response is not None:
            row['httpStatus'] = response.status_code
        if exception is not None:
            row['errorCode'] = type(exception).__name__
        capture.writers['requests'].write(row)

    environment.events.request.add_listener(request_result)
    environment.events.user_error.add_listener(lambda exception, **kwargs: controller.fail(exception))

    def spawn_users(assignments):
        try:
            for item in assignments:
                gevent.sleep(max(0, item['spawnAt'] - controller.clock()))
                controller.allocation.append(item['index'])
                runner.spawn_users({'FixtureUser': 1}, wait=False)
        except Exception as error:
            controller.fail(error)

    def apply_phase(command):
        gevent.sleep(max(0, command['at'] - controller.clock()))
        controller.phase, controller.phase_end = command['phase'], command['endsAt']
        controller.phase_event.set()
        if controller.phase == 'observed':
            controller.observed_at = controller.clock()
        capture.flush()
        pipe.send({'event': 'phase', 'phase': controller.phase, 'at': controller.clock()})

    def sample_and_flush():
        expected, flushed = controller.clock() + .1, controller.clock()
        try:
            while not controller.finished:
                gevent.sleep(max(0, expected - controller.clock()))
                now = controller.clock()
                capture.writers['scheduler'].write(scheduler_sample(controller.timeline, expected, now))
                if now - flushed >= 1:
                    capture.flush()
                    flushed = now
                expected = now + .1
        except Exception as error:
            controller.fail(error)

    task_sampler = gevent.spawn(sample_and_flush)
    complete = False
    try:
        pipe.send({'event': 'initialized'})
        while not controller.finished:
            if pipe.poll():
                command = pipe.recv()
                if command['command'] == 'spawn':
                    controller.pending_jobs.append(gevent.spawn(spawn_users, command['assignments']))
                elif command['command'] == 'phase':
                    controller.timeline.record(command['phase'], command['at'], command['endsAt'])
                    controller.pending_jobs.append(gevent.spawn(apply_phase, command))
                elif command['command'] in ('stop', 'abort'):
                    complete = command['command'] == 'stop'
                    controller.finished = True
                    controller.phase_event.set()
                else:
                    raise ValueError('Unknown coordinator command')
            gevent.sleep(.01)
    except BaseException as error:
        controller.errors.append(type(error).__name__)
    finally:
        controller.finished = True
        task_sampler.kill(block=True)
        for job in controller.pending_jobs:
            job.kill(block=True)
        try:
            runner.quit()
        except BaseException as error:
            controller.errors.append(type(error).__name__)
        try:
            capture.close()
        except BaseException as error:
            controller.errors.append(type(error).__name__)
        status = {'workerId': config['workerId'], 'complete': complete and not controller.errors,
                  'readyUsers': controller.ready, 'assignedIndices': config['assignedIndices'],
                  'capture': capture.stats, 'errors': controller.errors,
                  'observationCompletedAt': controller.observed_at}
        temporary = output / '.status.json.tmp'
        temporary.write_text(json.dumps(status, indent=2) + '\n')
        os.replace(temporary, output / 'status.json')
        pipe.close()
    if not status['complete']:
        raise SystemExit(1)
