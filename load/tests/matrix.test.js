const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {main, options} = require('../scripts/matrix');

function argument(args, name) { return args[args.indexOf(`--${name}`) + 1]; }
async function fixture(t, configure = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'messenger-v2-matrix-'));
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  const calls = [], running = new Map(), snapshots = [];
  const env = {LOAD_ARTIFACT_ROOT: root, LOAD_POSTGRES_PID: '23456'};
  const filename = path.join(root, 'matrix-test.json');
  const deps = {env, log: () => {}, command: async (action, args) => {
    const runId = argument(args, 'run-id');
    calls.push({action, args, runId});
    snapshots.push(JSON.parse(await fs.readFile(filename, 'utf8')));
    if (action === 'run') running.set(runId, {kind: argument(args, 'kind'), scenario: argument(args, 'scenario'), users: Number(argument(args, 'users'))});
    if (configure.command) await configure.command(action, args, calls);
  }, readArtifact: async (runId, name) => {
    const run = running.get(runId);
    const healthy = {measurementVersion: 2, runId, ...run, status: 'DONE', executionStatus: 'DONE', evidenceComplete: true,
      generatorQualified: run?.kind === 'smoke' ? null : true, correctnessPassed: true, baseline: false, monitor: {evidenceComplete: true}};
    return configure.artifact ? configure.artifact(runId, name, healthy, running) : healthy;
  }};
  return {root, deps, calls, snapshots, filename};
}

test('full matrix first qualifies three smokes and hot100 then schedules all eighteen rounds through CLI', async t => {
  const f = await fixture(t);
  const results = await main(['--environment', 'kaggle', '--matrix-id', 'test'], f.deps);
  const runs = f.calls.filter(call => call.action === 'run');
  assert.equal(runs.length, 22);
  assert.deepEqual(runs.slice(0, 4).map(call => [argument(call.args, 'kind'), argument(call.args, 'scenario'), argument(call.args, 'users')]), [
    ['smoke', 'read-api', '3'], ['smoke', 'shared-rooms-chat', '3'], ['smoke', 'hot-room-chat', '3'], ['calibration', 'hot-room-chat', '100'],
  ]);
  assert.equal(results.length, 18);
  assert.deepEqual(results.map(row => [row.scenario, row.users, row.repetition]), [
    ...['read-api', 'shared-rooms-chat', 'hot-room-chat'].flatMap(scenario => [50, 100].flatMap(users => [1, 2, 3].map(repetition => [scenario, users, repetition]))),
  ]);
  for (const call of runs) {
    for (const [name, value] of [['measurement-version', '2'], ['workers', '2'], ['spawn-rate', '5'], ['timeout-seconds', '5'], ['observation-seconds', '30']]) assert.equal(argument(call.args, name), value);
    assert.equal(call.args.includes('--drain-seconds'), false);
    assert.equal(call.args.includes('--smoke'), false);
    const kind = argument(call.args, 'kind');
    assert.equal(argument(call.args, 'warmup-seconds'), kind === 'smoke' ? '2' : kind === 'calibration' ? '15' : '60');
    assert.equal(argument(call.args, 'measure-seconds'), kind === 'smoke' ? '5' : kind === 'calibration' ? '30' : '180');
  }
  assert.equal(f.calls.filter(call => call.action === 'cleanup').length, 22);
  assert.ok(f.calls.filter(call => call.action === 'prepare').every(call => argument(call.args, 'measurement-version') === '2'));
  assert.ok(f.snapshots[0].results.every(row => row.status === 'NOT RUN'));
  const status = JSON.parse(await fs.readFile(f.filename, 'utf8'));
  assert.equal(status.measurementVersion, 2);
  assert.equal(status.executionStatus, 'DONE');
  assert.equal(status.preflight.length, 4);
  assert.ok(status.results.every(row => row.status === 'DONE'));
});

test('matrix smoke option runs only preflight with baseline rows preserved NOT RUN', async t => {
  const f = await fixture(t);
  const rows = await main(['--environment', 'kaggle', '--matrix-id', 'test', '--smoke'], f.deps);
  assert.equal(f.calls.filter(call => call.action === 'run').length, 4);
  assert.ok(rows.every(row => row.status === 'NOT RUN'));
});

for (const [name, mutation] of Object.entries({
  'incomplete evidence': {evidenceComplete: false}, 'generator saturation': {generatorQualified: false}, 'failed execution': {executionStatus: 'FAILED'},
})) {
  test(`calibration ${name} prevents every baseline while keeping its report and cleanup`, async t => {
    const f = await fixture(t, {artifact: (_id, file, healthy) => healthy.kind === 'calibration' && file === 'report.json' ? {...healthy, ...mutation} : healthy});
    await assert.rejects(main(['--environment', 'kaggle', '--matrix-id', 'test'], f.deps), /qualification|execution|evidence/i);
    assert.equal(f.calls.filter(call => call.action === 'run').length, 4);
    assert.equal(f.calls.at(-1).action, 'cleanup');
    const status = JSON.parse(await fs.readFile(f.filename, 'utf8'));
    assert.equal(status.executionStatus, 'FAILED');
    assert.ok(status.results.every(row => row.status === 'NOT RUN'));
    assert.equal(status.preflight.at(-1).status, 'FAILED');
  });
}

test('application correctness failures and nonzero verify/report exits remain results without blocking a qualified generator', async t => {
  const f = await fixture(t, {command: async action => { if (action === 'verify' || action === 'report') throw new Error('correctness result'); },
    artifact: (_id, _name, healthy) => ({...healthy, correctnessPassed: false, status: 'FAILED'})});
  const rows = await main(['--environment', 'kaggle', '--matrix-id', 'test'], f.deps);
  assert.equal(f.calls.filter(call => call.action === 'run').length, 22);
  assert.ok(rows.every(row => row.status === 'FAILED' && row.correctnessPassed === false));
  assert.equal(JSON.parse(await fs.readFile(f.filename, 'utf8')).executionStatus, 'DONE');
});

test('baseline monitoring failure stops scheduling and untouched rounds remain NOT RUN', async t => {
  const f = await fixture(t, {artifact: (_id, name, healthy) => healthy.kind === 'baseline' && name === 'monitor-summary.json' ? {...healthy, evidenceComplete: false} : healthy});
  await assert.rejects(main(['--environment', 'kaggle', '--matrix-id', 'test'], f.deps), /monitor|evidence/i);
  const status = JSON.parse(await fs.readFile(f.filename, 'utf8'));
  assert.equal(status.results[0].status, 'FAILED');
  assert.ok(status.results.slice(1).every(row => row.status === 'NOT RUN'));
  assert.equal(f.calls.filter(call => call.action === 'run').length, 5);
});

test('existing matrix status is never overwritten and every persisted snapshot is complete JSON', async t => {
  const f = await fixture(t);
  await fs.writeFile(f.filename, 'retain original');
  await assert.rejects(main(['--environment', 'kaggle', '--matrix-id', 'test'], f.deps), /exist|EEXIST/i);
  assert.equal(await fs.readFile(f.filename, 'utf8'), 'retain original');
  assert.equal(f.calls.length, 0);
});

test('execution failure persists status, cleans owned run, and leaves all future rows NOT RUN', async t => {
  const f = await fixture(t, {command: async action => { if (action === 'run') throw new Error('runner failed'); }});
  await assert.rejects(main(['--environment', 'kaggle', '--matrix-id', 'test'], f.deps), /runner failed/);
  const status = JSON.parse(await fs.readFile(f.filename, 'utf8'));
  assert.equal(status.preflight[0].status, 'FAILED');
  assert.ok(status.preflight.slice(1).every(row => row.status === 'NOT RUN'));
  assert.ok(status.results.every(row => row.status === 'NOT RUN'));
  assert.equal(f.calls.at(-1).action, 'cleanup');
});

test('requires an explicit same-host postmaster PID before starting any command', async t => {
  const f = await fixture(t);
  delete f.deps.env.LOAD_POSTGRES_PID;
  await assert.rejects(main(['--environment', 'kaggle', '--matrix-id', 'test'], f.deps), /postmaster|LOAD_POSTGRES_PID/);
  assert.equal(f.calls.length, 0);
});

test('matrix options reject legacy flags and duplicate options', () => {
  assert.throws(() => options(['--environment', 'local', '--drain-seconds', '10']));
  assert.throws(() => options(['--environment', 'local', '--smoke', '--smoke']));
});


test('local automatic matrix is rejected before any command because per-run Compose changes the postmaster PID', async t => {
  const f = await fixture(t);
  await assert.rejects(main(['--environment', 'local', '--matrix-id', 'test'], f.deps), /kaggle|Kaggle/);
  assert.equal(f.calls.length, 0);
});

for (const [name, file, patch] of [
  ['quality execution', 'measurement-quality.json', {executionStatus: 'FAILED'}],
  ['quality capture', 'measurement-quality.json', {evidenceComplete: false}],
  ['quality generator', 'measurement-quality.json', {generatorQualified: false}],
  ['legacy quality', 'measurement-quality.json', {measurementVersion: 1}],
  ['nested report monitoring', 'report.json', {monitor: {evidenceComplete: false}}],
  ['missing monitor summary', 'monitor-summary.json', null],
]) {
  test(`calibration rejects ${name} even when other final artifacts are healthy`, async t => {
    const f = await fixture(t, {artifact: (_id, name, healthy) => healthy.kind === 'calibration' && name === file ? patch === null ? null : {...healthy, ...patch} : healthy});
    await assert.rejects(main(['--environment', 'kaggle', '--matrix-id', 'test'], f.deps), /qualification|execution|evidence|monitor/i);
    assert.equal(f.calls.filter(call => call.action === 'run').length, 4);
    assert.ok(JSON.parse(await fs.readFile(f.filename, 'utf8')).results.every(row => row.status === 'NOT RUN'));
  });
}

test('smoke requires complete capture before calibration and baseline may start', async t => {
  const f = await fixture(t, {artifact: (_id, file, healthy) => file === 'monitor-summary.json' ? {...healthy, evidenceComplete: false} : healthy});
  await assert.rejects(main(['--environment', 'kaggle', '--matrix-id', 'test'], f.deps), /evidence|monitor/i);
  assert.equal(f.calls.filter(call => call.action === 'run').length, 1);
  const state = JSON.parse(await fs.readFile(f.filename, 'utf8'));
  assert.ok(state.preflight.slice(1).every(row => row.status === 'NOT RUN'));
  assert.ok(state.results.every(row => row.status === 'NOT RUN'));
});

test('cleanup failure halts scheduling and records cleanup error without touching future rows', async t => {
  const f = await fixture(t, {command: async action => { if (action === 'cleanup') throw new Error('cleanup ownership failed'); }});
  await assert.rejects(main(['--environment', 'kaggle', '--matrix-id', 'test'], f.deps), /cleanup/i);
  const state = JSON.parse(await fs.readFile(f.filename, 'utf8'));
  assert.equal(state.preflight[0].status, 'FAILED');
  assert.match(state.preflight[0].cleanupError, /ownership/);
  assert.ok(state.preflight.slice(1).every(row => row.status === 'NOT RUN'));
  assert.equal(f.calls.filter(call => call.action === 'run').length, 1);
});

test('partially prepared owned artifacts still receive guarded cleanup after prepare fails', async t => {
  let f;
  f = await fixture(t, {command: async (action, args) => {
    if (action !== 'prepare') return;
    const output = path.join(f.root, argument(args, 'run-id'));
    await fs.mkdir(output);
    await fs.writeFile(path.join(output, 'manifest.json'), '{}');
    throw new Error('partial prepare failure');
  }});
  await assert.rejects(main(['--environment', 'kaggle', '--matrix-id', 'test'], f.deps), /partial prepare/);
  assert.deepEqual(f.calls.map(call => call.action), ['prepare', 'report', 'cleanup']);
  assert.equal(JSON.parse(await fs.readFile(f.filename, 'utf8')).executionStatus, 'FAILED');
});
