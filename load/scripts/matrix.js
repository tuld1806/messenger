#!/usr/bin/env node
const path = require('node:path');
const fs = require('node:fs/promises');
const {randomBytes} = require('node:crypto');
const {spawn} = require('node:child_process');
const {requireQualification} = require('./qualification');

const SCENARIOS = ['read-api', 'shared-rooms-chat', 'hot-room-chat'];

function options(argv) {
  const result = {seed: '20261206', smoke: false};
  const seen = new Set();
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (seen.has(key)) throw new Error('Duplicate matrix argument.');
    seen.add(key);
    if (key === '--smoke') { result.smoke = true; continue; }
    if (!['--environment', '--seed', '--matrix-id'].includes(key) || !argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error('Invalid matrix arguments.');
    result[key.slice(2)] = argv[++i];
  }
  if (!['local', 'kaggle'].includes(result.environment)) throw new Error('--environment kaggle is required for an automatic matrix.');
  if (!/^\d+$/.test(result.seed) || !Number.isSafeInteger(Number(result.seed)) || Number(result.seed) > 4294967295) throw new Error('Invalid --seed.');
  result['matrix-id'] ||= new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{0,20}$/.test(result['matrix-id'])) throw new Error('--matrix-id must be 1..21 lowercase letters/digits/hyphens/underscores.');
  return result;
}

function command(action, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(__dirname, 'cli.js'), action, ...args], {stdio: 'inherit', env});
    const stop = () => child.kill('SIGTERM');
    const release = () => { process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop); };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    child.once('error', () => { release(); reject(new Error(`Could not start matrix ${action}; inspect protected run logs.`)); });
    child.once('close', code => { release(); code === 0 ? resolve() : reject(new Error(`${action} failed (${code}); inspect run artifacts.`)); });
  });
}

async function persistStatus(filename, value, initial = false) {
  const temporary = `${filename}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await fs.writeFile(temporary, JSON.stringify(value, null, 2) + '\n', {flag: 'wx'});
    // link is an exclusive atomic claim: existing evidence is never overwritten.
    if (initial) await fs.link(temporary, filename);
    else await fs.rename(temporary, filename);
  } finally { await fs.rm(temporary, {force: true}); }
}

async function main(argv = process.argv.slice(2), dependencies = {}) {
  const args = options(argv), env = dependencies.env || process.env;
  if (args.environment !== 'kaggle') throw new Error('Automatic matrix requires --environment kaggle with native PostgreSQL and a persistent postmaster PID. Use the Kaggle notebook/bootstrap, or manual local prepare → set the real host LOAD_POSTGRES_PID → run for each individual run.');
  if (!env.LOAD_ARTIFACT_ROOT || !path.isAbsolute(env.LOAD_ARTIFACT_ROOT)) throw new Error('Export explicit absolute LOAD_ARTIFACT_ROOT.');
  if (!/^\d+$/.test(env.LOAD_POSTGRES_PID || '') || !Number.isSafeInteger(Number(env.LOAD_POSTGRES_PID)) || Number(env.LOAD_POSTGRES_PID) <= 1) {
    throw new Error('Export LOAD_POSTGRES_PID naming the actual same-host PostgreSQL postmaster; use the Kaggle bootstrap for managed native PostgreSQL.');
  }
  const execute = dependencies.command || ((action, values) => command(action, values, env));
  const readArtifact = dependencies.readArtifact || (async (runId, name) => JSON.parse(await fs.readFile(path.join(env.LOAD_ARTIFACT_ROOT, runId, name), 'utf8')));
  const log = dependencies.log || console.log;
  const prefix = `${args.environment}-${args['matrix-id']}`;
  const state = {measurementVersion: 2, matrixId: args['matrix-id'], environment: args.environment,
    seed: Number(args.seed), smoke: args.smoke, executionStatus: 'NOT RUN', status: 'NOT RUN',
    preflight: [...SCENARIOS.map(scenario => ({runId: `${prefix}-smoke-${scenario}`, kind: 'smoke', scenario, users: 3, status: 'NOT RUN'})),
      {runId: `${prefix}-qualification-hot-100`, kind: 'calibration', scenario: 'hot-room-chat', users: 100, status: 'NOT RUN'}],
    results: SCENARIOS.flatMap(scenario => [50, 100].flatMap(users => [1, 2, 3].map(repetition => ({
      runId: `${prefix}-${scenario}-${users}-r${repetition}`, kind: 'baseline', scenario, users, repetition, status: 'NOT RUN',
    })))),
  };
  await fs.mkdir(env.LOAD_ARTIFACT_ROOT, {recursive: true});
  const filename = path.join(env.LOAD_ARTIFACT_ROOT, `matrix-${args['matrix-id']}.json`);
  const persist = () => persistStatus(filename, state);
  await persistStatus(filename, state, true);
  const safeReason = error => /postgres(?:ql)?:\/\/|password|sessionId/i.test(error.message || '') ? 'Matrix step failed; inspect protected run artifacts.' : error.message || 'Matrix step failed.';

  async function runOne(row) {
    const common = ['--environment', args.environment, '--run-id', row.runId];
    const [warmup, measure] = {smoke: ['2', '5'], calibration: ['15', '30'], baseline: ['60', '180']}[row.kind];
    let prepared = false, failure, reportAttempted = false;
    row.status = 'RUNNING';
    await persist();
    log(`[matrix v2] ${row.runId}: ${row.kind}`);
    try {
      await execute('prepare', [...common, '--seed', args.seed, '--measurement-version', '2']);
      prepared = true;
      await execute('run', [...common, '--measurement-version', '2', '--kind', row.kind,
        '--scenario', row.scenario, '--users', String(row.users), '--spawn-rate', '5', '--workers', '2',
        '--warmup-seconds', warmup, '--measure-seconds', measure, '--timeout-seconds', '5', '--observation-seconds', '30']);
      // These commands may return nonzero solely for application correctness.
      // Final independent evidence fields decide whether scheduling can continue.
      await execute('verify', common).catch(() => {});
      reportAttempted = true;
      await execute('report', common).catch(() => {});
      const [report, quality, monitor] = await Promise.all(['report.json', 'measurement-quality.json', 'monitor-summary.json'].map(name => readArtifact(row.runId, name)));
      if (report.runId !== row.runId || report.kind !== row.kind || report.scenario !== row.scenario || report.users !== row.users || quality.runId !== row.runId) {
        throw new Error('Final qualification evidence does not match the scheduled run.');
      }
      Object.assign(row, {executionStatus: report.executionStatus, evidenceComplete: report.evidenceComplete,
        correctnessPassed: report.correctnessPassed, generatorQualified: report.generatorQualified,
        baseline: report.baseline === true});
      requireQualification({report, quality, monitor}, row.kind);
      row.status = report.status === 'DONE' ? 'DONE' : 'FAILED';
    } catch (error) {
      failure = error;
      row.status = 'FAILED';
      row.reason = safeReason(error);
    } finally {
      const manifestExists = await fs.access(path.join(env.LOAD_ARTIFACT_ROOT, row.runId, 'manifest.json')).then(() => true, () => false);
      if (prepared || manifestExists) {
        if (!reportAttempted) await execute('report', common).catch(() => {});
        try { await execute('cleanup', common); }
        catch (error) { row.status = 'FAILED'; row.cleanupError = safeReason(error); failure ||= new Error('Owned run cleanup failed; automatic matrix stopped.'); }
      }
      await persist();
    }
    if (failure) throw failure;
  }

  state.executionStatus = 'RUNNING';
  state.status = 'RUNNING';
  await persist();
  try {
    for (const row of state.preflight) await runOne(row);
    if (!args.smoke) for (const row of state.results) await runOne(row);
    state.executionStatus = 'DONE';
    state.status = [...state.preflight, ...(args.smoke ? [] : state.results)].some(row => row.status === 'FAILED') ? 'FAILED' : 'DONE';
  } catch (error) {
    state.executionStatus = 'FAILED';
    state.status = 'FAILED';
    state.reason = safeReason(error);
    throw error;
  } finally { await persist(); }
  return state.results;
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = {options, main};
