const fs = require('node:fs/promises');
const path = require('node:path');
const {loadManifest, readJson, writeJson} = require('./helpers');

async function optionalJson(root, name) { try { return await readJson(path.join(root, name)); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } }

async function report(config, args) {
  const manifest = await loadManifest(config, args);
  const [phases, verification, socket, delivery] = await Promise.all(['phase-times.json', 'verification.json', 'socket-summary.json', 'delivery-summary.json'].map(name => optionalJson(config.artifactRoot, name)));
  const required = ['fixture-summary.json', 'phase-times.json', 'verification.json', 'socket-summary.json', 'delivery-summary.json', 'locust-stats.csv', 'locust-history.csv', 'locust-failures.csv', 'locust-report.html', 'delivery-samples.jsonl', 'send-attempts.jsonl', 'app.log', 'runner.log'];
  const missingArtifacts = [];
  for (const name of required) try { await fs.access(path.join(config.artifactRoot, name)); } catch { missingArtifacts.push(name); }
  const missingMetrics = [...(socket?.missingMetrics || [])];
  try { await fs.access(path.join(config.artifactRoot, 'resources.csv')); } catch { missingMetrics.push('load generator CPU/RSS (resources.csv missing)'); }
  let supplementalResources = null;
  try { await fs.access(path.join(config.artifactRoot, 'app-db-resources.csv')); supplementalResources = 'app-db-resources.csv supplies Docker CPU/cgroup memory and database connections/size; cgroup memory is not process RSS.'; }
  catch { missingMetrics.push('supplemental app/PostgreSQL CPU, memory, connections and database size (app-db-resources.csv missing)'); }
  missingMetrics.push('app and PostgreSQL process RSS', 'upload file bytes', 'event-loop lag', 'transaction retry/deadlock counters (inspect application and PostgreSQL logs)');
  const ran = Boolean(manifest.parameters && phases);
  const valid = Boolean(ran && manifest.runCompleted && phases.valid && phases.status === 'DONE' && phases.readyUsers === manifest.parameters.users && phases.requestedUsers === manifest.parameters.users && phases.measurementSeconds >= manifest.parameters.measureSeconds && verification?.valid && socket && delivery && delivery.registryOverflow === 0 && missingArtifacts.length === 0);
  const result = {runId: config.runId, environment: manifest.environment, scenario: manifest.parameters?.scenario || null, users: manifest.parameters?.users || null, repetition: Number(config.runId.match(/(?:-|_)r([123])$/)?.[1] || 1), smoke: Boolean(manifest.parameters?.smoke), status: !ran ? 'NOT RUN' : valid ? 'DONE' : 'FAILED', valid, baseline: valid && !manifest.parameters?.smoke && phases.measurementSeconds >= 180, seed: manifest.seed, fixtureChecksum: manifest.fixture?.checksum, phases, verification, http: socket?.http || null, sends: socket?.byTransport || null, connections: socket?.connections || null, delivery, missingArtifacts, missingMetrics: [...new Set(missingMetrics)], supplementalResources, slo: 'No performance SLO has been agreed; DONE records execution and verification, not a performance target.'};
  await writeJson(path.join(config.artifactRoot, 'report.json'), result);
  const lines = [`# ${config.runId}`, '', `Status: **${result.status}**${result.smoke ? ' (SMOKE; excluded from baseline)' : ''}`, '', `Environment: ${result.environment}; scenario: ${result.scenario || 'not run'}; users: ${result.users || 'not run'}; seed: ${result.seed}.`, '', result.slo, '', '| Group | Observed result |', '| --- | --- |'];
  const add = (name, value) => lines.push(`| ${name} | ${JSON.stringify(value).replaceAll('|', '\\|')} |`);
  add('HTTP', result.http); add('Send metrics by transport', result.sends); add('Delivery metrics', result.delivery); add('Connections', result.connections); add('Verification', result.verification); add('Missing artifacts', missingArtifacts); add('Missing metrics', missingMetrics);
  lines.push('', 'Percentiles describe this run only. API RPS excludes socket commands and peer delivery samples. Indeterminate sends remain indeterminate after verification.', '');
  await fs.writeFile(path.join(config.artifactRoot, 'report.md'), lines.join('\n'));
  return result;
}

module.exports = {report};
