"""Offline v2 evidence tests; intentionally no Locust or network dependencies."""
import csv
import hashlib
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from v2.protocol import EvidenceWriter, make_marker, parse_marker, partition_indices, payload_for
from v2.evidence import reconcile

NONCE = 'a' * 32


def dump(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value))


def stream(path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(''.join(json.dumps(row) + '\n' for row in rows))


def process_sample(at=101, phase='measurement', cpu=0):
    return dict(phase=phase, at=at, intervalSeconds=1, errors=[], components=[
        dict(component=name, available=True, cpuPercent=cpu, intervalSeconds=1, rssBytes=1024, errors=[])
        for name in ('worker-0', 'worker-1', 'coordinator', 'app', 'postgres')])


class ProtocolTests(unittest.TestCase):
    def test_payload_fixed_width_roundtrip_and_overflow(self):
        for phase in ('warmup', 'measurement'):
            for transport in ('http', 'socket'):
                marker = make_marker(NONCE, 1, phase, 999999, 9999999999, transport)
                payload = payload_for(marker)
                self.assertEqual(len(payload), 128)
                self.assertEqual(len(payload.encode('utf8')), 163)
                self.assertEqual(payload.strip(), payload)
                self.assertEqual(parse_marker(payload), marker)
                self.assertEqual(len(marker), len(make_marker(NONCE, 0, phase, 0, 0, transport)))
        for args in [(NONCE, 0, 'setup', 0, 0, 'http'), (NONCE, -1, 'warmup', 0, 0, 'http'),
                     ('bad', 0, 'warmup', 0, 0, 'http'), (NONCE, 0, 'warmup', 10**6, 0, 'http')]:
            with self.assertRaises(ValueError):
                make_marker(*args)
        self.assertIsNone(parse_marker('junk [L2:broken]'))
        self.assertIsNone(parse_marker('[L2:broken]'))
        with self.assertRaises(ValueError):
            payload_for('bad')

    def test_global_partition_retains_indices(self):
        self.assertEqual(partition_indices(5), [[0, 2, 4], [1, 3]])
        self.assertEqual(partition_indices(1, 3), [[0], [], []])
        with self.assertRaises(ValueError):
            partition_indices(1, 0)

    def test_buffer_bound_and_real_write_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'rows.jsonl'
            writer = EvidenceWriter(path, max_buffer_bytes=40)
            for i in range(10):
                writer.write({'i': i})
            writer.close()
            self.assertEqual(len(path.read_text().splitlines()), 10)
            self.assertLessEqual(writer.stats['highWaterBytes'], 40)
            self.assertTrue(writer.stats['complete'])
            with self.assertRaises((ValueError, OSError)):
                writer.write({'i': 11})
            writer = EvidenceWriter(Path(tmp) / 'small', max_buffer_bytes=8)
            with self.assertRaises(ValueError):
                writer.write({'oversize': 'x' * 50})
            self.assertFalse(writer.stats['complete'])
            writer.close()
        if Path('/dev/full').exists():
            writer = EvidenceWriter(Path('/dev/full'), max_buffer_bytes=100)
            writer.write({'x': 1})
            with self.assertRaises(OSError):
                writer.flush()
            self.assertFalse(writer.stats['complete'])
            with self.assertRaises(OSError):
                writer.close()


class ReconcileTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.manifest = dict(measurementVersion=2, runId='test', runNonce=NONCE, scenario='hot-room-chat',
                             kind='smoke', users=3, workers=2, workerIds=[0, 1], roomMap={'s': 'r', 'p': 'r', 'q': 'r'},
                             timeoutSeconds=5, observationSeconds=30, measureSeconds=10,
                             measurementStart=100, measurementEnd=110, executionStatus='DONE', errors=[])
        dump(self.root / 'capture-manifest.json', self.manifest)
        self.rows = {i: {name: [] for name in ('attempts', 'responses', 'deliveries', 'connections', 'requests', 'scheduler')} for i in (0, 1)}
        self.status = {i: dict(workerId=i, complete=True, readyUsers=['s', 'q'] if i == 0 else ['p'],
                               assignedIndices=[0, 2] if i == 0 else [1], capture={name: dict(complete=True, errors=[], rows=0, bytesWritten=0, bufferedBytes=0,
                                   highWaterBytes=0, maxBufferBytes=1048576, dropped=0, closed=True)
                                   for name in ('attempts','responses','deliveries','connections','requests','scheduler')},
                               errors=[], observationCompletedAt=150) for i in (0, 1)}
        self.snapshot = dict(snapshotAt=155, runNonce=NONCE, fixtureValid=True, fixtureMessages=11000, errors=[], messages=[])
        dump(self.root / 'monitor-summary.json', {'evidenceComplete': True})
        stream(self.root / 'external-processes.jsonl', [process_sample()])
        stream(self.root / 'postgres-observations.jsonl', [dict(phase='measurement', at=101, available=True, connections=1, active=0, idle=1,
            idleInTransaction=0, lockWaiters=0, deadlocks=0, deadlocksDelta=None)])

    def attempt(self, seq=1, phase='measurement', transport='socket', send=101):
        marker = make_marker(NONCE, 0, phase, 0, seq, transport)
        content = payload_for(marker)
        row = dict(marker=marker, workerId=0, userIndex=0, sequence=seq, phase=phase, transport=transport,
                   senderId='s', roomId='r', content=content, contentHash=hashlib.sha256(content.encode()).hexdigest(),
                   tSend=send, ackDeadline=send+5, observationEnd=send+30)
        self.rows[0]['attempts'].append(row)
        return row

    def response(self, attempt, outcome='success', at=102, kind='response', mid='m'):
        row = dict(marker=attempt['marker'], tResponse=at, kind=kind, outcome=outcome)
        if mid:
            row['messageId'] = mid
        self.rows[0]['responses'].append(row)

    def request(self, attempt, outcome='success', ms=1000):
        self.rows[0]['requests'].append(dict(phase=attempt['phase'], requestType='SOCKET' if attempt['transport']=='socket' else 'POST',
                                           name='send', responseTimeMs=ms, responseLength=163, outcome=outcome, tStart=attempt['tSend']))

    def delivery(self, attempt, receiver='p', at=103, mid='m', worker=1):
        self.rows[worker]['deliveries'].append(dict(marker=attempt['marker'], messageId=mid, receiverId=receiver,
            senderId='s', roomId='r', contentHash=attempt['contentHash'], tReceive=at, validDto=True))

    def persisted(self, attempt, mid='m'):
        self.snapshot['messages'].append(dict(id=mid, senderId='s', roomId='r', content=attempt['content'], sentAt=0))

    def run_merge(self):
        for i, streams in self.rows.items():
            for name, rows in streams.items():
                stream(self.root / f'workers/worker-{i}/{name}.jsonl', rows)
            dump(self.root / f'workers/worker-{i}/status.json', self.status[i])
        return reconcile(self.root, self.snapshot)

    def read(self, name):
        return json.loads((self.root / name).read_text())

    def test_missing_ack_db_proof_and_cross_worker_horizon_categories(self):
        a = self.attempt()
        self.response(a, outcome='timeout', at=106, kind='deadline', mid=None)
        self.request(a, 'timeout', 5000)
        self.persisted(a)
        self.delivery(a, at=106)  # deadline inclusive
        self.delivery(a, 'q', at=131)  # horizon inclusive
        self.delivery(a, 'p', at=132)  # outside horizon excluded
        self.delivery(a, 's')  # sender audit, no denominator
        self.run_merge()
        send = self.read('socket-summary.json')['byTransport']['socket']
        self.assertEqual(send['timeout'], 1)
        self.assertEqual(send['success'], 0)
        d = self.read('delivery-summary.json')['byTransport']['socket']
        self.assertEqual((d['expected'], d['timely'], d['late'], d['unobserved']), (2, 1, 1, 0))
        self.assertEqual(d['missing'], 1)
        quality = self.read('measurement-quality.json')
        self.assertTrue(quality['evidenceComplete'])
        self.assertTrue(quality['correctnessPassed'])  # no application SLO; deadline misses remain results
        self.assertEqual(quality['executionStatus'], 'DONE')
        self.assertIsNone(quality['generatorQualified'])

    def test_no_ack_no_db_stays_unresolved(self):
        a = self.attempt()
        self.response(a, 'timeout', 106, 'deadline', None)
        self.request(a, 'timeout', 5000)
        self.run_merge()
        rows = [json.loads(x) for x in (self.root / 'send-attempts.jsonl').read_text().splitlines()]
        self.assertEqual(rows[0]['persistence'], 'unresolved')
        self.assertEqual(rows[0]['outcome'], 'timeout')
        self.assertEqual(self.read('delivery-summary.json')['byTransport']['socket']['expected'], 0)

    def test_late_ack_never_rewrites_timeout_and_warmup_isolated(self):
        a = self.attempt()
        self.response(a, 'timeout', 106, 'deadline', None)
        self.response(a, at=107)
        self.request(a, 'timeout', 5000)
        self.persisted(a)
        self.delivery(a, at=103)
        self.delivery(a, 'q', at=104)
        warm = self.attempt(2, phase='warmup', send=95)
        self.response(warm, at=96, mid='warm')
        self.request(warm)
        self.persisted(warm, 'warm')
        self.delivery(warm, at=108, mid='warm')
        self.run_merge()
        sends = self.read('socket-summary.json')['byTransport']['socket']
        self.assertEqual((sends['attempts'], sends['success'], sends['timeout'], sends['lateResponses']), (1, 0, 1, 1))
        self.assertEqual(self.read('delivery-summary.json')['byTransport']['socket']['expected'], 2)

    def test_duplicate_business_rows_separate_from_duplicate_delivery(self):
        a = self.attempt()
        self.response(a)
        self.request(a)
        self.persisted(a)
        self.persisted(a, 'm2')
        self.delivery(a)
        self.delivery(a, at=104)
        self.run_merge()
        self.assertEqual(self.read('verification.json')['businessDuplicates'], 1)
        self.assertEqual(self.read('delivery-summary.json')['byTransport']['socket']['duplicate'], 1)
        self.assertFalse(self.read('measurement-quality.json')['correctnessPassed'])

    def test_response_id_disagreement_and_wrong_content_fail_correctness(self):
        a = self.attempt()
        self.response(a, mid='wrong')
        self.request(a)
        self.persisted(a)
        self.delivery(a, 'p', at=103)
        self.run_merge()
        self.assertFalse(self.read('measurement-quality.json')['correctnessPassed'])
        self.assertTrue(self.read('verification.json')['contradictions'])

    def test_missing_stream_malformed_json_and_incomplete_status_are_not_zero(self):
        self.run_merge()
        (self.root / 'workers/worker-1/requests.jsonl').unlink()
        (self.root / 'workers/worker-0/responses.jsonl').write_text('{"truncated":')
        reconcile(self.root, self.snapshot)
        quality = self.read('measurement-quality.json')
        self.assertFalse(quality['evidenceComplete'])
        self.assertGreaterEqual(len(quality['evidenceErrors']), 2)
        self.assertEqual(quality['executionStatus'], 'DONE')

    def test_http_statistics_exports_include_get_post_and_original_percentiles(self):
        a = self.attempt(transport='http')
        self.response(a)
        self.rows[0]['responses'][-1]['tResponse'] = 101.017
        self.request(a, ms=17)
        self.persisted(a)
        self.delivery(a)
        self.delivery(a, 'q')
        self.rows[1]['requests'].append(dict(phase='measurement', requestType='GET', name='/rooms', responseTimeMs=900,
                                           responseLength=42, outcome='error', httpStatus=500, tStart=102))
        self.rows[1]['requests'].append(dict(phase='setup', requestType='SOCKET', name='connect', responseTimeMs=3,
                                           responseLength=0, outcome='success', tStart=90))
        self.run_merge()
        http = self.read('socket-summary.json')['http']
        self.assertEqual((http['requests'], http['failures'], http['rps']), (2, 1, .2))
        self.assertEqual(http['latencyMs']['p50'], 17)
        self.assertEqual(http['latencyMs']['p99'], 900)
        self.assertEqual(http['histogram'], {'17': 1, '900': 1})
        with (self.root / 'locust-stats.csv').open() as f:
            rows = list(csv.DictReader(f))
        self.assertEqual({r['Type'] for r in rows}, {'GET', 'POST', ''})
        self.assertIn('/rooms', (self.root / 'locust-report.html').read_text())
        self.assertTrue((self.root / 'locust-history.csv').exists())
        self.assertTrue((self.root / 'locust-failures.csv').exists())

    def test_missing_monitoring_and_scheduler_gate_independent_of_app_failures(self):
        self.manifest['kind'] = 'calibration'
        dump(self.root / 'capture-manifest.json', self.manifest)
        self.rows[0]['scheduler'] = [dict(phase='measurement', at=101, lagMs=50)]
        self.rows[1]['scheduler'] = [dict(phase='measurement', at=101, lagMs=1)]
        self.run_merge()
        self.assertFalse(self.read('measurement-quality.json')['generatorQualified'])
        (self.root / 'external-processes.jsonl').unlink()
        reconcile(self.root, self.snapshot)
        self.assertFalse(self.read('measurement-quality.json')['evidenceComplete'])


    def test_cpu_requires_ten_real_consecutive_measured_seconds(self):
        self.manifest['kind'] = 'calibration'
        self.manifest['measurementEnd'] = 120
        self.manifest['measureSeconds'] = 20
        dump(self.root / 'capture-manifest.json', self.manifest)
        for worker in (0, 1):
            self.rows[worker]['scheduler'] = [dict(phase='measurement', at=101, lagMs=1)]
        self.run_merge()
        cpu = [process_sample(101+i, cpu=90) for i in range(10)]
        stream(self.root / 'external-processes.jsonl', cpu)
        reconcile(self.root, self.snapshot)
        self.assertFalse(self.read('measurement-quality.json')['generatorQualified'])
        for row in cpu:
            row['components'][1]['cpuPercent'] = 0
        cpu[4]['components'][0]['cpuPercent'] = 89.9
        stream(self.root / 'external-processes.jsonl', cpu)
        reconcile(self.root, self.snapshot)
        self.assertTrue(self.read('measurement-quality.json')['generatorQualified'])

    def test_incomplete_one_worker_scheduler_does_not_qualify(self):
        self.manifest['kind'] = 'baseline'
        dump(self.root / 'capture-manifest.json', self.manifest)
        self.rows[0]['scheduler'] = [dict(phase='measurement', at=101, lagMs=1)]
        self.run_merge()
        self.assertFalse(self.read('measurement-quality.json')['evidenceComplete'])
        self.assertFalse(self.read('measurement-quality.json')['generatorQualified'])

    def test_success_with_no_primary_request_row_is_incomplete(self):
        a = self.attempt()
        self.response(a)
        self.persisted(a)
        self.delivery(a)
        self.delivery(a, 'q')
        self.run_merge()
        self.assertFalse(self.read('measurement-quality.json')['evidenceComplete'])

    def test_unknown_delivery_remains_audit_evidence_and_bad_dto_fails_correctness(self):
        self.rows[1]['deliveries'].append(dict(marker=None, messageId='x', receiverId='p', senderId='s',
            roomId='r', contentHash='bad', tReceive=105, validDto=False))
        self.run_merge()
        self.assertEqual(self.read('delivery-summary.json')['unmatched'], 1)
        self.assertFalse(self.read('measurement-quality.json')['correctnessPassed'])
        audit = [json.loads(line) for line in (self.root / 'delivery-samples.jsonl').read_text().splitlines()]
        self.assertEqual(audit[0]['category'], 'unmatched')

    def test_schema_error_does_not_crash_reconciliation(self):
        self.rows[0]['requests'].append(dict(phase='measurement', requestType='POST', name='send',
            responseTimeMs=float('nan'), responseLength=0, outcome='success', tStart=101))
        self.rows[0]['scheduler'].append(dict(phase='measurement', at=101, lagMs='bad'))
        self.snapshot['messages'].append(dict(id='x', senderId='s', roomId='r', content=123))
        self.run_merge()
        self.assertFalse(self.read('measurement-quality.json')['evidenceComplete'])

    def test_strict_snapshot_sender_and_payload_match(self):
        a = self.attempt()
        self.response(a)
        self.request(a)
        self.persisted(a)
        self.snapshot['messages'][0]['senderId'] = 'p'
        self.run_merge()
        self.assertFalse(self.read('verification.json')['correctnessPassed'])
        self.assertEqual(self.read('verification.json')['persistedAttempts'], 0)

    def test_local_failure_proven_not_dispatched_and_generic_error_unresolved(self):
        a = self.attempt()
        self.response(a, 'local_failure_before_dispatch', 101, 'local_failure', None)
        self.request(a, 'error', 0)
        b = self.attempt(2, transport='http')
        self.response(b, 'indeterminate', 102, 'transport_error', None)
        self.request(b, 'indeterminate', 1000)
        self.run_merge()
        rows = [json.loads(line) for line in (self.root / 'send-attempts.jsonl').read_text().splitlines()]
        self.assertEqual([r['persistence'] for r in rows], ['not_persisted', 'unresolved'])


    def test_malformed_container_fields_and_ids_report_incomplete_instead_of_crashing(self):
        self.status[1]['readyUsers'] = None
        self.status[1]['assignedIndices'] = None
        self.rows[0]['responses'].append(dict(marker=['unhashable'], tResponse=102, kind='response', outcome='success', messageId='m'))
        self.rows[1]['deliveries'].append(dict(marker=['unhashable'], messageId=['bad'], receiverId=['bad'],
            senderId='s', roomId='r', contentHash='bad', tReceive=105, validDto=True))
        self.snapshot['messages'] = None
        self.run_merge()
        self.assertFalse(self.read('measurement-quality.json')['evidenceComplete'])

    def test_attempt_worker_must_match_capture_directory_and_partition(self):
        a = self.attempt()
        self.rows[0]['attempts'].remove(a)
        self.rows[1]['attempts'].append(a)
        self.run_merge()
        self.assertFalse(self.read('measurement-quality.json')['evidenceComplete'])

    def test_cpu_gap_and_warmup_do_not_satisfy_ten_second_measurement_gate(self):
        self.manifest.update(kind='calibration', measurementEnd=130, measureSeconds=30)
        dump(self.root / 'capture-manifest.json', self.manifest)
        for worker in (0, 1):
            self.rows[worker]['scheduler'] = [dict(phase='measurement', at=101, lagMs=1)]
        self.run_merge()
        cpu = [process_sample(97+i, 'warmup' if i < 4 else 'measurement', 100) for i in range(10)]
        cpu += [process_sample(120+i, cpu=100) for i in range(6)]
        stream(self.root / 'external-processes.jsonl', cpu)
        reconcile(self.root, self.snapshot)
        self.assertTrue(self.read('measurement-quality.json')['generatorQualified'])
        self.assertEqual(self.read('measurement-quality.json')['workerCpuSaturationSeconds']['worker-0'], 6)

    def test_snapshot_duplicate_id_disagreement_fails_correctness(self):
        a = self.attempt()
        self.response(a)
        self.request(a)
        self.persisted(a)
        self.snapshot['messages'].append(dict(id='m', senderId='s', roomId='wrong', content=a['content']))
        self.run_merge()
        self.assertFalse(self.read('measurement-quality.json')['correctnessPassed'])


    def test_timeout_uncertainty_does_not_claim_business_corruption(self):
        a = self.attempt()
        self.response(a, 'timeout', 106, 'deadline', None)
        self.request(a, 'timeout', 5000)
        self.run_merge()
        quality = self.read('measurement-quality.json')
        self.assertTrue(quality['correctnessPassed'])
        self.assertFalse(quality['outcomesFullyResolved'])
        self.assertEqual(quality['unresolvedAttempts'], 1)

    def test_duplicate_primary_request_cannot_mask_missing_request(self):
        a = self.attempt()
        self.response(a)
        self.request(a)
        self.persisted(a)
        b = self.attempt(2, send=102)
        self.response(b, at=103, mid='b')
        self.persisted(b, 'b')
        self.rows[0]['requests'].append(dict(self.rows[0]['requests'][0]))
        self.run_merge()
        self.assertFalse(self.read('measurement-quality.json')['evidenceComplete'])

    def test_generic_http_5xx_is_not_definitive_rejection(self):
        a = self.attempt(transport='http')
        self.response(a, 'rejected', 102, 'response', None)
        self.rows[0]['responses'][0]['httpStatus'] = 500
        self.request(a, 'indeterminate', 1000)
        self.run_merge()
        rows = [json.loads(x) for x in (self.root / 'send-attempts.jsonl').read_text().splitlines()]
        self.assertEqual(rows[0]['persistence'], 'unresolved')
        self.assertEqual(rows[0]['outcome'], 'indeterminate')

    def test_missing_snapshot_after_full_horizon_is_incomplete(self):
        a = self.attempt()
        self.response(a)
        self.request(a)
        self.persisted(a)
        self.snapshot['snapshotAt'] = 105
        self.run_merge()
        self.assertFalse(self.read('measurement-quality.json')['evidenceComplete'])


    def test_malformed_dto_null_fields_are_preserved_as_application_evidence(self):
        self.rows[1]['deliveries'].append(dict(marker=None, messageId=None, receiverId='p', senderId=None,
            roomId=None, contentHash=None, tReceive=105, validDto=False))
        self.run_merge()
        quality = self.read('measurement-quality.json')
        self.assertTrue(quality['evidenceComplete'])
        self.assertFalse(quality['correctnessPassed'])
        audit = [json.loads(line) for line in (self.root / 'delivery-samples.jsonl').read_text().splitlines()]
        self.assertIsNone(audit[0]['messageId'])


    def test_malformed_nonmeasurement_scheduler_is_still_capture_loss(self):
        self.rows[0]['scheduler'].append(dict(phase='setup', at='invalid', lagMs=0))
        self.run_merge()
        self.assertFalse(self.read('measurement-quality.json')['evidenceComplete'])


    def test_raw_monitor_missing_required_process_or_pg_metric_is_incomplete(self):
        self.run_merge()
        sample = process_sample()
        sample['components'] = sample['components'][:-1]
        stream(self.root / 'external-processes.jsonl', [sample])
        stream(self.root / 'postgres-observations.jsonl', [dict(phase='measurement', at=101, available=True)])
        reconcile(self.root, self.snapshot)
        self.assertFalse(self.read('measurement-quality.json')['evidenceComplete'])


    def test_measurement_marker_timestamp_must_be_in_manifest_window(self):
        a = self.attempt(send=90)
        self.response(a, at=91)
        self.request(a)
        self.persisted(a)
        self.run_merge()
        self.assertFalse(self.read('measurement-quality.json')['evidenceComplete'])

    def test_request_outcome_and_latency_must_match_primary_response(self):
        a = self.attempt(transport='http')
        self.response(a, 'timeout', 106, 'deadline', None)
        self.request(a, 'success', 0)
        self.run_merge()
        self.assertFalse(self.read('measurement-quality.json')['evidenceComplete'])
        self.assertGreater(self.read('socket-summary.json')['http']['failures'], 0)

    def test_response_deadline_cannot_claim_success_or_precede_deadline(self):
        a = self.attempt()
        self.response(a, 'success', 102, 'deadline', 'm')
        self.request(a)
        self.run_merge()
        self.assertFalse(self.read('measurement-quality.json')['evidenceComplete'])
        self.assertEqual(self.read('socket-summary.json')['byTransport']['socket']['success'], 0)

    def test_missing_writer_completeness_or_required_stream_stats_fails_closed(self):
        for capture in ({}, {'attempts': {}}, {'complete': True},
                        {'complete': True, 'errors': [], 'bufferedBytes': 0}):
            self.status[1]['capture'] = capture
            self.run_merge()
            self.assertFalse(self.read('measurement-quality.json')['evidenceComplete'])


    def test_measurement_request_and_scheduler_at_end_are_outside_window(self):
        self.rows[0]['requests'].append(dict(phase='measurement', requestType='GET', name='/rooms',
            responseTimeMs=1, responseLength=0, outcome='success', tStart=110))
        self.rows[0]['scheduler'].append(dict(phase='measurement', at=110, lagMs=1))
        self.run_merge()
        quality = self.read('measurement-quality.json')
        self.assertFalse(quality['evidenceComplete'])
        self.assertEqual(self.read('socket-summary.json')['http']['requests'], 0)
        self.assertTrue(any('scheduler outside' in error for error in quality['evidenceErrors']))

    def test_invalid_manifest_boundaries_and_early_deadline_are_incomplete(self):
        self.manifest['measurementEnd'] = 99
        dump(self.root / 'capture-manifest.json', self.manifest)
        a = self.attempt(phase='warmup', send=95)
        self.response(a, 'timeout', 96, 'deadline', None)
        self.request(a, 'timeout', 5000)
        self.run_merge()
        quality = self.read('measurement-quality.json')
        self.assertFalse(quality['evidenceComplete'])
        self.assertTrue(any('impossible response' in error for error in quality['evidenceErrors']))


    def test_shared_room_smoke_preserves_selected_global_indices_across_workers(self):
        self.manifest.update(scenario='shared-rooms-chat', selectedIndices=[0, 10, 20])
        dump(self.root / 'capture-manifest.json', self.manifest)
        self.status[0]['assignedIndices'] = [0, 20]
        self.status[1]['assignedIndices'] = [10]
        a = self.attempt()
        self.response(a)
        self.request(a)
        self.persisted(a)
        self.delivery(a)
        self.delivery(a, 'q', worker=0)
        # The other worker sends with original fixture index 10, not ordinal 1.
        marker = make_marker(NONCE, 1, 'measurement', 10, 1, 'socket')
        content = payload_for(marker)
        b = {**a, 'marker': marker, 'workerId': 1, 'userIndex': 10, 'senderId': 'p',
             'content': content, 'contentHash': hashlib.sha256(content.encode()).hexdigest()}
        self.rows[1]['attempts'].append(b)
        self.rows[1]['responses'].append(dict(marker=marker, tResponse=102, kind='response', outcome='success', messageId='b'))
        self.rows[1]['requests'].append(dict(phase='measurement', requestType='SOCKET', name='send',
            responseTimeMs=1000, responseLength=163, outcome='success', tStart=101))
        self.snapshot['messages'].append(dict(id='b', senderId='p', roomId='r', content=content, sentAt=0))
        for receiver in ('s', 'q'):
            self.rows[0]['deliveries'].append(dict(marker=marker, messageId='b', receiverId=receiver,
                senderId='p', roomId='r', contentHash=b['contentHash'], tReceive=103, validDto=True))
        self.run_merge()
        quality = self.read('measurement-quality.json')
        self.assertTrue(quality['evidenceComplete'], quality['evidenceErrors'])
        self.assertTrue(quality['correctnessPassed'])
        self.assertEqual(self.read('delivery-summary.json')['byTransport']['socket']['expected'], 4)

    def test_selected_indices_must_be_unique_and_cover_exact_worker_partition(self):
        for selected in ([0, 0, 2], [0, 2], [0, True, 2], [0, 1, -1], [0, 2, 1], None):
            self.manifest['selectedIndices'] = selected
            dump(self.root / 'capture-manifest.json', self.manifest)
            self.run_merge()
            self.assertFalse(self.read('measurement-quality.json')['evidenceComplete'])

    def test_measured_tick_stalling_eleven_seconds_into_drain_disqualifies(self):
        self.manifest['kind'] = 'calibration'
        dump(self.root / 'capture-manifest.json', self.manifest)
        self.rows[1]['scheduler'] = [dict(phase='measurement', expectedAt=100.999, at=101, lagMs=1)]
        for phase in ('measurement', 'drain'):
            self.rows[0]['scheduler'] = [dict(phase=phase, expectedAt=109, at=120, lagMs=11000)]
            self.run_merge()
            quality = self.read('measurement-quality.json')
            self.assertTrue(quality['evidenceComplete'], quality['evidenceErrors'])
            self.assertFalse(quality['generatorQualified'])
            self.assertEqual(quality['schedulerLagMs']['p99'], 11000)
            self.assertIn('scheduler lag p99 >= 50ms', quality['qualificationReasons'])

    def test_scheduler_expected_time_and_lag_must_be_consistent(self):
        for expected, actual, lag in ((102, 101, 0), (101, 102, 0), (None, 101, 0), (float('nan'), 101, 0)):
            self.rows[0]['scheduler'] = [dict(phase='measurement', expectedAt=expected, at=actual, lagMs=lag)]
            self.run_merge()
            self.assertFalse(self.read('measurement-quality.json')['evidenceComplete'])


if __name__ == '__main__':
    unittest.main()
