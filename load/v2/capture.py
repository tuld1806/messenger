"""Small append-only capture layer; statistical joins happen offline."""
import hashlib
import time
from .protocol import EvidenceWriter, make_marker, parse_marker, payload_for

STREAMS = ('attempts', 'responses', 'deliveries', 'connections', 'requests', 'scheduler')


class Capture:
    def __init__(self, output, nonce, worker_id, clock=time.monotonic):
        self.nonce, self.worker_id, self.clock = nonce, worker_id, clock
        self.writers = {name: EvidenceWriter(output / (name + '.jsonl')) for name in STREAMS}
        self.sequences, self.states = {}, {}

    def begin(self, transport, user, user_index, room_id, phase, phase_end=None):
        at = self.clock()
        if phase_end is not None and at >= phase_end:
            return None
        sequence = self.sequences.get(user_index, 0) + 1
        self.sequences[user_index] = sequence
        marker = make_marker(self.nonce, self.worker_id, phase, user_index, sequence, transport)
        content = payload_for(marker)
        attempt = {'marker': marker, 'workerId': self.worker_id, 'userIndex': user_index,
                   'sequence': sequence, 'phase': phase, 'transport': transport,
                   'senderId': user['id'], 'roomId': room_id, 'content': content,
                   'contentHash': hashlib.sha256(content.encode('utf8')).hexdigest(),
                   'tSend': at, 'ackDeadline': at + 5, 'observationEnd': at + 30}
        self.writers['attempts'].write(attempt)
        self.states[marker] = {'response': None, 'finished': None}
        # Callbacks own only their individual attempt; old lookup entries can retire.
        for old in [key for key, state in self.states.items()
                    if state.get('retireAt', float('inf')) < at]:
            del self.states[old]
        return attempt

    def response(self, attempt, outcome, message_id=None, http_status=None, error=None, at=None):
        at = self.clock() if at is None else at
        row = {'marker': attempt['marker'], 'tResponse': at, 'kind': 'response', 'outcome': outcome}
        if message_id is not None:
            row['messageId'] = message_id
        if http_status is not None:
            row['httpStatus'] = http_status
        if error:
            row['errorCode'] = error
        self.writers['responses'].write(row)
        state = self.states.get(attempt['marker'])
        if state is not None and state['response'] is None and at <= attempt['ackDeadline']:
            state['response'] = row
        return row

    def finish(self, attempt, outcome=None, error=None, http_status=None):
        state = self.states[attempt['marker']]
        if state['finished'] is not None:
            return state['finished']
        at = self.clock()
        response = state['response']
        if outcome is None and response:
            outcome = response['outcome']
            at = response['tResponse']
            http_status = response.get('httpStatus')
            error = response.get('errorCode')
        elif outcome is None:
            outcome = 'timeout'
        if outcome == 'timeout':
            self.writers['responses'].write({'marker': attempt['marker'], 'kind': 'deadline',
                'outcome': 'timeout', 'tResponse': attempt['ackDeadline'], 'observedAt': self.clock()})
            at = attempt['ackDeadline']
        elif outcome in ('local_failure_before_dispatch', 'indeterminate') and not response:
            self.writers['responses'].write({'marker': attempt['marker'],
                'kind': 'local_failure' if outcome == 'local_failure_before_dispatch' else 'transport_error',
                'outcome': outcome, 'tResponse': at, 'errorCode': error or outcome})
        row = {'phase': attempt['phase'], 'requestType': 'POST' if attempt['transport'] == 'http' else 'SOCKET',
               'name': '/api/chatrooms/:id/messages' if attempt['transport'] == 'http' else 'message:send ack',
               'responseTimeMs': max(0, (at - attempt['tSend']) * 1000), 'responseLength': 0,
               'outcome': 'error' if outcome in ('rejected', 'local_failure_before_dispatch') else outcome,
               'tStart': attempt['tSend'], 'marker': attempt['marker']}
        if http_status is not None:
            row['httpStatus'] = http_status
        if error:
            row['errorCode'] = error
        self.writers['requests'].write(row)
        state['finished'], state['retireAt'] = row, attempt['observationEnd']
        return row

    def delivery(self, receiver_id, payload):
        at = self.clock()  # callback-entry timestamp precedes validation and serialization
        valid = (isinstance(payload, dict) and isinstance(payload.get('id'), str)
                 and isinstance(payload.get('roomId'), str) and isinstance(payload.get('senderId'), str)
                 and isinstance(payload.get('content'), str) and isinstance(payload.get('sender'), dict)
                 and isinstance(payload.get('attachments'), list) and isinstance(payload.get('sentAt'), (int, float)))
        data = payload if isinstance(payload, dict) else {}
        content = data.get('content')
        self.writers['deliveries'].write({'marker': parse_marker(content), 'messageId': data.get('id'),
            'receiverId': receiver_id, 'senderId': data.get('senderId'), 'roomId': data.get('roomId'),
            'contentHash': hashlib.sha256(content.encode('utf8')).hexdigest() if isinstance(content, str) else None,
            'tReceive': at, 'validDto': valid})

    def connection(self, user_id, phase, event, reason='', intentional=False):
        self.writers['connections'].write({'userId': user_id, 'phase': phase, 'at': self.clock(),
            'event': event, 'reason': str(reason)[:200], 'intentional': bool(intentional)})

    def flush(self):
        for writer in self.writers.values():
            writer.flush()

    def close(self):
        for writer in self.writers.values():
            writer.close()

    @property
    def stats(self):
        return {name: writer.stats for name, writer in self.writers.items()}
