import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { comparePublicationTrees } from "../scripts/compare-publication-trees.js";

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

test("base suite runs in a detached worktree and is removed after comparison or refusal", () => {
  const cwd = mkdtempSync(join(tmpdir(), "publication-trees-test-"));
  try {
    git(cwd, "init", "-q");
    git(cwd, "config", "user.name", "Test");
    git(cwd, "config", "user.email", "test@example.com");
    mkdirSync(join(cwd, "data"));
    mkdirSync(join(cwd, "test"));
    writeFileSync(join(cwd, "package.json"), JSON.stringify({ name: "fixture", version: "1.0.0", scripts: { build: "node -e \"\"" } }));
    writeFileSync(join(cwd, "package-lock.json"), JSON.stringify({ name: "fixture", version: "1.0.0", lockfileVersion: 3, packages: { "": { name: "fixture", version: "1.0.0" } } }));
    writeFileSync(join(cwd, "test/example.test.js"), `const { test } = require("node:test"); const assert = require("node:assert/strict"); const value = require("node:fs").readFileSync("data/value", "utf8"); test("example", () => assert.deepEqual([value], []));`);
    writeFileSync(join(cwd, "data/value"), "same");
    git(cwd, "add", ".");
    git(cwd, "commit", "-qm", "base");
    const base = git(cwd, "rev-parse", "HEAD");
    writeFileSync(join(cwd, "data/other"), "candidate");
    git(cwd, "add", ".");
    git(cwd, "commit", "-qm", "candidate");
    const candidate = git(cwd, "rev-parse", "HEAD");
    const compare = (head = candidate) => comparePublicationTrees(cwd, base, head, process.env, ["test/example.test.js"]);
    assert.equal(compare().length, 1);
    assert.equal(git(cwd, "worktree", "list", "--porcelain").match(/^worktree /gm)?.length, 1);
    writeFileSync(join(cwd, "data/value"), "different");
    assert.throws(() => compare(), /expected clean commit/);
    git(cwd, "add", ".");
    git(cwd, "commit", "-qm", "changed failure");
    assert.throws(() => compare(git(cwd, "rev-parse", "HEAD")), /differs from base/);
    assert.equal(git(cwd, "worktree", "list", "--porcelain").match(/^worktree /gm)?.length, 1);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
