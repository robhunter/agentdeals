import { comparePublicationFailures } from "./compare-publication-failures.js";

export function validatePublicationSuiteRun(label, run) {
  const status = run?.guard;
  if (!status || status.version !== 1 || status.clean !== true || status.signal !== null ||
      !Number.isInteger(status.childStatus) || ![0, 1].includes(status.childStatus) ||
      run.exitStatus !== status.childStatus) {
    throw new Error(`${label} suite or tracked-data guard did not finish safely.`);
  }
  const report = run.report;
  if (!report || report.version !== 1 || report.complete !== true || !Array.isArray(report.failures) ||
      (status.childStatus === 0) !== (report.failures.length === 0)) {
    throw new Error(`${label} suite result and failure report disagree.`);
  }
}

export function comparePublicationSuiteResults(candidate, base, options) {
  validatePublicationSuiteRun("Candidate", candidate);
  if (candidate.guard.childStatus === 0) return [];
  validatePublicationSuiteRun("Base", base);
  return comparePublicationFailures(candidate.report, base.report, options);
}
