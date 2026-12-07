/** Gate scheduling on measurement validity, separately from application results. */
function requireQualification({report, quality, monitor}, kind = 'baseline') {
  if (![report, quality, monitor].every(value => value && value.measurementVersion === 2)
      || report.executionStatus !== 'DONE' || quality.executionStatus !== 'DONE'
      || report.evidenceComplete !== true || quality.evidenceComplete !== true
      || monitor.evidenceComplete !== true || report.monitor?.evidenceComplete !== true) {
    throw new Error('Execution or capture/monitoring evidence failed; automatic matrix stopped. Inspect final run artifacts.');
  }
  if (kind !== 'smoke' && (report.generatorQualified !== true || quality.generatorQualified !== true)) {
    throw new Error('Generator qualification failed; automatic matrix stopped. Retry in a new workspace after inspecting qualification evidence.');
  }
  // correctnessPassed, timeouts, delivery misses, and aggregate FAILED status
  // describe application results. They do not change generator qualification.
  return {executionStatus: report.executionStatus, evidenceComplete: true,
    generatorQualified: report.generatorQualified, correctnessPassed: report.correctnessPassed};
}

module.exports = {requireQualification};
