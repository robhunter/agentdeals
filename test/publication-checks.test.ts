import { test } from "node:test";
import assert from "node:assert/strict";
import { assessPublicationChecks } from "../scripts/publication-checks.js";

const workflowPath = ".github/workflows/tests.yml";
const red = { id: 123, status: "completed", conclusion: "failure", path: workflowPath, head_branch: "main" };
const checks = [
  { name: "test", bucket: "fail", workflowPath },
  { name: "suite " + "2/3", bucket: "fail", workflowPath },
  { name: "marked-conditions", bucket: "pass", workflowPath },
  { name: "records", bucket: "pass", workflowPath: ".github/workflows/records.yml" },
];

test("red main permits only the aggregate and regular shard failures", () => {
  assert.deepEqual(assessPublicationChecks(checks, red), ["test", "suite " + "2/3"]);
  for (const run of [undefined, { ...red, conclusion: "success" }, { ...red, status: "in_progress" },
    { ...red, path: ".github/workflows/other.yml" }, { ...red, head_branch: "other" }, { ...red, id: 0 }]) {
    assert.throws(() => assessPublicationChecks(checks, run));
  }
});

test("other failed or pending checks still refuse on red main", () => {
  for (const check of [
    { name: "marked-conditions", bucket: "fail", workflowPath },
    { name: "suite " + "2/3", bucket: "fail", workflowPath: ".github/workflows/other.yml" },
    { name: "test", bucket: "pending", workflowPath },
    { name: "suite " + "4/3", bucket: "fail", workflowPath },
  ]) assert.throws(() => assessPublicationChecks([...checks, check], red));
});

test("a passing aggregate is required even when no failure needs an exception", () => {
  assert.deepEqual(assessPublicationChecks([{ name: "test", bucket: "pass", workflowPath }], undefined), []);
  assert.throws(() => assessPublicationChecks([], red));
  assert.throws(() => assessPublicationChecks([{ name: "test", bucket: "pass", workflowPath: "other" }], red));
});
