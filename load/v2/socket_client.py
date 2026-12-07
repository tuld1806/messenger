"""Socket transport with harness-owned late acknowledgement callbacks."""


def valid_message(data, attempt):
    return (isinstance(data, dict) and isinstance(data.get('id'), str)
            and data.get('roomId') == attempt['roomId'] and data.get('senderId') == attempt['senderId']
            and data.get('content') == attempt['content'] and isinstance(data.get('sender'), dict)
            and isinstance(data.get('attachments'), list) and isinstance(data.get('sentAt'), (int, float)))


class SocketClient:
    def __init__(self, controller, user, transport=None, event_factory=None):
        if transport is None:
            import socketio
            transport = socketio.Client(reconnection=False, request_timeout=5, logger=False, engineio_logger=False)
        if event_factory is None:
            from gevent.event import Event
            event_factory = Event
        self.controller, self.user, self.client = controller, user, transport
        self.event_factory, self.ready, self.closed = event_factory, event_factory(), False
        self.client.on('realtime:event', self._event)
        self.client.on('disconnect', self._disconnect)
        self.client.on('session:ended', self._session_ended)

    def _event(self, event):
        if not isinstance(event, dict):
            self.controller.capture.delivery(self.user['id'], None)
            return
        if event.get('type') == 'CONNECTED' and isinstance(event.get('payload'), dict):
            if event['payload'].get('userId') == self.user['id']:
                self.ready.set()
        elif event.get('type') == 'MESSAGE_CREATED':
            self.controller.capture.delivery(self.user['id'], event.get('payload'))

    def _disconnect(self, reason='', *args):
        self.controller.capture.connection(self.user['id'], self.controller.phase, 'disconnect', reason, self.closed)
        self._lost_readiness()

    def _session_ended(self, payload):
        reason = payload.get('reason', 'unknown') if isinstance(payload, dict) else 'invalid_payload'
        self.controller.capture.connection(self.user['id'], self.controller.phase, 'session:ended', reason, self.closed)
        self._lost_readiness()

    def _lost_readiness(self):
        self.ready.clear()
        if not self.closed:
            self.controller.socket_lost(self.user['id'])

    def connect(self, host):
        self.client.connect(host, auth={'sessionId': self.user['sessionId']}, transports=['websocket'], wait_timeout=5)
        if not self.ready.wait(timeout=5) or not self.client.connected or '/' not in self.client.namespaces:
            raise TimeoutError('CONNECTED event deadline exceeded')
        if self.client.transport() != 'websocket':
            raise RuntimeError('Unexpected socket transport')
        self.controller.capture.connection(self.user['id'], self.controller.phase, 'connect')

    def send(self, attempt):
        capture = self.controller.capture
        if not self.client.connected or '/' not in self.client.namespaces:
            return capture.finish(attempt, 'local_failure_before_dispatch', error='not_connected_before_emit')
        event = self.event_factory()
        def ack(value=None, *extra):
            at = self.controller.clock()
            if isinstance(value, dict) and value.get('ok') is True and valid_message(value.get('data'), attempt):
                capture.response(attempt, 'success', value['data']['id'], at=at)
            elif isinstance(value, dict) and value.get('ok') is False and isinstance(value.get('error'), dict):
                code = value['error'].get('code')
                status = value['error'].get('status')
                outcome = 'rejected' if isinstance(status, int) and 400 <= status < 500 else 'indeterminate'
                capture.response(attempt, outcome, error=code if isinstance(code, str) else 'invalid_error_code', at=at)
            else:
                capture.response(attempt, 'indeterminate', error='invalid_ack', at=at)
            event.set()
        try:
            self.client.emit('message:send', {'roomId': attempt['roomId'], 'content': attempt['content']}, callback=ack)
        except Exception as error:
            # Connected-state races and emit failures may occur after dispatch begins.
            return capture.finish(attempt, 'indeterminate', error=type(error).__name__)
        event.wait(timeout=max(0, attempt['ackDeadline'] - self.controller.clock()))
        return capture.finish(attempt)

    def close(self):
        self.closed = True
        self.client.disconnect()
