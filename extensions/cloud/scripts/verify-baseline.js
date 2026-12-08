const {
  readFileSync
} = require('node:fs');
const {
  resolve
} = require('node:path');
const {
  createHash
} = require('node:crypto');
const manifest = require('../baseline-manifest.json');
const root = resolve(__dirname, '../../..');
const changed = [];
for (const [name, expected] of Object.entries(manifest.sha256)) {
  try {
    if (createHash('sha256').update(readFileSync(resolve(root, name))).digest('hex') !== expected) changed.push(name);
  } catch {
    changed.push(name);
  }
}
if (changed.length) {
  console.error('BASELINE_CHANGED', changed);
  process.exitCode = 1;
} else console.log(`Baseline unchanged: ${Object.keys(manifest.sha256).length} files match ${manifest.gitCommit}.`);
