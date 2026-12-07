const fs = require('node:fs/promises');
const path = require('node:path');
const {loadManifest, readJson, writeJson, successfulShutdown} = require('./helpers');

async function optionalJson(root, name) { try { return await readJson(path.join(root, name)); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } }

function buildV2Report(manifest, {phases,verification,socket,delivery,quality,monitor}, missingArtifacts) {
  const executionStatus=manifest.parameters ? (manifest.runCompleted && quality?.executionStatus === 'DONE' && successfulShutdown(manifest.appShutdown) && successfulShutdown(manifest.generatorShutdown) ? 'DONE' : 'FAILED') : 'NOT RUN';
  const evidenceComplete=Boolean(quality?.evidenceComplete && monitor?.evidenceComplete && missingArtifacts.length === 0 && !manifest.snapshotFailed && !manifest.monitorFailed);
  const correctnessPassed=quality?.correctnessPassed ?? verification?.correctnessPassed ?? false;
  const generatorQualified=quality?.generatorQualified ?? null;
  const valid=executionStatus === 'DONE' && evidenceComplete && correctnessPassed;
  const missingMetrics=[...(monitor?.unmeasured || []),'application event-loop lag','application pool wait','transaction retry attempts','lock acquisition latency','commit-to-publish latency','durable application drain'];
  return {measurementVersion:2,runId:manifest.runId,environment:manifest.environment,scenario:manifest.parameters?.scenario || null,users:manifest.parameters?.users || null,kind:manifest.parameters?.kind || null,smoke:manifest.parameters?.kind === 'smoke',status:executionStatus === 'NOT RUN' ? 'NOT RUN' : valid ? 'DONE' : 'FAILED',executionStatus,evidenceComplete,correctnessPassed,generatorQualified,valid,baseline:valid && manifest.parameters?.kind === 'baseline' && generatorQualified === true,seed:manifest.seed,fixtureChecksum:manifest.fixture?.checksum,phases,verification,quality,monitor,http:socket?.http || null,sends:socket?.byTransport || null,connections:socket?.connections || null,delivery,missingArtifacts,missingMetrics:[...new Set(missingMetrics)],shutdown:{app:manifest.appShutdown || null,generator:manifest.generatorShutdown || null},slo:'No performance SLO has been agreed. Application timeouts and delivery misses remain measured results; generator qualification is a separate gate.'};
}

async function reportV2(config,manifest) {
  const names={phases:'phase-times.json',verification:'verification.json',socket:'socket-summary.json',delivery:'delivery-summary.json',quality:'measurement-quality.json',monitor:'monitor-summary.json'};
  const artifacts=Object.fromEntries(await Promise.all(Object.entries(names).map(async([key,name])=>[key,await optionalJson(config.artifactRoot,name)])));
  const required=[...Object.values(names),'capture-manifest.json','pre-shutdown-quiescence.json','database-before-shutdown.json','database-after-shutdown.json','external-processes.jsonl','postgres-observations.jsonl','send-attempts.jsonl','delivery-samples.jsonl','locust-stats.csv','locust-history.csv','locust-failures.csv','locust-report.html','app.log','runner.log'];
  const missing=[];for(const name of required) try {await fs.access(path.join(config.artifactRoot,name));} catch {missing.push(name);}
  const result=buildV2Report(manifest,artifacts,missing);
  await writeJson(path.join(config.artifactRoot,'report.json'),result);
  const lines=[`# ${manifest.runId}`,'',`Status: **${result.status}**; kind: ${result.kind || 'not run'}.`,'',result.slo,'','| Group | Observed result |','| --- | --- |'];
  for (const key of ['executionStatus','evidenceComplete','correctnessPassed','generatorQualified','http','sends','connections','delivery','verification','monitor','missingArtifacts','missingMetrics','shutdown']) lines.push(`| ${key} | ${JSON.stringify(result[key]).replaceAll('|','\\|')} |`);
  lines.push('','Response deadline: 5 seconds; observation horizon: 30 seconds. Timely, late and unobserved delivery categories are disjoint. API RPS excludes socket commands and peer delivery. Percentiles use original run samples. Snapshot visibility and sampled quiescence do not prove commit latency or application drain.','');
  await fs.writeFile(path.join(config.artifactRoot,'report.md'),lines.join('\n'));return result;
}

async function report(config, args) {
  const manifest = await loadManifest(config, args);
  if (manifest.measurementVersion !== 2) throw new Error('Only measurement version 2 is supported.');
  return reportV2(config,manifest);
}

module.exports = {report, reportV2, buildV2Report};
