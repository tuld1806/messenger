/** Independent same-host process sampler plus explicitly sampled PostgreSQL state. */
const fs = require('node:fs');
const path = require('node:path');
const {spawn} = require('node:child_process');

const TAG = 'messenger-load-v2-monitor';
// Node's performance time origin is epoch based. hrtime shares Linux CLOCK_MONOTONIC
// with Python time.monotonic and the worker/coordinator artifacts.
const monotonic = () => Number(process.hrtime.bigint()) / 1e9;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const POSTGRES_SQL = `WITH activity AS (
  SELECT state, wait_event_type FROM pg_stat_activity
  WHERE datname = current_database() AND pid <> pg_backend_pid()
    AND application_name <> $1 AND backend_type = 'client backend'
)
SELECT (SELECT count(*)::int FROM activity) AS connections,
  (SELECT count(*)::int FROM activity WHERE state='active') AS active,
  (SELECT count(*)::int FROM activity WHERE state='idle') AS idle,
  (SELECT count(*)::int FROM activity WHERE state IN ('idle in transaction', 'idle in transaction (aborted)')) AS idle_in_transaction,
  (SELECT count(*)::int FROM activity WHERE wait_event_type='Lock') AS lock_waiters,
  deadlocks::text AS deadlocks, stats_reset::text AS stats_reset FROM pg_stat_database WHERE datname=current_database()`;

async function samplePostgres(pool, {at = monotonic(), previous, tag = TAG} = {}) {
  const row = {measurementVersion: 2, at, intervalSeconds: previous ? at - previous.at : null,
    available: false, connections: null, active: null, idle: null, idleInTransaction: null,
    lockWaiters: null, deadlocks: null, deadlocksDelta: null, statsReset: null, counterReset: false};
  try {
    const {rows: [data]} = await pool.query(POSTGRES_SQL, [tag]);
    const raw = [data?.connections, data?.active, data?.idle, data?.idle_in_transaction, data?.lock_waiters, data?.deadlocks];
    if (raw.some(value => value == null || value === '')) throw new Error('missing observation');
    const values = raw.map(Number);
    if (!data || values.some(value => !Number.isSafeInteger(value) || value < 0)) throw new Error('invalid observation');
    [row.connections, row.active, row.idle, row.idleInTransaction, row.lockWaiters, row.deadlocks] = values;
    row.available = true;
    row.statsReset = data.stats_reset ?? null;
    if (previous?.available && previous.deadlocks !== null) {
      row.counterReset = row.deadlocks < previous.deadlocks || row.statsReset !== previous.statsReset;
      row.deadlocksDelta = row.counterReset ? null : row.deadlocks - previous.deadlocks;
    }
  } catch {
    row.error = 'PostgreSQL observation unavailable';
  }
  return row;
}

async function observeQuiescence(sample, {clock: now = monotonic, sleep: wait = sleep} = {}) {
  const startedAt = now(), deadline = startedAt + 5, samples = [];
  let consecutive = 0;
  while (now() < deadline) {
    let timeout;
    let row;
    try {
      row = await Promise.race([sample(), new Promise(resolve => {
        timeout = setTimeout(() => resolve({at: now(), available: false, error: 'quiescence observation deadline'}),
          Math.max(0, (deadline - now()) * 1000));
      })]);
    } finally { clearTimeout(timeout); }
    samples.push(row);
    consecutive = row.available && row.active === 0 && row.idleInTransaction === 0 && row.lockWaiters === 0 ? consecutive + 1 : 0;
    if (consecutive >= 3) break;
    const remaining = deadline - now();
    if (remaining <= 0) break;
    await wait(Math.min(1000, remaining * 1000));
  }
  return {quiet: consecutive >= 3 && now() <= deadline, provenApplicationDrain: false,
    startedAt, finishedAt: now(), samples};
}

async function startV2Monitor(output, {python, appPid, postgresPid, databaseUrl}) {
  if (!python || !databaseUrl || !Number.isInteger(appPid) || appPid <= 0 || !Number.isInteger(postgresPid) || postgresPid <= 0) {
    throw new Error('v2 monitor requires Python, app PID, postmaster PID and database URL');
  }
  const rootsPath = path.join(output, '.monitor-roots.json');
  const roots = [{component: 'app', pid: appPid}, {component: 'postgres', pid: postgresPid}];
  fs.writeFileSync(rootsPath, JSON.stringify(roots), {mode: 0o600, flag: 'wx'});
  const pgPath = path.join(output, 'postgres-observations.jsonl');
  const pgFd = fs.openSync(pgPath, 'wx', 0o600);
  const errors = [];
  const pgSummary = {samples: 0, measurementSamples: 0, complete: true, errors: [],
    semantics: 'sampled client connection states, lock waiters and deadlock counter deltas; monitoring sessions excluded'};
  let child, pool, stopped = false, paused = false, timer, pending = Promise.resolve(), previous;
  let childResult, childFailed = false, stopPromise;
  try {
    const {Pool} = require('pg');
    pool = new Pool({connectionString: databaseUrl, application_name: TAG, max: 1,
      connectionTimeoutMillis: 700, query_timeout: 700, statement_timeout: 700});
    pool.on('error', () => { pgSummary.complete = false; pgSummary.errors.push('PostgreSQL monitor connection error'); });
    child = spawn(python, ['-u', path.join(__dirname, '..', 'monitor.py'), '--output', output, '--roots', rootsPath],
      {stdio: ['ignore', 'pipe', 'pipe']});
    childResult = new Promise(resolve => {
      child.once('error', () => { childFailed = true; resolve({code: null, error: true}); });
      child.once('exit', (code, signal) => { if (!stopped) childFailed = true; resolve({code, signal}); });
    });
    // Consume, but never serialize stderr: error text may include private paths.
    child.stderr.resume();
    await new Promise((resolve, reject) => {
      let data = '';
      const timeout = setTimeout(() => reject(new Error('external process sampler startup timeout')), 5000);
      child.stdout.on('data', chunk => {
        data += chunk.toString();
        if (data.includes('"ready": true')) { clearTimeout(timeout); resolve(); }
      });
      childResult.then(() => { clearTimeout(timeout); reject(new Error('external process sampler unavailable')); });
    });
  } catch (error) {
    stopped = true;
    child?.kill('SIGTERM');
    await pool?.end();
    fs.closeSync(pgFd);
    throw new Error('v2 monitor startup failed');
  }

  function phase() {
    try { return JSON.parse(fs.readFileSync(path.join(output, 'phase-state.json'), 'utf8')).phase || 'unknown'; }
    catch (error) { return error.code === 'ENOENT' ? 'startup' : 'unknown'; }
  }
  async function sample() {
    const currentPhase = phase();
    const row = await samplePostgres(pool, {previous, tag: TAG});
    row.phase = currentPhase;
    fs.writeSync(pgFd, JSON.stringify(row) + '\n');
    pgSummary.samples++;
    if (currentPhase === 'measurement') pgSummary.measurementSamples++;
    if (!row.available) { pgSummary.complete = false; if (!pgSummary.errors.length) pgSummary.errors.push(row.error); }
    previous = row;
    return row;
  }
  function serializeSample() {
    const result = pending.then(sample);
    pending = result.catch(() => { pgSummary.complete = false; if (!pgSummary.errors.includes('PostgreSQL observation write failed')) pgSummary.errors.push('PostgreSQL observation write failed'); });
    return result;
  }
  let due = monotonic();
  async function tick() {
    if (stopped || paused) return;
    try { await serializeSample(); } catch { /* retained in summary */ }
    due += 1;
    const now = monotonic();
    if (due <= now) due += Math.floor(now - due) + 1;
    if (!stopped && !paused) timer = setTimeout(tick, Math.max(0, (due - monotonic()) * 1000));
  }
  // Await the first DB observation so startup has concrete evidence.
  await tick();
  return {
    async quiescence() {
      if (stopped) throw new Error('v2 monitor is stopped');
      paused = true;
      clearTimeout(timer);
      await pending;
      try { return await observeQuiescence(serializeSample); }
      finally { paused = false; due = monotonic(); if (!stopped) timer = setTimeout(tick, 1000); }
    },
    stop() {
      if (stopPromise) return stopPromise;
      stopped = true;
      clearTimeout(timer);
      stopPromise = (async () => {
        await pending;
        child.kill('SIGTERM');
        let timeout;
        const result = await Promise.race([childResult, new Promise(resolve => {
          timeout = setTimeout(() => { child.kill('SIGKILL'); resolve({code: null, forced: true}); }, 5000);
        })]);
        clearTimeout(timeout);
        await pool.end();
        fs.closeSync(pgFd);
        let processSummary;
        try { processSummary = JSON.parse(fs.readFileSync(path.join(output, '.monitor-process-summary.json'), 'utf8')); }
        catch { processSummary = {complete: false, samples: 0, errors: ['external process summary unavailable']}; }
        if (childFailed || result.code !== 0) {
          processSummary.complete = false;
          errors.push('external process sampler failed');
        }
        const summary = {measurementVersion: 2,
          evidenceComplete: processSummary.complete && pgSummary.complete && pgSummary.samples > 0,
          process: processSummary, postgres: pgSummary, errors,
          unmeasured: ['application event-loop lag', 'application DB-pool wait', 'lock acquisition latency',
            'application retries', 'per-message server processing time', 'proven application drain']};
        fs.writeFileSync(path.join(output, 'monitor-summary.json'), JSON.stringify(summary, null, 2) + '\n', {flag: 'wx'});
        fs.rmSync(rootsPath, {force: true});
        fs.rmSync(path.join(output, '.monitor-process-summary.json'), {force: true});
        return summary;
      })();
      return stopPromise;
    },
  };
}

module.exports = {startV2Monitor, samplePostgres, observeQuiescence};
