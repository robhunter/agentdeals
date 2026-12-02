import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runPublicationSuite } from "../scripts/run-publication-suite.js";
import { comparePublicationSuiteResults } from "../scripts/publication-suite-result.js";

function fixture(source: string) {
  const cwd = mkdtempSync(join(tmpdir(), "publication-run-test-"));
  mkdirSync(join(cwd, "test"));
  mkdirSync(join(cwd, "data"));
  writeFileSync(join(cwd, "data/value.txt"), "original");
  writeFileSync(join(cwd, "test/example.test.js"), source);
  assert.equal(spawnSync("git", ["init", "-q"], { cwd }).status, 0);
  assert.equal(spawnSync("git", ["add", "data/value.txt"], { cwd }).status, 0);
  return cwd;
}

const failing = `const { test } = require("node:test"); const assert = require("node:assert/strict"); test("failure", () => assert.equal(1, 2, "fixed"));`;

test("full runner compares the same failure from separate trees", () => {
  const candidate = fixture(failing);
  const base = fixture(failing);
  try {
    const env = { ...process.env, TEST_SHARD: "1/3" };
    const a = runPublicationSuite(candidate, env, ["test/example.test.js"]);
    const b = runPublicationSuite(base, env, ["test/example.test.js"]);
    assert.equal(comparePublicationSuiteResults(a, b).length, 1);
  } finally {
    rmSync(candidate, { recursive: true, force: true });
    rmSync(base, { recursive: true, force: true });
  }
});

test("full runner refuses a caught tracked-data write even when the test passes", () => {
  const cwd = fixture(`const { test } = require("node:test"); const { writeFileSync } = require("node:fs"); test("write", () => { try { writeFileSync("data/value.txt", "changed"); } catch {} });`);
  try {
    const result = runPublicationSuite(cwd, process.env, ["test/example.test.js"]);
    assert.equal(result.guard.clean, false);
    assert.throws(() => comparePublicationSuiteResults(result, undefined), /safely/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("full runner distinguishes a changed failure and accepts a passing suite", () => {
  const base = fixture(failing);
  const candidate = fixture(failing.replace("1, 2", "1, 3"));
  const passing = fixture(`const { test } = require("node:test"); test("works", () => {});`);
  try {
    const run = (cwd: string) => runPublicationSuite(cwd, process.env, ["test/example.test.js"]);
    assert.throws(() => comparePublicationSuiteResults(run(candidate), run(base)), /differs from base/);
    assert.deepEqual(comparePublicationSuiteResults(run(passing), undefined), []);
  } finally {
    for (const cwd of [base, candidate, passing]) rmSync(cwd, { recursive: true, force: true });
  }
});

test("default runner selects the same files as the npm test shell glob", () => {
  const cwd = fixture(failing);
  try {
    const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    writeFileSync(join(cwd, "package.json"), JSON.stringify({ scripts: { test: packageJson.scripts.test } }));
    mkdirSync(join(cwd, "scripts"));
    for (const name of ["with-unchanged-data.js", "reject-tracked-data-writes.js", "local-test-fetch.js"]) {
      writeFileSync(join(cwd, "scripts", name), readFileSync(new URL(`../scripts/${name}`, import.meta.url)));
    }
    writeFileSync(join(cwd, "test/root.test.ts"), failing);
    mkdirSync(join(cwd, "test/nested"));
    writeFileSync(join(cwd, "test/nested/pass.test.ts"), `import { test } from "node:test"; test("nested", () => {});`);
    const native = spawnSync("sh", ["-c", "node --test test/**/*.test.ts"], { cwd, encoding: "utf8" });
    assert.equal(native.status, 0);
    const result = runPublicationSuite(cwd, process.env);
    assert.deepEqual(comparePublicationSuiteResults(result, undefined), []);
    for (const name of ["with-unchanged-data.js", "reject-tracked-data-writes.js", "local-test-fetch.js"]) {
      const path = join(cwd, "scripts", name);
      const original = readFileSync(path);
      writeFileSync(path, "changed");
      assert.throws(() => runPublicationSuite(cwd, process.env), /tooling differs/);
      writeFileSync(path, original);
    }
    writeFileSync(join(cwd, "package.json"), JSON.stringify({ scripts: { test: "node --test" } }));
    assert.throws(() => runPublicationSuite(cwd, process.env), /tooling differs/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
