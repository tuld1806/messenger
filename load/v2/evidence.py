"""Offline all-worker joins. No network, Locust, or application imports.

ACK and persistence evidence are independent: late responses never change the
primary response result, and DB visibility is never labelled commit latency.
"""
import csv
import hashlib
import html
import json
import math
from collections import Counter, defaultdict
from pathlib import Path
from .protocol import make_marker, parse_marker, payload_for

STREAMS = ('attempts', 'responses', 'deliveries', 'connections', 'requests', 'scheduler')
UNMEASURED = ['application event-loop lag', 'application pool wait', 'application lock latency',
              'application transaction retries', 'database commit latency', 'proven application drain']


def percentiles(values):
    values = sorted(values)
    return {**{name: values[max(0, math.ceil(len(values)*p)-1)] if values else None
               for name, p in (('p50', .5), ('p95', .95), ('p99', .99))},
            'max': values[-1] if values else None}


def _reject_constant(value):
    raise ValueError('non-finite JSON number')


def _json(path, errors):
    try:
        value = json.loads(path.read_text(), parse_constant=_reject_constant)
        if not isinstance(value, dict):
            raise ValueError('expected object')
        return value
    except (OSError, ValueError) as exc:
        errors.append(f'{path.name}: {type(exc).__name__}')
        return {}


def _rows(path, errors):
    rows = []
    try:
        with path.open(encoding='utf8') as handle:
            for number, line in enumerate(handle, 1):
                try:
                    if not line.endswith('\n'):
                        raise ValueError('unterminated row')
                    row = json.loads(line, parse_constant=_reject_constant)
                    if not isinstance(row, dict):
                        raise ValueError('expected object')
                    rows.append(row)
                except (ValueError, TypeError):
                    errors.append(f'{path.parent.name}/{path.name}:{number}: malformed evidence')
    except (OSError, UnicodeError) as exc:
        errors.append(f'{path.parent.name}/{path.name}: {type(exc).__name__}')
    return rows


def _write(path, value):
    temp = path.with_name(path.name + '.tmp')
    temp.write_text(json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + '\n')
    temp.replace(path)


def _stream(path, rows):
    with path.open('w', encoding='utf8') as handle:
        for row in rows:
            handle.write(json.dumps(row, ensure_ascii=False, allow_nan=False) + '\n')


def _number(value):
    return type(value) in (float, int) and math.isfinite(value)


def _capture_errors(value):
    """Worker capture must explicitly account for every stream and buffer."""
    if not isinstance(value, dict) or set(value) != set(STREAMS):
        return True
    for stats in value.values():
        if not isinstance(stats, dict) or stats.get('complete') is not True or stats.get('errors') != []:
            return True
        for field in ('rows', 'bytesWritten', 'bufferedBytes', 'highWaterBytes', 'maxBufferBytes', 'dropped'):
            if type(stats.get(field)) is not int or stats[field] < 0:
                return True
        if (stats['bufferedBytes'] or stats['dropped'] or stats['maxBufferBytes'] <= 0
            or stats['highWaterBytes'] > stats['maxBufferBytes']):
            return True
    return False


def _stats(rows, seconds):
    samples = [r['responseTimeMs'] for r in rows]
    counts = Counter(str(r.get('httpStatus')) for r in rows if r.get('httpStatus') is not None)
    histogram = Counter(samples)
    return dict(requests=len(rows), failures=sum(r['outcome'] != 'success' for r in rows),
                rps=len(rows)/seconds if seconds else None, latencyMs=percentiles(samples),
                histogram={str(k): v for k, v in sorted(histogram.items())}, httpStatus=dict(counts),
                averageResponseTimeMs=sum(samples)/len(samples) if samples else None,
                averageContentLength=sum(r.get('responseLength', 0) for r in rows)/len(rows) if rows else None)


def _exports(output, rows, seconds, start):
    groups = defaultdict(list)
    for row in rows:
        groups[(row['requestType'], row['name'])].append(row)
    header = ['Type', 'Name', 'Request Count', 'Failure Count', 'Median Response Time', 'Average Response Time',
              'Min Response Time', 'Max Response Time', 'Average Content Size', 'Requests/s', 'Failures/s',
              '50%', '95%', '99%']
    table = []
    for (kind, name), selected in [*sorted(groups.items()), (('', 'Aggregated'), rows)]:
        stat = _stats(selected, seconds)
        lat = stat['latencyMs']
        table.append([kind, name, len(selected), stat['failures'], lat['p50'], stat['averageResponseTimeMs'],
                      min((r['responseTimeMs'] for r in selected), default=None), lat['max'],
                      stat['averageContentLength'], stat['rps'], stat['failures']/seconds if seconds else None,
                      lat['p50'], lat['p95'], lat['p99']])
    with (output/'locust-stats.csv').open('w', newline='') as handle:
        writer = csv.writer(handle); writer.writerow(header); writer.writerows(table)
    with (output/'locust-history.csv').open('w', newline='') as handle:
        writer = csv.writer(handle)
        writer.writerow(['Timestamp', 'Type', 'Name', 'Request Count', 'Failure Count', '50%', '95%', '99%'])
        buckets = defaultdict(list)
        for row in rows:
            buckets[math.floor(row['tStart'])].append(row)
        for at, selected in sorted(buckets.items()):
            stat = _stats(selected, 1)
            writer.writerow([at, '', 'Aggregated', stat['requests'], stat['failures'],
                             *[stat['latencyMs'][k] for k in ('p50', 'p95', 'p99')]])
    failures = Counter((r['requestType'], r['name'], str(r.get('errorCode') or r.get('httpStatus') or r['outcome']))
                       for r in rows if r['outcome'] != 'success')
    with (output/'locust-failures.csv').open('w', newline='') as handle:
        writer = csv.writer(handle); writer.writerow(['Method', 'Name', 'Error', 'Occurrences'])
        writer.writerows([*key, n] for key, n in sorted(failures.items()))
    body = '<!doctype html><html><head><meta charset="utf-8"><title>V2 captured request statistics</title></head><body>'
    body += '<h1>Captured measurement requests</h1><p>HTTP and socket primary request samples; late ACKs do not add requests.</p><table><thead><tr>'
    body += ''.join('<th>'+html.escape(h)+'</th>' for h in header) + '</tr></thead><tbody>'
    body += ''.join('<tr>'+''.join('<td>'+html.escape(str(v) if v is not None else '')+'</td>' for v in row)+'</tr>' for row in table)
    body += '</tbody></table></body></html>\n'
    (output/'locust-report.html').write_text(body)
    return {f'{kind} {name}': _stats(selected, seconds) for (kind, name), selected in sorted(groups.items())}


def reconcile(output: Path, snapshot: dict) -> dict:
    output = Path(output)
    errors, violations, contradictions = [], [], []
    manifest = _json(output/'capture-manifest.json', errors)
    nonce, room_map = manifest.get('runNonce'), manifest.get('roomMap', {})
    if manifest.get('measurementVersion') != 2 or not isinstance(room_map, dict):
        errors.append('invalid capture manifest')
        room_map = {}
    measurement_start, measurement_end = manifest.get('measurementStart'), manifest.get('measurementEnd')
    declared_seconds = manifest.get('measureSeconds')
    if (not all(_number(v) for v in (measurement_start, measurement_end, declared_seconds))
        or measurement_end <= measurement_start or declared_seconds <= 0
        or abs(measurement_end-measurement_start-declared_seconds) > .001):
        errors.append('invalid manifest measurement interval or duration')
        measurement_start = measurement_end = 0
    def in_measurement(at):
        return _number(at) and measurement_start <= at < measurement_end
    worker_ids = manifest.get('workerIds', [0, 1])
    if worker_ids != [0, 1] or manifest.get('workers') != 2:
        errors.append('expected exactly workers 0 and 1')
        worker_ids = [0, 1]
    streams, statuses = {name: [] for name in STREAMS}, []
    source_worker = {}
    for worker in worker_ids:
        directory = output/f'workers/worker-{worker}'
        for name in STREAMS:
            loaded = _rows(directory/(name+'.jsonl'), errors)
            source_worker.update((id(row), worker) for row in loaded)
            streams[name].extend(loaded)
        status = _json(directory/'status.json', errors)
        for field, item_type in (('readyUsers', str), ('assignedIndices', int)):
            items = status.get(field)
            if not isinstance(items, list) or any(type(item) is not item_type for item in items):
                errors.append(f'worker-{worker}: malformed {field}')
                status[field] = []
        statuses.append(status)
        if status.get('workerId') != worker or status.get('complete') is not True or status.get('errors') or _capture_errors(status.get('capture')):
            errors.append(f'worker-{worker}: incomplete capture status')
    ready = [user for status in statuses for user in status.get('readyUsers', [])]
    if len(set(ready)) != manifest.get('users') or set(ready) != set(room_map) or len(ready) != len(set(ready)):
        errors.append('frozen room map/readiness mismatch')
    users = manifest.get('users')
    if type(users) is not int or not 0 <= users <= 1000000:
        errors.append('invalid manifest user count')
        users = 0
    expected_indices = manifest.get('selectedIndices', list(range(users)))
    if (not isinstance(expected_indices, list) or len(expected_indices) != users
        or any(type(index) is not int or not 0 <= index <= 999999 for index in expected_indices)
        or len(set(expected_indices)) != len(expected_indices)):
        errors.append('invalid manifest selected indices')
        expected_indices = []
    actual_indices = [i for status in statuses for i in status.get('assignedIndices', [])]
    if (sorted(actual_indices) != sorted(expected_indices)
        or any(sorted(statuses[worker]['assignedIndices']) != sorted(expected_indices[worker::len(worker_ids)])
               for worker in worker_ids)):
        errors.append('worker global partition mismatch')

    attempts = {}
    for row in streams['attempts']:
        try:
            marker = row['marker']
            expected_marker = make_marker(nonce, row['workerId'], row['phase'], row['userIndex'], row['sequence'], row['transport'])
            if (source_worker[id(row)] != row['workerId']
                or row['userIndex'] not in statuses[row['workerId']].get('assignedIndices', [])
                or (row['phase'] == 'measurement' and not in_measurement(row['tSend']))
                or marker != expected_marker or row['content'] != payload_for(marker)
                or row['contentHash'] != hashlib.sha256(row['content'].encode('utf8')).hexdigest()
                or room_map.get(row['senderId']) != row['roomId']
                or not all(_number(row[k]) for k in ('tSend', 'ackDeadline', 'observationEnd'))
                or abs(row['ackDeadline']-row['tSend']-5) > .000001
                or abs(row['observationEnd']-row['tSend']-30) > .000001):
                raise ValueError('invalid attempt')
            if marker in attempts:
                errors.append('duplicate attempt marker: '+marker)
                if attempts[marker] != row:
                    contradictions.append('conflicting attempt: '+marker)
                continue
            attempts[marker] = row
        except (KeyError, ValueError, TypeError, IndexError, UnicodeError):
            errors.append('malformed attempt evidence')
    for status in statuses:
        latest = max((a['observationEnd'] for a in attempts.values() if a['workerId'] == status.get('workerId')), default=0)
        if not _number(status.get('observationCompletedAt')) or status.get('observationCompletedAt', 0) < latest:
            errors.append(f"worker-{status.get('workerId')}: observation horizon incomplete")

    response_map, delivery_map, db_map = defaultdict(list), defaultdict(list), defaultdict(dict)
    for row in streams['responses']:
        marker = row.get('marker')
        if not isinstance(marker, str) or marker not in attempts or row.get('kind') not in ('response', 'deadline', 'local_failure', 'transport_error') or row.get('outcome') not in ('success', 'rejected', 'timeout', 'indeterminate', 'local_failure_before_dispatch') or not _number(row.get('tResponse')):
            errors.append('malformed/orphan response evidence'); continue
        permitted = {'response': ('success', 'rejected', 'indeterminate'), 'deadline': ('timeout',),
                     'local_failure': ('local_failure_before_dispatch',), 'transport_error': ('indeterminate',)}
        if (row['outcome'] not in permitted[row['kind']]
            or (row['kind'] == 'deadline' and row['tResponse'] < attempts[marker]['ackDeadline'])):
            errors.append('impossible response kind/outcome/deadline evidence')
            continue
        if row['outcome'] == 'success' and (not isinstance(row.get('messageId'), str) or not row['messageId']):
            errors.append('successful response missing message ID'); continue
        if row['tResponse'] < attempts[marker]['tSend']:
            errors.append('response precedes attempt'); continue
        response_map[marker].append(row)
    unknown_deliveries = malformed_deliveries = unauthorized = sender_echoes = outside = 0
    audit_samples = []
    for row in streams['deliveries']:
        marker = row.get('marker')
        if (not _number(row.get('tReceive'))
            or not isinstance(row.get('receiverId'), str)
            or not all(k in row for k in ('senderId', 'roomId', 'messageId', 'contentHash'))
            or type(row.get('validDto')) is not bool or not (marker is None or isinstance(marker, str))
            or (row.get('validDto') is True and not all(isinstance(row.get(k), str)
                for k in ('senderId', 'roomId', 'messageId', 'contentHash')))):
            errors.append('malformed delivery evidence'); continue
        if marker not in attempts:
            unknown_deliveries += 1
            audit_samples.append({**row, 'category': 'unmatched'})
            if row.get('validDto') is False:
                malformed_deliveries += 1
            if row.get('receiverId') in room_map and room_map[row['receiverId']] != row.get('roomId'):
                unauthorized += 1
            continue
        a = attempts[marker]
        if row.get('validDto') is not True or any(row.get(k) != a[k] for k in ('senderId', 'roomId', 'contentHash')):
            violations.append('invalid delivery: '+marker); malformed_deliveries += 1
            audit_samples.append({**row, 'category': 'invalid'})
            continue
        if room_map.get(row['receiverId']) != a['roomId']:
            unauthorized += 1; violations.append('unauthorized receiver: '+marker); continue
        if row['tReceive'] < a['tSend']:
            contradictions.append('delivery precedes send: '+marker); continue
        if row['receiverId'] == a['senderId']:
            sender_echoes += 1
            audit_samples.append({**row, 'category': 'sender_echo'})
        if row['tReceive'] > a['observationEnd']:
            outside += 1
            audit_samples.append({**row, 'category': 'after_horizon'})
        delivery_map[marker].append(row)

    if not isinstance(snapshot, dict):
        errors.append('invalid database snapshot'); snapshot = {}
    if snapshot.get('runNonce') != nonce or snapshot.get('errors') or snapshot.get('fixtureValid') is not True or not _number(snapshot.get('snapshotAt')) or not isinstance(snapshot.get('messages'), list):
        errors.append('database snapshot incomplete or fixture invalid')
    last_horizon = max((a['observationEnd'] for a in attempts.values()), default=0)
    if _number(snapshot.get('snapshotAt')) and snapshot['snapshotAt'] < last_horizon:
        errors.append('final database snapshot precedes observation completion')
    if snapshot.get('fixtureValid') is not True:
        violations.append('fixture verification failed')
    seen_db_ids = {}
    db_rows = snapshot.get('messages') if isinstance(snapshot.get('messages'), list) else []
    for row in db_rows:
        if not isinstance(row, dict) or not all(isinstance(row.get(k), str) for k in ('id', 'senderId', 'roomId', 'content')):
            errors.append('malformed database row'); continue
        marker = parse_marker(row['content'])
        if marker not in attempts:
            violations.append('unmatched added database row: '+str(row['id'])); continue
        a = attempts[marker]
        if any(row[k] != a[k] for k in ('senderId', 'roomId', 'content')):
            contradictions.append('database exact payload/sender/room mismatch: '+marker); continue
        if row['id'] in seen_db_ids and seen_db_ids[row['id']] != marker:
            contradictions.append('database ID reused across markers: '+str(row['id']))
        seen_db_ids[row['id']] = marker
        db_map[marker][row['id']] = row

    seconds = manifest.get('measureSeconds', 0)
    if not _number(seconds) or seconds <= 0:
        errors.append('invalid measurement duration'); seconds = 0
    send_counts = {t: Counter() for t in ('http', 'socket')}
    delivery_counts = {t: Counter() for t in ('http', 'socket')}
    send_latencies = defaultdict(list)
    delivery_latencies = {t: defaultdict(list) for t in send_counts}
    attempt_rows, samples = [], []
    business_duplicates = 0
    for marker, a in attempts.items():
        responses = sorted(response_map[marker], key=lambda r: r['tResponse'])
        primary_candidates = [r for r in responses if r['tResponse'] <= a['ackDeadline'] or r['kind'] != 'response']
        primary = primary_candidates[0] if primary_candidates else None
        if primary is None:
            errors.append('missing primary response outcome: '+marker)
        if len(primary_candidates) > 1:
            errors.append('multiple primary responses: '+marker)
        outcome = primary['outcome'] if primary else 'timeout'
        if outcome == 'rejected' and (primary['kind'] == 'transport_error'
            or (_number(primary.get('httpStatus')) and primary['httpStatus'] >= 500)):
            outcome = 'indeterminate'
        if outcome == 'success' and primary['tResponse'] > a['ackDeadline']:
            contradictions.append('successful primary after deadline: '+marker); outcome = 'timeout'
        successful = [r for r in responses if r['kind'] == 'response' and r['outcome'] == 'success']
        response_ids = {r['messageId'] for r in successful}
        db_ids = set(db_map[marker])
        event_ids = {r['messageId'] for r in delivery_map[marker]}
        if len(db_ids) > 1:
            business_duplicates += len(db_ids)-1
        if len(response_ids | db_ids | event_ids) > 1:
            contradictions.append('conflicting message IDs: '+marker)
        if outcome in ('rejected', 'local_failure_before_dispatch') and (db_ids or successful or event_ids):
            contradictions.append('definitive rejection conflicts with persistence: '+marker)
        if successful and not db_ids:
            violations.append('successful ACK absent from final DB: '+marker)
        persistence = 'persisted' if db_ids else ('not_persisted' if outcome in ('rejected', 'local_failure_before_dispatch') else 'unresolved')
        expected = {u for u, room in room_map.items() if room == a['roomId'] and u != a['senderId']} if db_ids else set()
        observed = defaultdict(list)
        for event in delivery_map[marker]:
            if event['receiverId'] in expected and event['tReceive'] <= a['observationEnd']:
                observed[event['receiverId']].append(event)
        measured = a['phase'] == 'measurement'
        transport = a['transport']
        sc, dc = send_counts[transport], delivery_counts[transport]
        late_responses = sum(r['kind'] == 'response' and r['tResponse'] > a['ackDeadline'] for r in responses)
        if measured:
            sc['attempts'] += 1; sc[outcome] += 1; sc['lateResponses'] += late_responses
            sc[persistence] += 1; dc['expected'] += len(expected)
            if outcome == 'success':
                send_latencies[transport].append((primary['tResponse']-a['tSend'])*1000)
        for receiver in sorted(expected):
            events = sorted(observed[receiver], key=lambda e: e['tReceive'])
            event = events[0] if events else None
            category = ('timely' if event['tReceive'] <= a['ackDeadline'] else 'late') if event else 'unobserved'
            latency = (event['tReceive']-a['tSend'])*1000 if event else None
            if measured:
                dc[category] += 1; dc['duplicate'] += max(0, len(events)-1)
                if latency is not None:
                    delivery_latencies[transport][category].append(latency)
            samples.append(dict(marker=marker, messageId=next(iter(db_ids)) if len(db_ids)==1 else None,
                                receiverId=receiver, transport=transport, phase=a['phase'], tSend=a['tSend'],
                                tReceive=event['tReceive'] if event else None, latencyMs=latency, category=category,
                                timely=category=='timely', duplicate=max(0, len(events)-1)))
        attempt_rows.append({**a, 'outcome': outcome, 'timedOut': outcome=='timeout', 'persistence': persistence,
                             'messageIds': sorted(db_ids | response_ids), 'lateResponses': late_responses,
                             'expectedPeers': len(expected), 'primaryResponse': primary})
    _stream(output/'send-attempts.jsonl', attempt_rows)
    _stream(output/'delivery-samples.jsonl', [*audit_samples, *samples])

    requests, all_requests = [], []
    joined_attempts = {(a['workerId'], a['phase'], a['transport'], a['tSend']): a for a in attempt_rows}
    for row in streams['requests']:
        if (row.get('phase') not in ('setup', 'warmup', 'measurement', 'observation', 'drain')
            or row.get('requestType') not in ('GET', 'POST', 'SOCKET') or not isinstance(row.get('name'), str)
            or row.get('outcome') not in ('success', 'error', 'timeout', 'indeterminate')
            or not _number(row.get('responseTimeMs')) or row['responseTimeMs'] < 0
            or not _number(row.get('tStart')) or not _number(row.get('responseLength')) or row['responseLength'] < 0):
            errors.append('malformed request evidence'); continue
        if row['phase'] == 'measurement' and not in_measurement(row['tStart']):
            errors.append('measurement request issued outside manifest interval')
            continue
        if row['requestType'] in ('POST', 'SOCKET') and row['name'] != 'connect' and row['phase'] in ('warmup', 'measurement'):
            worker = source_worker[id(row)]
            key = (worker, row['phase'], 'http' if row['requestType']=='POST' else 'socket', row['tStart'])
            attempt = joined_attempts.get(key)
            if attempt:
                expected_outcome = {'rejected': 'error', 'local_failure_before_dispatch': 'error'}.get(attempt['outcome'], attempt['outcome'])
                primary = attempt['primaryResponse']
                primary_at = primary['tResponse'] if primary else attempt['ackDeadline']
                if attempt['outcome'] == 'timeout':
                    primary_at = attempt['ackDeadline']
                expected_ms = max(0., (primary_at-attempt['tSend'])*1000)
                # 1ms tolerates numeric serialization; primary evidence owns the result.
                if row['outcome'] != expected_outcome or abs(row['responseTimeMs']-expected_ms) > 1:
                    errors.append('request outcome/latency conflicts with primary response')
                row = {**row, 'outcome': expected_outcome,
                       'responseTimeMs': expected_ms if abs(row['responseTimeMs']-expected_ms) > 1 else row['responseTimeMs']}
                source_worker[id(row)] = worker
        all_requests.append(row)
        if row['phase'] == 'measurement':
            requests.append(row)
    expected_requests = Counter((a['workerId'], a['phase'], a['transport'], a['tSend']) for a in attempts.values())
    actual_requests = Counter((source_worker[id(r)], r['phase'], 'http' if r['requestType']=='POST' else 'socket', r['tStart'])
        for r in all_requests if r['phase'] in ('warmup', 'measurement')
        and r['requestType'] in ('POST', 'SOCKET') and r['name'] != 'connect')
    if actual_requests != expected_requests:
        errors.append('primary send request rows do not match attempt counts')
    by_endpoint = _exports(output, requests, seconds, manifest.get('measurementStart', 0))
    http = _stats([r for r in requests if r['requestType'] in ('GET', 'POST')], seconds)
    http['byEndpoint'] = {k: v for k, v in by_endpoint.items() if not k.startswith('SOCKET ')}
    sends, deliveries = {}, {}
    for transport in send_counts:
        sc, dc = send_counts[transport], delivery_counts[transport]
        sends[transport] = {k: sc[k] for k in ('attempts', 'success', 'timeout', 'indeterminate', 'rejected', 'local_failure_before_dispatch', 'lateResponses', 'persisted', 'unresolved')}
        sends[transport].update(error=sc['rejected']+sc['local_failure_before_dispatch'],
            successfulSendsPerSecond=sc['success']/seconds if seconds else None, latencyMs=percentiles(send_latencies[transport]))
        deliveries[transport] = {k: dc[k] for k in ('expected', 'timely', 'late', 'unobserved', 'duplicate')}
        deliveries[transport].update(missing=dc['late']+dc['unobserved'], unique=dc['timely']+dc['late'],
            rate=dc['timely']/dc['expected'] if dc['expected'] else None,
            latencyMs=percentiles(delivery_latencies[transport]['timely']), lateLatencyMs=percentiles(delivery_latencies[transport]['late']))
    connections = Counter()
    reasons = Counter()
    for row in streams['connections']:
        if row.get('event') not in ('connect', 'disconnect', 'session:ended') or not _number(row.get('at')) or not all(k in row for k in ('userId','phase','reason','intentional')):
            errors.append('malformed connection evidence'); continue
        connections[row['event']] += 1
        if row['event'] != 'connect':
            reasons[str(row.get('reason'))] += 1
            if not row['intentional'] and row.get('phase') != 'setup':
                violations.append('unexpected '+row['event'])
    socket_summary = dict(measurementVersion=2, version=2, http=http, byTransport=sends,
                          connections=dict(attempts=connections['connect'], success=connections['connect'], failure=0,
                                           disconnects=connections['disconnect'], sessionEnded=connections['session:ended'], reasons=dict(reasons)),
                          missingMetrics=UNMEASURED)
    delivery_summary = dict(measurementVersion=2, version=2, byTransport=deliveries, unauthorized=unauthorized,
                            unmatched=unknown_deliveries, malformed=malformed_deliveries, senderEchoes=sender_echoes,
                            afterHorizon=outside, businessDuplicates=business_duplicates, registryOverflow=0)

    monitor = _json(output/'monitor-summary.json', errors)
    process_rows = _rows(output/'external-processes.jsonl', errors)
    pg_rows = _rows(output/'postgres-observations.jsonl', errors)
    if not process_rows or not pg_rows or monitor.get('evidenceComplete', monitor.get('complete')) is not True:
        errors.append('mandatory external monitoring incomplete')
    required_components = {'app', 'postgres', 'coordinator', 'worker-0', 'worker-1'}
    measured_cpu = set()
    measured_process_samples = 0
    for row in process_rows:
        if not _number(row.get('at')) or not isinstance(row.get('phase'), str) or not isinstance(row.get('components'), list):
            errors.append('malformed external process row')
            continue
        if row.get('errors'):
            errors.append('external process sample error')
        components = row['components']
        if row['phase'] == 'measurement':
            measured_process_samples += 1
            names = {item.get('component') for item in components
                     if isinstance(item, dict) and isinstance(item.get('component'), str)}
            if not required_components.issubset(names):
                errors.append('mandatory measured process component missing')
            for component in components:
                if not isinstance(component, dict) or component.get('component') not in required_components:
                    continue
                if component.get('available') is not True or not _number(component.get('rssBytes')) or component.get('errors'):
                    errors.append('mandatory measured process unavailable')
                if _number(component.get('cpuPercent')):
                    measured_cpu.add(component['component'])
    if not measured_process_samples:
        errors.append('missing measured process evidence')
    for row in pg_rows:
        if (not _number(row.get('at')) or not isinstance(row.get('phase'), str)
            or row.get('available') is not True or not all(_number(row.get(k)) and row[k] >= 0
                for k in ('connections', 'active', 'idle', 'idleInTransaction', 'lockWaiters', 'deadlocks'))):
            errors.append('PostgreSQL observation unavailable or malformed')
    if not any(r.get('phase') == 'measurement' for r in pg_rows):
        errors.append('missing measured PostgreSQL evidence')
    scheduler = []
    worker_scheduler = Counter()
    for row in streams['scheduler']:
        if (not isinstance(row.get('phase'), str) or not _number(row.get('lagMs'))
            or row['lagMs'] < 0 or not _number(row.get('at'))):
            errors.append('malformed scheduler evidence')
            continue
        # New captures assign the tick to its scheduled phase. A blocked worker
        # may wake in drain, but its measurement lag remains a measured sample.
        scheduled_at = row.get('expectedAt', row['at'])
        if 'expectedAt' in row:
            if (not _number(scheduled_at) or row['at'] < scheduled_at
                or abs(row['lagMs'] - (row['at']-scheduled_at)*1000) > 1):
                errors.append('inconsistent scheduler scheduled time/lag evidence')
                continue
            measured = in_measurement(scheduled_at)
        else:
            # Older streams have only the original phase and callback timestamp.
            measured = row['phase'] == 'measurement' and in_measurement(scheduled_at)
        if row['phase'] == 'measurement' and not in_measurement(scheduled_at):
            errors.append('measurement scheduler outside manifest interval')
            continue
        if measured:
            scheduler.append(row['lagMs'])
            worker_scheduler[source_worker[id(row)]] += 1
    scheduler_stats = percentiles(scheduler)
    cpu_runs = {f'worker-{i}': {'lastAt': None, 'seconds': 0., 'maxSeconds': 0.} for i in worker_ids}
    for row in sorted(process_rows, key=lambda r: r.get('at') if _number(r.get('at')) else -1):
        if row.get('phase') != 'measurement' or not _number(row.get('at')):
            continue
        at = row['at']
        components = row.get('components')
        if not isinstance(components, list):
            errors.append('malformed external process components')
            continue
        for component in components:
            if not isinstance(component, dict) or component.get('component') not in cpu_runs:
                continue
            run = cpu_runs[component['component']]
            interval = component.get('intervalSeconds', row.get('intervalSeconds'))
            cpu = component.get('cpuPercent')
            if (component.get('available') is not True or not _number(cpu) or not _number(interval) or interval <= 0):
                run.update(lastAt=None, seconds=0.)
                continue
            begin = max(at-interval, measurement_start)
            end = min(at, measurement_end)
            if cpu < 90 or end <= begin:
                run.update(lastAt=at, seconds=0.)
                continue
            previous = run['lastAt']
            if previous is None or begin > previous + .001:
                run['seconds'] = 0.
            run['seconds'] += max(0., end-max(begin, previous if previous is not None else begin))
            run['lastAt'] = end
            run['maxSeconds'] = max(run['maxSeconds'], run['seconds'])
    qualification_reasons = []
    qualified = None
    if manifest.get('kind') in ('calibration', 'baseline'):
        if any(f'worker-{i}' not in measured_cpu for i in worker_ids):
            errors.append('worker measured CPU evidence unavailable')
            qualification_reasons.append('worker CPU evidence unavailable')
        if not scheduler or any(not worker_scheduler[i] for i in worker_ids):
            errors.append('missing measured scheduler evidence for a worker')
            qualification_reasons.append('scheduler evidence unavailable')
        if scheduler_stats['p99'] is not None and scheduler_stats['p99'] >= 50:
            qualification_reasons.append('scheduler lag p99 >= 50ms')
        if any(run['maxSeconds'] >= 10-.000001 for run in cpu_runs.values()):
            qualification_reasons.append('worker CPU >= 90% for 10 consecutive measured seconds')
        if monitor.get('generatorQualified') is False:
            qualification_reasons.append('external worker CPU qualification failed')
        qualified = not qualification_reasons and not errors
    if unauthorized:
        violations.append('unauthorized deliveries observed')
    if business_duplicates:
        violations.append('business duplicates observed')
    if malformed_deliveries:
        violations.append('malformed delivery DTOs observed')
    evidence_complete = not errors
    correctness = not violations and not contradictions
    verification = dict(measurementVersion=2, version=2, valid=evidence_complete and correctness,
                        correctnessPassed=correctness, fixtureValid=snapshot.get('fixtureValid') is True,
                        fixtureMessages=snapshot.get('fixtureMessages'), persistedAttempts=sum(bool(rows) for rows in db_map.values()),
                        addedMessages=sum(len(v) for v in db_map.values()), businessDuplicates=business_duplicates,
                        contradictions=contradictions, violations=violations, errors=errors,
                        snapshotAt=snapshot.get('snapshotAt'), snapshotDoesNotMeasureCommitLatency=True)
    unresolved = sum(row['persistence'] == 'unresolved' for row in attempt_rows if row['phase'] == 'measurement')
    verification.update(outcomesFullyResolved=unresolved==0, unresolvedAttempts=unresolved)
    quality = dict(measurementVersion=2, version=2, runId=manifest.get('runId'),
                   executionStatus=manifest.get('executionStatus', 'FAILED'), evidenceComplete=evidence_complete,
                   correctnessPassed=correctness, outcomesFullyResolved=unresolved==0, unresolvedAttempts=unresolved,
                   workerCpuSaturationSeconds={k: v['maxSeconds'] for k, v in cpu_runs.items()}, generatorQualified=qualified, qualificationEvaluated=qualified is not None,
                   qualificationReasons=qualification_reasons, evidenceErrors=errors, schedulerLagMs=scheduler_stats,
                   unmeasuredMetrics=UNMEASURED)
    for name, data in [('socket-summary.json', socket_summary), ('delivery-summary.json', delivery_summary),
                       ('verification.json', verification), ('measurement-quality.json', quality)]:
        _write(output/name, data)
    return {**quality, 'verification': verification, 'socketSummary': socket_summary, 'deliverySummary': delivery_summary}
