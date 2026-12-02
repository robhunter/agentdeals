import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

test("changed suite tooling publishes only after its own complete green test command", () => {
  const cwd = mkdtempSync(join(tmpdir(), "publication-tooling-test-"));
  try {
    git(cwd, "init", "-q");
    git(cwd, "config", "user.name", "Test");
    git(cwd, "config", "user.email", "test@example.com");
    writeFileSync(join(cwd, "package.json"), JSON.stringify({ scripts: { test: "node suite.cjs" } }));
    writeFileSync(join(cwd, "suite.cjs"), 'if (process.env.TEST_SHARD) process.exit(2);');
    git(cwd, "add", ".");
    git(cwd, "commit", "-qm", "base");
    const base = git(cwd, "rev-parse", "HEAD");
    writeFileSync(join(cwd, "suite.cjs"), 'if (process.env.TEST_SHARD) process.exit(2); process.stdout.write("complete suite\\n");');
    git(cwd, "add", ".");
    git(cwd, "commit", "-qm", "green suite");
    let candidate = git(cwd, "rev-parse", "HEAD");
    assert.deepEqual(comparePublicationTrees(cwd, base, candidate, { ...process.env, TEST_SHARD: "1/3" }), []);
    writeFileSync(join(cwd, "suite.cjs"), "process.exit(1);");
    git(cwd, "add", ".");
    git(cwd, "commit", "-qm", "failed suite");
    candidate = git(cwd, "rev-parse", "HEAD");
    assert.throws(() => comparePublicationTrees(cwd, base, candidate, process.env), /npm failed/);
    writeFileSync(join(cwd, "suite.cjs"), 'require("node:fs").writeFileSync("package.json", "changed");');
    git(cwd, "add", ".");
    git(cwd, "commit", "-qm", "suite changes tree");
    candidate = git(cwd, "rev-parse", "HEAD");
    assert.throws(() => comparePublicationTrees(cwd, base, candidate, process.env), /expected clean commit/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("complete suite comparison uses both committed trees and counts every base failure file", () => {
  const cwd = mkdtempSync(join(tmpdir(), "publication-complete-test-"));
  try {
    git(cwd, "init", "-q");
    git(cwd, "config", "user.name", "Test");
    git(cwd, "config", "user.email", "test@example.com");
    mkdirSync(join(cwd, "data"));
    mkdirSync(join(cwd, "test/nested"), { recursive: true });
    const original = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8"));
    const pkg = { name: "fixture", version: "1.0.0", scripts: { test: original.scripts.test, build: "node -e \"\"" } };
    writeFileSync(join(cwd, "package.json"), JSON.stringify(pkg));
    mkdirSync(join(cwd, "scripts"));
    for (const name of ["with-unchanged-data.js", "reject-tracked-data-writes.js", "local-test-fetch.js"]) {
      writeFileSync(join(cwd, "scripts", name), readFileSync(join(process.cwd(), "scripts", name)));
    }
    writeFileSync(join(cwd, "package-lock.json"), JSON.stringify({ name: "fixture", version: "1.0.0", lockfileVersion: 3, packages: { "": { name: "fixture", version: "1.0.0" } } }));
    for (let i = 0; i < 6; i++) {
      writeFileSync(join(cwd, `test/nested/${i}.test.ts`), `import { test } from "node:test"; import assert from "node:assert/strict"; import { readFileSync } from "node:fs"; const data = JSON.parse(readFileSync("data/state.json", "utf8")); test("case ${i}", () => { if (data.count > ${i}) assert.deepEqual([data.value], []); });`);
    }
    const state = (count: number, value: string) => writeFileSync(join(cwd, "data/state.json"), JSON.stringify({ count, value }));
    const commit = (message: string) => { git(cwd, "add", "."); git(cwd, "commit", "-qm", message); return git(cwd, "rev-parse", "HEAD"); };
    state(1, "same");
    const base = commit("base");
    writeFileSync(join(cwd, "data/other"), "candidate");
    let candidate = commit("candidate");
    assert.equal(comparePublicationTrees(cwd, base, candidate, process.env).length, 1);
    state(1, "changed");
    candidate = commit("changed value");
    assert.throws(() => comparePublicationTrees(cwd, base, candidate, process.env), /differs from base/);
    state(2, "same");
    candidate = commit("additional failure");
    assert.throws(() => comparePublicationTrees(cwd, base, candidate, process.env), /absent on base/);
    state(6, "same");
    const brokenBase = commit("six failures");
    state(1, "same");
    candidate = commit("one failure");
    assert.throws(() => comparePublicationTrees(cwd, brokenBase, candidate, process.env), /Base failed in 6 test files/);
    assert.equal(git(cwd, "worktree", "list", "--porcelain").match(/^worktree /gm)?.length, 1);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
