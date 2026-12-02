const testsPath = ".github/workflows/tests.yml";

export function identifyPublicationChecks(checks, repository, head, api) {
  if (!Array.isArray(checks) || !/^[\w.-]+\/[\w.-]+$/.test(repository) || !/^[a-f0-9]{40}$/.test(head)) {
    throw new Error("Invalid publication check lookup input.");
  }
  const prefix = `https://github.com/${repository}/actions/runs/`;
  const runs = new Map();
  return checks.map((check) => {
    if (check.name !== "test" && !/^suite [1-3]\/3$/.test(check.name)) return { ...check, workflowPath: null };
    if (typeof check.link !== "string" || !check.link.startsWith(prefix)) return { ...check, workflowPath: null };
    const match = /^([1-9][0-9]*)\/job\/([1-9][0-9]*)$/.exec(check.link.slice(prefix.length));
    if (!match) return { ...check, workflowPath: null };
    const [, runId, jobId] = match;
    const job = api(`actions/jobs/${jobId}`);
    if (String(job.id) !== jobId || String(job.run_id) !== runId || job.head_sha !== head || job.name !== check.name) {
      throw new Error("Publication check job identity does not match the reviewed head.");
    }
    if ((check.bucket === "fail" && (job.status !== "completed" || job.conclusion !== "failure")) ||
        (check.bucket === "pass" && (job.status !== "completed" || job.conclusion !== "success"))) {
      throw new Error("Publication check job result changed during lookup.");
    }
    if (!runs.has(runId)) runs.set(runId, api(`actions/runs/${runId}`));
    const run = runs.get(runId);
    if (String(run.id) !== runId || run.head_sha !== head || typeof run.path !== "string") {
      throw new Error("Publication check run identity does not match the reviewed head.");
    }
    return { ...check, workflowPath: run.path };
  });
}

export function latestMainTestsRun(api) {
  const response = api("actions/workflows/tests.yml/runs?branch=main&per_page=1");
  if (!Array.isArray(response.workflow_runs) || response.workflow_runs.length !== 1) return undefined;
  const run = response.workflow_runs[0];
  if (run.path !== testsPath || run.head_branch !== "main" || !/^[1-9][0-9]*$/.test(String(run.id))) {
    throw new Error("Latest main Tests run identity is invalid.");
  }
  return run;
}
