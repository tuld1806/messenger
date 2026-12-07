const {test} = require('node:test');
const assert = require('node:assert/strict');
const {samplePostgres, observeQuiescence} = require('../scripts/monitor-v2');

const dbRow = {connections: 4, active: 1, idle: 2, idle_in_transaction: 1, lock_waiters: 1, deadlocks: '8'};

test('DB observations exclude monitoring sessions and retain actual deadlock deltas', async () => {
  const queries = [];
  const pool = {query: async (sql, args) => { queries.push({sql, args}); return {rows: [dbRow]}; }};
  const baseline = await samplePostgres(pool, {at: 100, tag: 'messenger-load-v2-monitor'});
  assert.equal(baseline.deadlocksDelta, null);
  assert.equal(baseline.active, 1);
  assert.equal(baseline.lockWaiters, 1);
  assert.match(queries[0].sql, /application_name\s*(?:<>|!=|NOT LIKE)/i);
  assert.match(queries[0].sql, /pg_backend_pid\(\)/);
  assert.equal(queries[0].args[0], 'messenger-load-v2-monitor');
  const next = await samplePostgres(pool, {at: 102, previous: baseline, tag: 'messenger-load-v2-monitor'});
  assert.equal(next.intervalSeconds, 2);
  assert.equal(next.deadlocksDelta, 0);
  const reset = await samplePostgres({query: async () => ({rows: [{...dbRow, deadlocks: '2'}]})}, {at: 103, previous: next});
  assert.equal(reset.deadlocksDelta, null);
  assert.equal(reset.counterReset, true);
});

test('failed DB query exposes unavailable values without leaking the URL', async () => {
  const row = await samplePostgres({query: async () => { throw new Error('postgres://private-token@localhost/db'); }}, {at: 100});
  assert.equal(row.available, false);
  assert.equal(row.active, null);
  assert.equal(row.deadlocksDelta, null);
  assert.doesNotMatch(JSON.stringify(row), /private-token/);
});

test('quiescence requires three consecutive quiet samples and includes its evidence', async () => {
  let now = 100;
  const observations = [0, 1, 0, 0, 0];
  const result = await observeQuiescence(async () => ({at: now, available: true, active: observations.shift(), idleInTransaction: 0, lockWaiters: 0}),
    {clock: () => now, sleep: async ms => { now += ms / 1000; }});
  assert.equal(result.quiet, true);
  assert.equal(result.samples.length, 5);
  assert.equal(result.finishedAt, 104);
  assert.equal(result.provenApplicationDrain, false);
});

test('unavailable observations cannot establish quietness', async () => {
  let now = 100;
  const result = await observeQuiescence(async () => ({at: now, available: false, active: null}),
    {clock: () => now, sleep: async ms => { now += ms / 1000; }});
  assert.equal(result.quiet, false);
  assert.ok(result.finishedAt <= 105);
});

test('a missing PostgreSQL metric is unavailable rather than converted to zero', async () => {
  const row = await samplePostgres({query: async () => ({rows: [{...dbRow, active: null}]})}, {at: 100});
  assert.equal(row.available, false);
  assert.equal(row.active, null);
});

test('a PostgreSQL statistics reset cannot produce a misleading deadlock delta', async () => {
  const pool = stamp => ({query: async () => ({rows: [{...dbRow, stats_reset: stamp}]})});
  const first = await samplePostgres(pool('before'), {at: 100});
  const after = await samplePostgres(pool('after'), {at: 101, previous: first});
  assert.equal(after.deadlocksDelta, null);
  assert.equal(after.counterReset, true);
});

test('real independent sampler stops cleanly and unavailable DB makes artifacts incomplete',
  {skip: !process.env.LOAD_MONITOR_TEST_PYTHON}, async () => {
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const {startV2Monitor} = require('../scripts/monitor-v2');
    const output = fs.mkdtempSync(path.join(os.tmpdir(), 'messenger-v2-monitor-'));
    let monitor;
    try {
      monitor = await startV2Monitor(output, {python: process.env.LOAD_MONITOR_TEST_PYTHON,
        appPid: process.pid, postgresPid: process.pid,
        databaseUrl: 'postgresql://monitor:private-sentinel@127.0.0.1:1/messenger_load'});
      await new Promise(resolve => setTimeout(resolve, 1100));
      const summary = await monitor.stop();
      assert.equal(summary.process.complete, true);
      assert.equal(summary.postgres.complete, false);
      assert.equal(summary.evidenceComplete, false);
      assert.equal(await monitor.stop(), summary);
      const rows = fs.readFileSync(path.join(output, 'external-processes.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
      assert.ok(rows.length >= 2);
      assert.equal(rows[0].intervalSeconds, null);
      assert.ok(rows[1].intervalSeconds > .8);
      assert.equal(rows[0].components[0].component, 'app');
      assert.equal(rows[0].components[0].available, true);
      assert.ok(fs.existsSync(path.join(output, 'postgres-observations.jsonl')));
      assert.equal(fs.existsSync(path.join(output, '.monitor-roots.json')), false);
      const artifacts = fs.readdirSync(output).map(name => fs.readFileSync(path.join(output, name), 'utf8')).join('');
      assert.doesNotMatch(artifacts, /private-sentinel|postgresql:\/\//);
    } finally {
      await monitor?.stop();
      fs.rmSync(output, {recursive: true, force: true});
    }
  });
