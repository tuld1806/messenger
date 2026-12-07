const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {parseArgs, fixtureForSeed} = require('../scripts/helpers');
const {runnerArguments, captureBeforeRelease} = require('../scripts/cli');
const {snapshotEvidence} = require('../scripts/verify');
const {buildV2Report} = require('../scripts/report');
const base = ['--environment','kaggle','--run-id','test-v2','--measurement-version','2'];
test('v2 calibration defaults are fixed and do not require v1 drain', () => {
 const args = parseArgs('run', [...base, '--kind','calibration']);
 assert.equal(args.users,100); assert.equal(args.scenario,'hot-room-chat');
 assert.equal(args.workers,2); assert.equal(args['timeout-seconds'],5); assert.equal(args['observation-seconds'],30);
 assert.equal(args['warmup-seconds'],15); assert.equal(args['measure-seconds'],30);
 const argv=runnerArguments(args,'private.json','out');
 assert.ok(argv.includes('--managed-lifecycle')); assert.ok(!argv.includes('--drain-seconds'));
});
test('v2 requires three smoke users, exactly two workers and fixed horizons', () => {
 for (const extra of [['--users','2'],['--workers','1'],['--timeout-seconds','6'],['--observation-seconds','29']]) {
  assert.throws(()=>parseArgs('run',[...base,'--kind','smoke','--scenario','read-api',...extra]));
 }
});
test('prepare and run default to the sole two-worker measurement contract', () => {
 const prepare=parseArgs('prepare',['--environment','kaggle','--run-id','fresh','--seed','1']);
 const args=parseArgs('run',['--environment','kaggle','--run-id','fresh','--kind','calibration']);
 assert.equal(prepare['measurement-version'],2);assert.equal(args['measurement-version'],2);
 assert.equal(args.workers,2);assert.equal(args['timeout-seconds'],5);assert.equal(args['observation-seconds'],30);
 const forwarded=runnerArguments(args,'r','o');assert.ok(forwarded.includes('--managed-lifecycle'));
 assert.ok(forwarded.includes('--workers'));assert.ok(!forwarded.includes('--drain-seconds'));
});
test('removed measurement versions and drain/smoke flags are rejected', () => {
 for (const action of ['prepare','run']) {
  const args=['--environment','kaggle','--run-id','fresh',...(action === 'prepare' ? ['--seed','1'] : ['--kind','calibration'])];
  assert.throws(()=>parseArgs(action,[...args,'--measurement-version','1']),/measurement-version/);
 }
 for(const extra of [['--drain-seconds','10'],['--smoke']]) assert.throws(()=>parseArgs('run',['--environment','kaggle','--run-id','fresh','--kind','calibration',...extra]));
});
test('the verifier exports only snapshot and offline verification APIs',()=>{
 const api=require('../scripts/verify');assert.equal(api.verifyEvidence,undefined);
 assert.equal(typeof api.verify,'function');assert.equal(typeof api.snapshotEvidence,'function');assert.equal(typeof api.snapshotDatabase,'function');
});
test('snapshot validates fixture and only exports added rows', () => {
 const fixture=fixtureForSeed(4); const added={id:'new',senderId:fixture.users[0].id,roomId:fixture.rooms[10].id,content:'new',sentAt:1n};
 const snapshot=snapshotEvidence(fixture,{messages:[...fixture.messages,added],users:fixture.users,rooms:fixture.rooms,memberships:fixture.memberships,sessions:100,credentials:100},'a'.repeat(32),10);
 assert.equal(snapshot.fixtureValid,true); assert.deepEqual(snapshot.messages,[{...added,sentAt:'1'}]);
 const bad=snapshotEvidence(fixture,{messages:[],users:fixture.users,rooms:fixture.rooms,memberships:fixture.memberships,sessions:99,credentials:100},'a'.repeat(32),10);
 assert.equal(bad.fixtureValid,false); assert.ok(bad.errors.length);
});
test('managed barrier snapshots and samples quiescence before releasing receivers', async () => {
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'load-v2-barrier-')); const order=[];
 try {
  await fs.writeFile(path.join(root,'capture-manifest.json'),JSON.stringify({runNonce:'nonce'}));
  await fs.writeFile(path.join(root,'capture-ready.json'),JSON.stringify({runNonce:'nonce'}));
  await captureBeforeRelease(root,Promise.resolve(),{snapshot:async()=>{order.push('snapshot');},quiescence:async()=>{order.push('quiet');return {quiet:true};}});
  assert.deepEqual(order,['snapshot','quiet']);
  assert.equal(JSON.parse(await fs.readFile(path.join(root,'release-workers.json'))).runNonce,'nonce');
 } finally {await fs.rm(root,{recursive:true,force:true});}
});
test('v2 reports independent evidence, correctness and qualification without registryOverflow', () => {
 const manifest={measurementVersion:2,runId:'v2',environment:'kaggle',parameters:{kind:'calibration',users:100,scenario:'hot-room-chat'},runCompleted:true,appShutdown:{forced:false,exitCode:0,signal:null},generatorShutdown:{forced:false,exitCode:0,signal:null}};
 const artifacts={phases:{status:'DONE'},verification:{valid:true},socket:{http:{},byTransport:{}},delivery:{expected:20,unobserved:2},quality:{executionStatus:'DONE',evidenceComplete:true,correctnessPassed:true,generatorQualified:false},monitor:{evidenceComplete:true,missingMetrics:[]}};
 const result=buildV2Report(manifest,artifacts,[]);
 assert.equal(result.executionStatus,'DONE'); assert.equal(result.evidenceComplete,true); assert.equal(result.correctnessPassed,true); assert.equal(result.generatorQualified,false); assert.equal(result.baseline,false);
 assert.ok(!result.missingMetrics.some(s=>s.includes('resources.csv')));
 const missing=buildV2Report(manifest,artifacts,['external-processes.jsonl']); assert.equal(missing.evidenceComplete,false);
});
test('managed barrier refuses an incorrect nonce without releasing workers', async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'load-v2-nonce-'));
 try {
  await fs.writeFile(path.join(root,'capture-manifest.json'),JSON.stringify({runNonce:'owned'}));
  await fs.writeFile(path.join(root,'capture-ready.json'),JSON.stringify({runNonce:'stale'}));
  await assert.rejects(captureBeforeRelease(root,Promise.resolve(),{snapshot:async()=>assert.fail('must not snapshot'),quiescence:async()=>assert.fail('must not sample')}),/nonce mismatch/);
  await assert.rejects(fs.access(path.join(root,'release-workers.json')));
 } finally {await fs.rm(root,{recursive:true,force:true});}
});
test('managed barrier preserves runner failure instead of waiting for the full timeout', async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'load-v2-failed-'));
 try {await assert.rejects(captureBeforeRelease(root,Promise.reject(new Error('worker failed')),{snapshot:async()=>{},quiescence:async()=>{},timeoutMs:500}),/worker failed/);}
 finally {await fs.rm(root,{recursive:true,force:true});}
});
test('v2 application delivery misses do not rewrite qualification or execution status',()=>{
 const manifest={runId:'timeouts',parameters:{kind:'baseline'},runCompleted:true,appShutdown:{forced:false,exitCode:0,signal:null},generatorShutdown:{forced:false,exitCode:0,signal:null}};
 const artifacts={quality:{executionStatus:'DONE',evidenceComplete:true,correctnessPassed:true,generatorQualified:true},monitor:{evidenceComplete:true},delivery:{expected:10,timely:0,late:0,unobserved:10}};
 const result=buildV2Report(manifest,artifacts,[]);
 assert.equal(result.executionStatus,'DONE');assert.equal(result.generatorQualified,true);assert.equal(result.delivery.unobserved,10);assert.equal(result.status,'DONE');
 manifest.appShutdown={forced:true};const forced=buildV2Report(manifest,artifacts,[]);assert.equal(forced.executionStatus,'FAILED');assert.equal(forced.evidenceComplete,true);
});
test('v2 verification reuses the immutable shutdown snapshot without reopening live DB', async()=>{
 const {verify}=require('../scripts/verify');
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'load-v2-verify-'));
 const config={artifactRoot:root,uploadRoot:path.join(root,'uploads'),runId:'v2-verify',targetHash:'owned',projectName:'owned',python:'/bin/true',databaseUrl:'invalid'};
 const manifest={...config,measurementVersion:2,status:'RAN',seed:1};
 try {
  await fs.writeFile(path.join(root,'manifest.json'),JSON.stringify(manifest));
  await fs.writeFile(path.join(root,'database-after-shutdown.json'),JSON.stringify({snapshotAt:42,fixtureValid:true,messages:[]}));
  await fs.writeFile(path.join(root,'verification.json'),JSON.stringify({valid:true,correctnessPassed:true}));
  const result=await verify(config,{});
  assert.equal(result.valid,true);
  assert.equal(JSON.parse(await fs.readFile(path.join(root,'database-after-shutdown.json'))).snapshotAt,42);
 } finally {await fs.rm(root,{recursive:true,force:true});}
});
test('stopOwned preserves already-exited process exit codes and signals',async()=>{
 const {spawn}=require('node:child_process');const {once}=require('node:events');const {stopOwned}=require('../scripts/cli');
 const child=spawn(process.execPath,['-e','process.exit(3)']);await once(child,'close');
 assert.deepEqual(await stopOwned(child),{forced:false,exitCode:3,signal:null});
 const signaled=spawn(process.execPath,['-e','setInterval(()=>{},100)']);const closed=once(signaled,'close');signaled.kill('SIGTERM');await closed;
 assert.deepEqual(await stopOwned(signaled),{forced:false,exitCode:null,signal:'SIGTERM'});
});
test('a real SIGTERM handler exiting nonzero cannot qualify as successful app shutdown',async()=>{
 const {spawn}=require('node:child_process');const {once}=require('node:events');const {stopOwned}=require('../scripts/cli');
 const child=spawn(process.execPath,['-e',"const timer=setInterval(()=>{},100);process.once('SIGTERM',()=>{clearInterval(timer);process.exitCode=1});process.stdout.write('ready');"]);
 try {
  await once(child.stdout,'data');const shutdown=await stopOwned(child);
  assert.deepEqual(shutdown,{forced:false,exitCode:1,signal:null});
  const manifest={parameters:{kind:'baseline'},runCompleted:true,appShutdown:shutdown,generatorShutdown:{forced:false,exitCode:0,signal:null}};
  const artifacts={quality:{executionStatus:'DONE',evidenceComplete:true,correctnessPassed:true,generatorQualified:true},monitor:{evidenceComplete:true}};
  const result=buildV2Report(manifest,artifacts,[]);assert.equal(result.executionStatus,'FAILED');assert.equal(result.baseline,false);
 } finally {if(child.exitCode === null && child.signalCode === null)child.kill('SIGKILL');}
});
test('v2 report requires normal zero exits from both owned app and generator',()=>{
 const success={forced:false,exitCode:0,signal:null};
 const artifacts={quality:{executionStatus:'DONE',evidenceComplete:true,correctnessPassed:true,generatorQualified:true},monitor:{evidenceComplete:true}};
 for(const failed of [undefined,{forced:false,exitCode:1,signal:null},{forced:false,exitCode:null,signal:'SIGTERM'},{forced:true,exitCode:0,signal:null}]) {
  for(const component of ['appShutdown','generatorShutdown']) {
   const manifest={parameters:{kind:'baseline'},runCompleted:true,appShutdown:success,generatorShutdown:success,[component]:failed};
   const result=buildV2Report(manifest,artifacts,[]);assert.equal(result.executionStatus,'FAILED');assert.equal(result.baseline,false);
  }
 }
});
test('offline verification refuses old manifests instead of interpreting their evidence',async()=>{
 const {verify}=require('../scripts/verify');const root=await fs.mkdtemp(path.join(os.tmpdir(),'load-old-verify-'));
 const config={artifactRoot:root,uploadRoot:path.join(root,'uploads'),runId:'old',targetHash:'owned',projectName:'owned',python:'/bin/true',databaseUrl:'invalid'};
 try {
  await fs.writeFile(path.join(root,'manifest.json'),JSON.stringify({...config,measurementVersion:1,status:'RAN'}));
  await assert.rejects(verify(config,{}),/measurement version 2/i);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
