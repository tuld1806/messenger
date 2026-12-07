#!/usr/bin/env node
const fs = require('node:fs/promises');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {ROOT, parseArgs, validateConfig, loadManifest, readJson, writeJson, runProcess, successfulShutdown} = require('./helpers');
const {prepare} = require('./prepare');
const {verify, snapshotDatabase} = require('./verify');
const {report} = require('./report');
const {cleanup} = require('./cleanup');

async function stopOwned(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return {forced:false,exitCode:child?.exitCode ?? null,signal:child?.signalCode ?? null};
  return await new Promise(resolve => {
    let forced=false;
    const force = setTimeout(() => { forced=true; child.kill('SIGKILL'); }, 12000);
    child.once('close', () => { clearTimeout(force); resolve({forced,exitCode:child.exitCode,signal:child.signalCode}); });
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
  for (const name of ['users','spawn-rate','warmup-seconds','measure-seconds','timeout-seconds','workers','observation-seconds','kind']) result.push(`--${name}`,String(args[name]));
  result.push('--managed-lifecycle');
  return result;
}

async function captureBeforeRelease(output, runner, {snapshot,quiescence,timeoutMs=600000}) {
  let finished=false; let failure;
  runner.then(()=>{finished=true;},error=>{finished=true;failure=error;});
  const deadline=Date.now()+timeoutMs;
  while (Date.now()<deadline) {
    let ready;
    try { ready=await readJson(path.join(output,'capture-ready.json')); } catch(error) { if(error.code !== 'ENOENT') throw error; }
    if (ready) {
      const capture=await readJson(path.join(output,'capture-manifest.json'));
      if (!capture.runNonce || ready.runNonce !== capture.runNonce) throw new Error('Capture release nonce mismatch.');
      await snapshot();
      const quiet=await quiescence();
      await writeJson(path.join(output,'pre-shutdown-quiescence.json'),quiet);
      await writeJson(path.join(output,'release-workers.json'),{runNonce:capture.runNonce});
      return;
    }
    if (finished) throw failure || new Error('Runner exited before capture-ready barrier.');
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  throw new Error('Capture-ready barrier timed out.');
}

async function runV2(config,args,manifest) {
  if (manifest.measurementVersion !== 2) throw new Error('Only measurement version 2 is supported; prepare a fresh fixture.');
  const lockPath=path.join(config.artifactRoot,'.run.lock');
  const lock=await fs.open(lockPath,'wx',0o600);
  await lock.writeFile(JSON.stringify({pid:process.pid,runId:config.runId}));
  let app,python,monitor,failure,runner;
  let interrupted=false;
  const interrupt=()=>{interrupted=true;python?.kill('SIGTERM');};
  process.once('SIGTERM',interrupt);process.once('SIGINT',interrupt);
  manifest.parameters={measurementVersion:2,scenario:args.scenario,users:args.users,workers:args.workers,kind:args.kind,spawnRate:args['spawn-rate'],warmupSeconds:args['warmup-seconds'],measureSeconds:args['measure-seconds'],timeoutSeconds:5,observationSeconds:30,smoke:args.kind === 'smoke'};
  Object.assign(manifest,{status:'RUNNING',runCompleted:false,startedAt:new Date().toISOString(),command:['node','load/scripts/cli.js','run',...Object.entries(args).flatMap(([key,value])=>value === true ? [`--${key}`] : [`--${key}`,String(value)])]});
  await writeJson(path.join(config.artifactRoot,'manifest.json'),manifest);
  try {
    app=await startOwnedApp(config);
    const {startV2Monitor}=require('./monitor-v2');
    monitor=await startV2Monitor(config.artifactRoot,{python:config.python,appPid:app.child.pid,postgresPid:config.postgresPid,databaseUrl:config.databaseUrl});
    if (interrupted) throw new Error('Run interrupted.');
    const budget=180000+1000*(args.users/args['spawn-rate']+args['warmup-seconds']+args['measure-seconds']+args['observation-seconds']);
    runner=runProcess(config.python,[path.join(ROOT,'load/v2_runner.py'),...runnerArguments(args,path.join(config.artifactRoot,'runtime.json'),config.artifactRoot)],{log:path.join(config.artifactRoot,'runner.log'),timeout:budget,onSpawn:child=>{python=child;}});
    await captureBeforeRelease(config.artifactRoot,runner,{snapshot:()=>snapshotDatabase(config,manifest,'database-before-shutdown.json'),quiescence:()=>monitor.quiescence(),timeoutMs:budget});
    await runner;
    if (interrupted) throw new Error('Run interrupted.');
    if (app.child.exitCode !== null || app.child.signalCode !== null) throw new Error('Owned app exited before managed shutdown.');
    const phases=await readJson(path.join(config.artifactRoot,'phase-times.json'));
    if (!phases.valid || phases.status !== 'DONE') throw new Error('Load runner reported invalid readiness or phases.');
    manifest.status='RAN';manifest.runCompleted=true;
  } catch(error) {failure=error;manifest.status='FAILED';manifest.failure='v2 lifecycle or capture failed; inspect protected run artifacts.';}
  finally {
    manifest.generatorShutdown=await stopOwned(python);
    await runner?.catch(()=>{});
    manifest.appShutdown=await stopOwned(app?.child);
    if (!successfulShutdown(manifest.appShutdown) || !successfulShutdown(manifest.generatorShutdown)) failure ||= new Error('Owned process did not exit normally with status zero.');
    await app?.log.close();
    try {await snapshotDatabase(config,manifest,'database-after-shutdown.json');} catch(error) {failure ||= error;manifest.snapshotFailed=true;}
    try {await monitor?.stop();} catch(error) {failure ||= error;manifest.monitorFailed=true;}
    try {manifest.versions={...manifest.versions,...await readJson(path.join(config.artifactRoot,'runtime-versions.json'))};} catch {}
    manifest.endedAt=new Date().toISOString();
    if (failure) {manifest.status='FAILED';manifest.failure ||= 'v2 lifecycle or shutdown failed; inspect protected run artifacts.';}
    await writeJson(path.join(config.artifactRoot,'manifest.json'),manifest);
    try {
      await runProcess(config.python,[path.join(ROOT,'load/v2_runner.py'),'--reconcile',config.artifactRoot,'--snapshot',path.join(config.artifactRoot,'database-after-shutdown.json')],{log:path.join(config.artifactRoot,'runner.log')});
    } catch(error) {failure ||= error;manifest.status='FAILED';manifest.reconciliationFailed=true;}
    await writeJson(path.join(config.artifactRoot,'manifest.json'),manifest);
    process.removeListener('SIGTERM',interrupt);process.removeListener('SIGINT',interrupt);
    await lock.close();await fs.rm(lockPath,{force:true});
  }
  if (failure) throw failure;
  return manifest;
}

async function run(config, args) {
  const manifest = await loadManifest(config, args);
  if (manifest.status !== 'PREPARED' || manifest.cleanedAt) throw new Error('Run requires a fresh prepared fixture; use a new run ID for every repetition.');
  return runV2(config,args,manifest);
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

module.exports = {main, run, runV2, captureBeforeRelease, runnerArguments, startOwnedApp, stopOwned};
