'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { buildReport } = require('./report');

const VARIANTS = ['baseline', 'combined', 'combined', 'baseline'];

function option(argv, name, fallback = undefined) {
  const at = argv.indexOf(name);
  return at >= 0 && at + 1 < argv.length ? argv[at + 1] : fallback;
}
function outputPath(argv) { return path.resolve(option(argv, '--output', 'comparison-output')); }
function buildSequence(prefix = 'comparison') {
  return VARIANTS.map((variant, index) => ({ runNumber: index + 1, variant, runId: `${prefix}-${index + 1}`, pairId: index < 2 ? 'pair-1' : 'pair-2', status: 'NOT RUN' }));
}
function runSequence(config = {}, runFn = null) {
  const rows = buildSequence(config.runPrefix || 'comparison');
  if (typeof runFn !== 'function') return { runs: rows, status: 'NOT RUN' };
  for (let index = 0; index < rows.length; index += 1) {
    try { const result = runFn({ ...rows[index] }) || {}; rows[index] = { ...rows[index], ...result, status: result.status || 'DONE' }; }
    catch (error) { rows[index] = { ...rows[index], status: 'FAILED', reason: `${error.name}: ${error.message}` }; break; }
  }
  const failed = rows.some((row) => row.status === 'FAILED');
  return { runs: rows, status: failed ? 'FAILED' : rows.every((row) => row.status === 'DONE') ? 'DONE' : 'NOT RUN' };
}
function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function writeJson(file, value) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`); }
function loadProfile(argv) {
  const profile = readJson(path.resolve(option(argv, '--profile', path.join(__dirname, 'profiles.json'))));
  if (!profile || profile.id !== 'chat-upload-spam-short') throw new Error('invalid comparison profile');
  return profile;
}
function profileHash(profile) { return crypto.createHash('sha256').update(JSON.stringify(profile)).digest('hex'); }
function prepare(argv) {
  const root = outputPath(argv); const profile = loadProfile(argv); const sequence = buildSequence(option(argv, '--prefix', 'comparison'));
  fs.mkdirSync(root, { recursive: true }); writeJson(path.join(root, 'profile.json'), profile); writeJson(path.join(root, 'sequence.json'), { protocol: 'comparison-v1', measurementVersion: 3, runs: sequence });
  writeJson(path.join(root, 'index.json'), { protocol: 'comparison-v1', measurementVersion: 3, profile: profile.id, profileHash: profileHash(profile), status: 'NOT RUN', reason: null, rows: sequence.map((row) => ({ ...row, artifactDir: path.join('runs', row.runId) })) });
  return { status: 'NOT RUN', output: root, runs: sequence };
}
function requireRuntime(argv) {
  const runtimeFile = option(argv, '--runtime'); if (!runtimeFile) throw new Error('run requires --runtime <private runtime JSON>');
  const file = path.resolve(runtimeFile); if (!fs.existsSync(file)) throw new Error(`runtime file not found: ${file}`);
  const runtime = readJson(file); if (!runtime || typeof runtime !== 'object' || Array.isArray(runtime)) throw new Error('runtime must be a JSON object'); return { file, runtime };
}
function runOne(argv) {
  const root = outputPath(argv); const { runtime } = requireRuntime(argv); const variant = option(argv, '--variant');
  if (!VARIANTS.includes(variant)) throw new Error('--variant must be baseline or combined');
  const indexFile = path.join(root, 'index.json'); if (!fs.existsSync(indexFile)) throw new Error('prepare must run before run');
  const index = readJson(indexFile); const row = index.rows.find((item) => item.variant === variant && item.status === 'NOT RUN');
  if (!row) throw new Error(`no NOT RUN ${variant} row remains`);
  if (index.rows.slice(0, row.runNumber - 1).some((item) => !['DONE', 'VALID'].includes(item.status))) throw new Error('sequence is fail-stop: earlier run is not complete');
  const artifact = path.resolve(root, row.artifactDir); fs.mkdirSync(artifact, { recursive: true }); const profile = loadProfile(argv);
  const script = ['import json,sys', 'from load.comparison.runner import run_measurement', 'runtime=json.load(open(sys.argv[1], encoding="utf-8"))', 'profile=json.load(open(sys.argv[2], encoding="utf-8"))', 'runtime["variant"]=sys.argv[4]', 'result=run_measurement(runtime, profile, sys.argv[3])', 'print(json.dumps(result))'].join(';');
  const runtimeFile = path.join(artifact, '.runtime.private.json'); const profileFile = path.join(artifact, '.profile.private.json'); writeJson(runtimeFile, runtime); writeJson(profileFile, profile);
  const child = spawnSync(option(argv, '--python', process.env.PYTHON || 'python3'), ['-c', script, runtimeFile, profileFile, artifact, variant], { encoding: 'utf8' }); fs.rmSync(runtimeFile, { force: true }); fs.rmSync(profileFile, { force: true });
  if (child.error || child.status !== 0) { row.status = 'FAILED'; row.reason = child.error ? child.error.message : String(child.stderr || '').trim() || `python exited ${child.status}`; }
  else { let result; try { result = JSON.parse(String(child.stdout).trim().split('\n').pop()); } catch { result = {}; } row.status = result.status || 'INCOMPLETE'; row.reason = result.reason || null; }
  writeJson(indexFile, index); return { status: row.status, runId: row.runId, reason: row.reason };
}
function report(argv) { const root = outputPath(argv); if (!fs.existsSync(path.join(root, 'index.json'))) throw new Error('report requires prepared index.json'); const value = buildReport(root); return { status: value.status, report: path.join(root, 'report.json') }; }
function cleanup(argv) {
  const root = outputPath(argv); const indexFile = path.join(root, 'index.json'); if (!fs.existsSync(indexFile)) return { status: 'CLEAN', output: root }; const index = readJson(indexFile);
  for (const row of index.rows || []) { const artifact = path.resolve(root, row.artifactDir); if (artifact === root || !artifact.startsWith(`${root}${path.sep}`)) throw new Error('refusing cleanup outside output root'); fs.rmSync(artifact, { recursive: true, force: true }); row.status = 'NOT RUN'; row.reason = 'cleaned'; }
  index.status = 'NOT RUN'; index.reason = 'cleaned'; writeJson(indexFile, index); for (const file of ['report.json', 'report.html']) fs.rmSync(path.join(root, file), { force: true }); return { status: 'CLEAN', output: root };
}
function main(argv = process.argv.slice(2)) {
  const command = argv[0] || 'prepare'; let result;
  if (command === 'prepare') result = prepare(argv); else if (command === 'run') result = runOne(argv); else if (command === 'report') result = report(argv); else if (command === 'cleanup') result = cleanup(argv); else if (command === 'sequence') result = runSequence({ runPrefix: option(argv, '--prefix', 'comparison') });
  else if (command === 'verify') { const sequence = readJson(path.join(outputPath(argv), 'sequence.json')); const valid = Array.isArray(sequence.runs) && sequence.runs.length === 4 && sequence.runs.map((row) => row.variant).join(',') === VARIANTS.join(','); result = { status: valid ? 'PASS' : 'FAIL' }; }
  else throw new Error(`unknown comparison command: ${command}`);
  process.stdout.write(`${JSON.stringify(result)}\n`); return result.status === 'FAILED' || result.status === 'FAIL' ? 1 : 0;
}
if (require.main === module) { try { process.exitCode = main(); } catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 2; } }
module.exports = { main, prepare, runOne, report, cleanup, buildSequence, runSequence };
