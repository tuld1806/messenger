'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { compare, summarizeRate } = require('./compare');

const CHARTS = [
  { id: 'normal_ack_p95_peer_delivery', title: 'Normal accepted ACK p95 and peer delivery' },
  { id: 'upload_body_bytes', title: 'Upload app and storage body bytes' },
  { id: 'spam_outcomes', title: 'Spam accepted, 429, timeout and other outcomes' },
];

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function loadRuns(index, root) {
  return (index.rows || []).map((row) => {
    const dir = path.isAbsolute(row.artifactDir) ? row.artifactDir : path.join(root, row.artifactDir);
    const run = { ...row };
    for (const file of ['manifest.json', 'summary.json', 'verification.json']) {
      const target = path.join(dir, file);
      if (fs.existsSync(target)) run[file.replace('.json', '')] = readJson(target);
    }
    return run;
  });
}

function buildReport(outputRoot) {
  const root = path.resolve(outputRoot);
  const index = readJson(path.join(root, 'index.json'));
  const runs = loadRuns(index, root);
  let comparison;
  let reason = null;
  try { comparison = compare(runs); } catch (error) { reason = error.message; }
  const report = {
    status: ['FAILED', 'FAIL'].includes(String(index.status).toUpperCase()) ? 'FAILED' : (reason || ['NOT RUN', 'NOT_RUN'].includes(String(index.status).toUpperCase()) ? 'NOT RUN' : 'VALID'),
    reason,
    protocol: index.protocol || 'comparison-v1',
    measurementVersion: index.measurementVersion || 3,
    profile: index.profile,
    profileHash: index.profileHash,
    commit: index.commit,
    sourceChecksums: index.sourceChecksums || {},
    toolchain: index.toolchain || {},
    topology: index.topology || {},
    timing: index.timing || {},
    runs: runs.map((run) => {
      const attempts = run.summary?.attempts || [];
      const spam = attempts.filter((item) => String(item.cohort || '').toLowerCase() === 'spam');
      return { runId: run.runId, variant: run.variant, status: run.status, spam: summarizeRate(spam) };
    }),
    pairs: comparison?.pairs || [],
    charts: CHARTS.map((chart) => ({ ...chart, series: [] })),
    evidence: { runCount: runs.length, indexStatus: index.status, failurePreserved: true },
  };
  fs.writeFileSync(path.join(root, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  return report;
}

module.exports = { buildReport, loadRuns, CHARTS };
