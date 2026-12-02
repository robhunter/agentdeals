import { test } from "node:test";
import assert from "node:assert/strict";
import { identifyPublicationChecks, latestMainTestsRun } from "../scripts/publication-check-lookup.js";

const head = "a".repeat(40);
const repository = "owner/repo";
const run = { id: 23, head_sha: head, path: ".github/workflows/tests.yml", head_branch: "main", status: "completed", conclusion: "failure" };
const check = { name: "suite " + "2/3", bucket: "fail", link: "https://github.com/owner/repo/actions/runs/23/job/45" };
const job = { id: 45, run_id: 23, head_sha: head, name: check.name, status: "completed", conclusion: "failure" };
function api(path: string) {
  if (path === "actions/jobs/45") return job;
  if (path === "actions/runs/23") return run;
  if (path === "actions/workflows/tests.yml/runs?branch=main&per_page=1") return { workflow_runs: [run] };
  throw new Error(path);
}

test("resolves the job and run belonging to the reviewed head", () => {
  assert.equal(identifyPublicationChecks([check], repository, head, api)[0].workflowPath, run.path);
  assert.equal(latestMainTestsRun(api), run);
});

test("a lookalike link cannot identify a workflow", () => {
  for (const link of ["https://github.com/other/repo/actions/runs/23/job/45", check.link + "?x=1", ""]) {
    assert.equal(identifyPublicationChecks([{ ...check, link }], repository, head, api)[0].workflowPath, null);
  }
});

test("mismatched job or run identities refuse", () => {
  for (const [path, altered] of [
    ["actions/jobs/45", { ...job, head_sha: "b".repeat(40) }],
    ["actions/jobs/45", { ...job, name: "test" }],
    ["actions/jobs/45", { ...job, run_id: 24 }],
    ["actions/jobs/45", { ...job, conclusion: "success" }],
    ["actions/jobs/45", { ...job, status: "in_progress" }],
    ["actions/runs/23", { ...run, head_sha: "b".repeat(40) }],
  ] as const) {
    assert.throws(() => identifyPublicationChecks([check], repository, head, (p: string) => p === path ? altered : api(p)));
  }
});

test("latest run stays pending when the newest run is in progress", () => {
  const pending = { ...run, status: "in_progress", conclusion: null };
  assert.equal(latestMainTestsRun(() => ({ workflow_runs: [pending] })), pending);
  assert.equal(latestMainTestsRun(() => ({ workflow_runs: [] })), undefined);
  assert.throws(() => latestMainTestsRun(() => ({ workflow_runs: [{ ...run, head_branch: "other" }] })));
});
