'use strict';

const EXPECTED_VARIANTS = ['baseline', 'combined', 'combined', 'baseline'];
const IDENTITY_KEYS = [
  'protocol', 'measurementVersion', 'profileHash', 'coreChecksum',
  'workloadChecksum', 'fixtureChecksum', 'toolchain', 'topology', 'policyHash',
];

function manifestOf(run) {
  const manifest = run && run.manifest ? run.manifest : run || {};
  const checksums = manifest.sourceChecksums || {};
  return {
    ...manifest,
    coreChecksum: manifest.coreChecksum ?? checksums.core,
    workloadChecksum: manifest.workloadChecksum ?? checksums.workload,
    fixtureChecksum: manifest.fixtureChecksum ?? checksums.fixture,
  };
}

function same(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function validateRuns(runs) {
  if (!Array.isArray(runs) || runs.length !== 4) throw new Error('comparison requires exactly four runs');
  const manifests = runs.map(manifestOf);
  for (let i = 0; i < manifests.length; i += 1) {
    const manifest = manifests[i];
    if (manifest.protocol !== 'comparison-v1') throw new Error('protocol mismatch: comparison-v1 required');
    if (manifest.measurementVersion !== 3) throw new Error('measurementVersion mismatch: 3 required');
    if (manifest.variant !== EXPECTED_VARIANTS[i]) throw new Error(`order mismatch at run ${i + 1}`);
    if (!manifest.runId) throw new Error(`run ${i + 1} is missing runId`);
    for (const key of IDENTITY_KEYS) {
      if (manifest[key] === undefined || manifest[key] === null) throw new Error(`missing ${key} evidence`);
    }
    if (i === 0) continue;
    const first = manifests[0];
    for (const key of IDENTITY_KEYS) {
      if (!same(manifest[key], first[key])) throw new Error(`${key} mismatch between runs`);
    }
  }
  return manifests;
}

function classify(attempt) {
  const status = String(attempt?.status || attempt?.outcome || attempt?.ackStatus || '').toLowerCase();
  const errorCode = String(attempt?.errorCode || '').toLowerCase();
  const statusAccepted = ['accepted', 'success', 'ok'].includes(status);
  if (statusAccepted && Number(attempt?.httpStatus || 0) !== 429) return 'accepted';
  if (Number(attempt?.httpStatus) === 429 || ['rate_limited', 'ratelimited', '429'].includes(errorCode)) return 'rateLimited';
  if (status === 'timeout' || status === 'timed_out') return 'timeout';
  if (['indeterminate', 'unresolved', 'pending'].includes(status) || ['connection_reset', 'connection_refused', 'transport_error', 'socket_error', 'unknown_ack'].includes(errorCode)) return 'unresolved';
  return 'other';
}

function summarizeRate(attempts) {
  const counts = { total: 0, accepted: 0, rateLimited: 0, timeout: 0, unresolved: 0, other: 0 };
  for (const attempt of Array.isArray(attempts) ? attempts : []) {
    counts.total += 1;
    counts[classify(attempt)] += 1;
  }
  return counts;
}

function compare(runs) {
  const manifests = validateRuns(runs);
  return {
    protocol: manifests[0].protocol,
    measurementVersion: manifests[0].measurementVersion,
    profileHash: manifests[0].profileHash,
    runs: runs.map((run, i) => ({ ...run, manifest: manifests[i] })),
    pairs: [
      { pairId: 'pair-1', baseline: runs[0], combined: runs[1] },
      { pairId: 'pair-2', baseline: runs[3], combined: runs[2] },
    ],
  };
}

module.exports = { compare, validateRuns, summarizeRate };
