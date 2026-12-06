#!/usr/bin/env node
const path = require('node:path');
const fs = require('node:fs/promises');
const {spawn} = require('node:child_process');
const {startResourceSampler} = require('./resources');

function options(argv) {
  const result = {seed: '20261206', smoke: false};
  const seen = new Set();
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (seen.has(key)) throw new Error('Duplicate matrix argument.');
    seen.add(key);
    if (key === '--smoke' && !result.smoke) { result.smoke = true; continue; }
    if (!['--environment', '--seed', '--matrix-id'].includes(key) || !argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error('Invalid matrix arguments.');
    const name = key.slice(2);
    result[name] = argv[++i];
  }
  if (!['local', 'kaggle'].includes(result.environment)) throw new Error('--environment local|kaggle is required.');
  if (!/^\d+$/.test(result.seed) || Number(result.seed) > 4294967295) throw new Error('Invalid --seed.');
  result['matrix-id'] ||= new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{0,20}$/.test(result['matrix-id'])) throw new Error('--matrix-id must be 1..21 lowercase letters/digits/hyphens/underscores.');
  return result;
}

function command(action, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(__dirname, 'cli.js'), action, ...args], {stdio: 'inherit', env: process.env});
    const stop = () => child.kill('SIGTERM');
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    child.once('error', reject);
    child.once('close', code => {
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
      code === 0 ? resolve() : reject(new Error(`${action} failed (${code}).`));
    });
  });
}

async function main(argv = process.argv.slice(2)) {
  const args = options(argv), results = [];
  if (!process.env.LOAD_ARTIFACT_ROOT || !path.isAbsolute(process.env.LOAD_ARTIFACT_ROOT)) throw new Error('Export explicit absolute LOAD_ARTIFACT_ROOT.');
  const filename = path.join(process.env.LOAD_ARTIFACT_ROOT, `matrix-${args['matrix-id']}.json`);
  await fs.mkdir(process.env.LOAD_ARTIFACT_ROOT, {recursive: true});
  // Exclusive creation prevents a rerun from silently overwriting evidence.
  const handle = await fs.open(filename, 'wx');
  await handle.close();
  const persist = () => fs.writeFile(filename, JSON.stringify({matrixId: args['matrix-id'], environment: args.environment, seed: Number(args.seed), smoke: args.smoke, results}, null, 2) + '\n');
  for (const scenario of ['read-api', 'shared-rooms-chat', 'hot-room-chat']) {
    for (const users of args.smoke ? [3] : [50, 100]) {
      for (let repetition = 1; repetition <= (args.smoke ? 1 : 3); repetition++) {
        const runId = `${args.environment}-${args['matrix-id']}-${scenario}-${users}-r${repetition}`;
        results.push({runId, scenario, users, repetition, status: 'NOT RUN'});
      }
    }
  }
  await persist();
  for (const row of results) {
    const common = ['--environment', args.environment, '--run-id', row.runId];
    let prepared = false, stopSampler;
    console.log(`[matrix] ${row.runId}: prepare`);
    try {
      await command('prepare', [...common, '--seed', args.seed]);
      prepared = true;
      const output = path.join(process.env.LOAD_ARTIFACT_ROOT, row.runId);
      const {projectName: project} = JSON.parse(await fs.readFile(path.join(output, 'manifest.json'), 'utf8'));
      stopSampler = startResourceSampler(output, {project: args.environment === 'local' ? project : null, databaseUrl: process.env.LOAD_DATABASE_URL});
      await command('run', [...common, '--scenario', row.scenario, '--users', String(row.users), '--spawn-rate', '5',
        '--warmup-seconds', args.smoke ? '2' : '60', '--measure-seconds', args.smoke ? '5' : '180',
        '--drain-seconds', args.smoke ? '5' : '10', '--timeout-seconds', '5', ...(args.smoke ? ['--smoke'] : [])]);
      await stopSampler(); stopSampler = null;
      await command('verify', common);
      await command('report', common);
      row.status = 'DONE';
      console.log(`[matrix] ${row.runId}: DONE`);
    } catch (error) {
      row.status = 'FAILED';
      row.reason = error.message;
      if (prepared) await command('report', common).catch(() => {});
      throw error;
    } finally {
      await stopSampler?.();
      const manifestExists = await fs.access(path.join(process.env.LOAD_ARTIFACT_ROOT, row.runId, 'manifest.json')).then(() => true, () => false);
      if (prepared || manifestExists) {
        try { await command('cleanup', common); }
        catch (error) { row.status = 'FAILED'; row.cleanupError = error.message; }
      }
      await persist();
    }
    if (row.status === 'FAILED') throw new Error(`Cleanup failed for ${row.runId}.`);
  }
  return results;
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = {options, main};
