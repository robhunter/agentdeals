import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readPublicationChecks } from "../scripts/read-publication-checks.js";

const head = "a".repeat(40);
const path = ".github/workflows/tests.yml";
const run = { id: 23, head_sha: head, path, head_branch: "main", status: "completed", conclusion: "failure" };
const link = "https://github.com/owner/repo/actions/runs/23/job/45";
function api(endpoint: string) {
  if (endpoint === "actions/jobs/45") return { id: 45, run_id: 23, head_sha: head, name: "test", status: "completed", conclusion: "failure" };
  if (endpoint === "actions/runs/23") return run;
  if (endpoint === "actions/workflows/tests.yml/runs?branch=main&per_page=1") return { workflow_runs: [run] };
  throw new Error(endpoint);
}

test("failed gh checks can be compared while malformed, pending and unrelated failures refuse", () => {
  const dir = mkdtempSync(join(tmpdir(), "checks-cli-"));
  const originalPath = process.env.PATH;
  try {
    process.env.PATH = `${dir}:${originalPath}`;
    function execute(output: unknown, status: number) {
      writeFileSync(join(dir, "gh"), `#!/bin/sh\nprintf '%s' '${JSON.stringify(output)}'\nexit ${status}\n`, { mode: 0o755 });
      return readPublicationChecks("34", "owner/repo", head, api);
    }
    assert.deepEqual(execute([{ name: "test", bucket: "fail", link }], 1).excused, ["test"]);
    assert.throws(() => execute([{ name: "test", bucket: "pending", link }], 8));
    assert.throws(() => execute([{ name: "test", bucket: "fail", link }, { name: "records", bucket: "fail" }], 1));
    assert.throws(() => execute([{ name: "test", bucket: "pass", link }], 1));
    assert.deepEqual(execute([{ name: "test", bucket: "fail", link }], 0).excused, ["test"]);
    assert.throws(() => execute([{ name: "test", bucket: "pending", link }], 0));
    assert.throws(() => execute([{ name: "test", bucket: "fail", link }, { name: "records", bucket: "fail" }], 0));
    assert.throws(() => execute({ message: "API error" }, 1));
    assert.throws(() => execute([{ name: "test", bucket: "fail", link }], 2));
  } finally {
    process.env.PATH = originalPath;
    rmSync(dir, { recursive: true, force: true });
  }
});
