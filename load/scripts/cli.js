#!/usr/bin/env node
const fs = require('node:fs/promises');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {ROOT, parseArgs, validateConfig, loadManifest, readJson, writeJson, runProcess, compose} = require('./helpers');
const {prepare} = require('./prepare');
const {verify} = require('./verify');
const {report} = require('./report');
const {cleanup} = require('./cleanup');

async function stopOwned(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise(resolve => {
    const force = setTimeout(() => child.kill('SIGKILL'), 12000);
    child.once('close', () => { clearTimeout(force); resolve(); });
    child.kill('SIGTERM');
  });
}

async function startOwnedApp(config) {
  const log = await fs.open(path.join(config.artifactRoot, 'app.log'), 'a');
  // Import the server directly: load tooling never reads development .env files.
  const code = "require('./src/server').startServer({host:'127.0.0.1'}).then(({shutdown})=>{for(const signal of ['SIGTERM','SIGINT']) process.once(signal,()=>shutdown().catch(()=>{process.exitCode=1}));process.send({ready:true});process.disconnect();}).catch(()=>{console.error('load_app_startup_failed');process.exitCode=1});";
  const child = spawn(process.execPath, ['-e', code], {cwd: ROOT, env: {...process.env, NODE_ENV: 'test', PORT: '3004', DATABASE_URL: config.databaseUrl, UPLOAD_ROOT: config.uploadRoot, SESSION_TTL_SECONDS: '86400', CORS_ORIGINS: ''}, stdio: ['ignore', log.fd, log.fd, 'ipc']});
  let ready = false;
  child.once('message', message => { ready = message?.ready === true; });
  let spawnError;
  child.once('error', error => { spawnError = error; });
  try {
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline) {
      if (spawnError || child.exitCode !== null || child.signalCode !== null) throw new Error('Owned load app failed before readiness; inspect app.log.');
      if (ready) try { const response = await fetch('http://127.0.0.1:3004/api/health', {signal: AbortSignal.timeout(1000)}); if (response.ok) return {child, log}; } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('Owned load app did not become ready within 60 seconds.');
  } catch (error) { await stopOwned(child); await log.close(); throw error; }
}

function runnerArguments(args, runtime, output) {
  const result = ['--runtime', runtime, '--output', output, '--scenario', args.scenario];
  for (const name of ['users', 'spawn-rate', 'warmup-seconds', 'measure-seconds', 'drain-seconds', 'timeout-seconds']) result.push(`--${name}`, String(args[name]));
  if (args.smoke) result.push('--smoke');
  return result;
}

async function run(config, args) {
  const manifest = await loadManifest(config, args);
  if (manifest.status !== 'PREPARED' || manifest.cleanedAt) throw new Error('Run requires a fresh prepared fixture; use a new run ID for every repetition.');
  const lockPath = path.join(config.artifactRoot, '.run.lock');
  const lock = await fs.open(lockPath, 'wx', 0o600);
  await lock.writeFile(JSON.stringify({pid: process.pid, runId: config.runId}));
  let app; let python;
  let interrupted = false;
  const interrupt = () => { interrupted = true; python?.kill('SIGTERM'); app?.child.kill('SIGTERM'); };
  process.once('SIGTERM', interrupt); process.once('SIGINT', interrupt);
  manifest.parameters = {scenario: args.scenario, users: args.users, spawnRate: args['spawn-rate'], warmupSeconds: args['warmup-seconds'], measureSeconds: args['measure-seconds'], drainSeconds: args['drain-seconds'], timeoutSeconds: args['timeout-seconds'], smoke: Boolean(args.smoke)};
  manifest.status = 'RUNNING'; manifest.runCompleted = false; manifest.startedAt = new Date().toISOString();
  manifest.command = ['npm', 'run', 'load:run', '--', ...Object.entries(args).flatMap(([key, value]) => value === true ? [`--${key}`] : [`--${key}`, String(value)])];
  await writeJson(path.join(config.artifactRoot, 'manifest.json'), manifest);
  try {
    if (manifest.environment === 'local') {
      await compose(config, ['build', 'app', 'locust'], {timeout: 600000});
      if (interrupted) throw new Error('Run interrupted.');
      await compose(config, ['up', '-d', '--wait', '--wait-timeout', '90', 'app']);
      const runnerArgs = runnerArguments(args, '/artifacts/runtime.json', '/artifacts');
      await compose(config, ['run', '--rm', '--no-deps', '--name', `${config.projectName}-locust-run`, 'locust', ...runnerArgs], {timeout: 180000 + 1000 * (args.users / args['spawn-rate'] + args['warmup-seconds'] + args['measure-seconds'] + args['drain-seconds']), onSpawn: child => { python = child; }});
    } else {
      app = await startOwnedApp(config);
      await runProcess(config.python, [path.join(ROOT, 'load/runner.py'), ...runnerArguments(args, path.join(config.artifactRoot, 'runtime.json'), config.artifactRoot)], {log: path.join(config.artifactRoot, 'runner.log'), timeout: 180000 + 1000 * (args.users / args['spawn-rate'] + args['warmup-seconds'] + args['measure-seconds'] + args['drain-seconds']), onSpawn: child => { python = child; }});
    }
    if (interrupted) throw new Error('Run interrupted.');
    const phases = await readJson(path.join(config.artifactRoot, 'phase-times.json'));
    if (!phases.valid || phases.status !== 'DONE') throw new Error('Load runner reported invalid readiness or phases.');
    manifest.status = 'RAN'; manifest.runCompleted = true;
  } catch (error) {
    manifest.status = 'FAILED'; manifest.failure = 'Load process or phases failed; inspect runner.log.';
    throw error;
  } finally {
    await stopOwned(python);
    await stopOwned(app?.child); await app?.log.close();
    if (manifest.environment === 'local') {
      await compose(config, ['logs', '--no-color', 'app'], {log: path.join(config.artifactRoot, 'app.log')}).catch(() => {});
      await compose(config, ['logs', '--no-color', 'db'], {log: path.join(config.artifactRoot, 'database.log')}).catch(() => {});
      await compose(config, ['stop', 'app', 'locust']).catch(() => {});
    }
    try { manifest.versions = {...manifest.versions, ...await readJson(path.join(config.artifactRoot, 'runtime-versions.json'))}; } catch {}
    manifest.endedAt = new Date().toISOString();
    await writeJson(path.join(config.artifactRoot, 'manifest.json'), manifest);
    process.removeListener('SIGTERM', interrupt); process.removeListener('SIGINT', interrupt);
    await lock.close(); await fs.rm(lockPath, {force: true});
  }
  return manifest;
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const [action, ...rest] = argv;
  const args = parseArgs(action, rest);
  const config = validateConfig(env, args['run-id']);
  const handler = {prepare, run, verify, report, cleanup}[action];
  const result = await handler(config, args);
  console.log(JSON.stringify({action, runId: config.runId, status: result.status || (result.cleanedAt ? 'CLEANED' : 'DONE'), artifactRoot: config.artifactRoot}));
  if ((action === 'verify' && !result.valid) || (action === 'report' && result.status === 'FAILED')) process.exitCode = 1;
  return result;
}

if (require.main === module) main().catch(error => {
  // Never print raw database errors, connection strings or child environments.
  const safe = error.message && !/postgres(?:ql)?:\/\/|password|sessionId/i.test(error.message) ? error.message : 'Load operation failed; inspect protected configuration and run logs.';
  console.error(safe); process.exitCode = 1;
});

module.exports = {main, run, runnerArguments, startOwnedApp, stopOwned};
