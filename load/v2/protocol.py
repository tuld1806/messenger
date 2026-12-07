"""Stable public markers and bounded, synchronous JSONL evidence capture."""
import json
import re
from pathlib import Path

_MARKER = re.compile(r'\[L2:[0-9a-f]{32}:[0-9]{2}:[wm]:[0-9]{6}:[0-9]{10}:[hs]\]')


def _integer(value, maximum, name):
    if type(value) is not int or not 0 <= value <= maximum:
        raise ValueError(f'{name} must be an integer in [0,{maximum}]')
    return value


def make_marker(run_nonce, worker_id, phase, user_index, sequence, transport):
    if not isinstance(run_nonce, str) or not re.fullmatch('[0-9a-f]{32}', run_nonce):
        raise ValueError('run nonce must be 32 lowercase hex characters')
    if phase not in ('warmup', 'measurement') or transport not in ('http', 'socket'):
        raise ValueError('invalid phase or transport')
    _integer(worker_id, 99, 'worker_id')
    _integer(user_index, 999999, 'user_index')
    _integer(sequence, 9999999999, 'sequence')
    return f'[L2:{run_nonce}:{worker_id:02d}:{phase[0]}:{user_index:06d}:{sequence:010d}:{transport[0]}]'


def payload_for(marker):
    if not isinstance(marker, str) or not _MARKER.fullmatch(marker):
        raise ValueError('invalid marker')
    # 17 three-byte codepoints and one two-byte codepoint add exactly 35 bytes.
    tail = 'ệ' * 17 + 'é'
    return marker + 'x' * (128 - len(marker) - len(tail)) + tail


def parse_marker(content):
    if not isinstance(content, str):
        return None
    found = _MARKER.match(content)
    return found.group(0) if found else None


def partition_indices(users, workers=2):
    _integer(users, 1000000, 'users')
    _integer(workers, 100, 'workers')
    if not workers:
        raise ValueError('workers must be positive')
    return [list(range(i, users, workers)) for i in range(workers)]


class EvidenceWriter:
    """No hidden queues or drops; saturation flushes synchronously or raises.

    A row larger than the configured bound fails rather than allocating an
    unbounded pending buffer. File descriptors use unbuffered writes, so flush
    failures cannot be deferred until process teardown.
    """
    def __init__(self, path, max_buffer_bytes=1048576):
        _integer(max_buffer_bytes, 2**31 - 1, 'max_buffer_bytes')
        if not max_buffer_bytes:
            raise ValueError('max_buffer_bytes must be positive')
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.max_buffer_bytes = max_buffer_bytes
        self._buffer = bytearray()
        self._closed = False
        self._errors = []
        self._rows = self._bytes = self._high_water = 0
        self._file = self.path.open('wb', buffering=0)

    @property
    def stats(self):
        return {'complete': not self._errors and not self._buffer, 'errors': list(self._errors),
                'rows': self._rows, 'bytesWritten': self._bytes, 'bufferedBytes': len(self._buffer),
                'highWaterBytes': self._high_water, 'maxBufferBytes': self.max_buffer_bytes,
                'closed': self._closed, 'dropped': 0}

    def write(self, row):
        try:
            if self._closed:
                raise ValueError('evidence writer is closed')
            if not isinstance(row, dict):
                raise ValueError('evidence row must be an object')
            data = (json.dumps(row, ensure_ascii=False, separators=(',', ':'), allow_nan=False) + '\n').encode('utf8')
            if len(data) > self.max_buffer_bytes:
                raise ValueError('evidence row exceeds buffer bound')
            if len(self._buffer) + len(data) > self.max_buffer_bytes:
                self.flush()
            self._buffer.extend(data)
            self._high_water = max(self._high_water, len(self._buffer))
            self._rows += 1
        except Exception as exc:
            self._errors.append(type(exc).__name__)
            raise

    def flush(self):
        try:
            if self._closed:
                raise ValueError('evidence writer is closed')
            while self._buffer:
                written = self._file.write(self._buffer)
                if not written:
                    raise OSError('zero-byte evidence write')
                self._bytes += written
                del self._buffer[:written]
        except Exception as exc:
            self._errors.append(type(exc).__name__)
            raise

    def close(self):
        if self._closed:
            return
        try:
            self.flush()
        finally:
            self._file.close()
            self._closed = True
