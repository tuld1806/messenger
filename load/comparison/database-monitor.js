'use strict';

const fs = require('fs');

/**
 * Append caller-provided database pool metrics.  The monitor never connects
 * to an arbitrary database and reports missing metrics as incomplete.
 */
function recordDatabaseMetric(output, metric) {
  if (!output || typeof output !== 'string') throw new TypeError('output path required');
  if (!metric || typeof metric !== 'object') throw new TypeError('metric object required');
  const row = { sampledAt: Date.now() / 1000, complete: true, ...metric };
  fs.appendFileSync(output, `${JSON.stringify(row)}\n`, 'utf8');
  return row;
}

function summarizeDatabaseMetrics(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return { complete: false, reason: 'missing database metrics' };
  return { complete: rows.every((row) => row && row.complete === true), samples: rows.length,
    poolWaitMs: rows.map((row) => row.poolWaitMs).filter((value) => Number.isFinite(value)) };
}

module.exports = { recordDatabaseMetric, summarizeDatabaseMetrics };
