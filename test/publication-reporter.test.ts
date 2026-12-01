import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { comparePublicationFailures } from "../scripts/compare-publication-failures.js";

function runFixture(source: string, data?: string) {
  const dir = mkdtempSync(join(process.cwd(), ".reporter-test-"));
  try {
    const fixture = join(dir, "fixture.mjs");
    const output = join(dir, "report.json");
    writeFileSync(fixture, `import { test } from "node:test"; import assert from "node:assert/strict";\n${source}`);
    if (data !== undefined) writeFileSync(join(dir, "data.json"), data);
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(process.execPath, ["--test", `--test-reporter=${resolve("scripts/reporters/publication-failures.js")}`, `--test-reporter-destination=${output}`, fixture], { env });
    return { status: result.status, report: JSON.parse(readFileSync(output, "utf8")) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("reporter captures nested assertion values and complete test paths", () => {
  const { status, report } = runFixture('test("parent", async t => { await t.test("child", () => assert.equal(1, 2, "fixed")); });');
  assert.equal(status, 1);
  assert.equal(report.complete, true);
  assert.deepEqual(report.failures[0].path, ["parent", "child"]);
  assert.match(report.failures[0].message, /fixed/);
  assert.notEqual(JSON.parse(report.failures[0].details).actual, JSON.parse(report.failures[0].details).expected);
});

test("reporter refuses duplicate paths even when one test passes", () => {
  const { report } = runFixture('test("parent", async t => { await t.test("child", () => assert.fail("broken")); await t.test("child", () => {}); });');
  assert.equal(report.complete, false);
});

test("reporter completes a passing suite", () => {
  const { status, report } = runFixture('test("works", () => {});');
  assert.equal(status, 0);
  assert.deepEqual(report, { version: 1, complete: true, failures: [] });
});


test("duplicate passing paths do not make an unrelated failure ambiguous", () => {
  const { report } = runFixture('test("same", () => {}); test("same", () => {}); test("broken", () => assert.fail("broken"));');
  assert.equal(report.complete, true);
  assert.deepEqual(report.failures[0].path, ["broken"]);
});

test("unrepresentable assertion values refuse the report", () => {
  const { report } = runFixture('test("broken", () => assert.strictEqual(() => {}, null, "broken"));');
  assert.equal(report.complete, false);
});

test("serialized custom assertion values require data-only comparison", () => {
  const { report } = runFixture('class A { constructor() { this.x = 1; } } test("broken", () => assert.deepEqual(new A(), { x: 1 }, "fixed"));');
  assert.equal(report.complete, true);
  assert.equal(report.failures[0].serializedObject, true);
  assert.throws(() => comparePublicationFailures(report, report), /data-only/);
  assert.equal(comparePublicationFailures(report, report, { dataOnly: true }).length, 1);
});

test("data-only comparison accepts serialized class ambiguity", () => {
  const source = `import { readFileSync } from "node:fs"; class A { constructor() { this.x = 1; } } class B { constructor() { this.x = 1; } } test("broken", () => { const value = JSON.parse(readFileSync(new URL("./data.json", import.meta.url))) ? new A() : new B(); throw new assert.AssertionError({ actual: value, expected: {}, operator: "custom", message: "fixed" }); });`;
  const a = runFixture(source, "true").report;
  const b = runFixture(source, "false").report;
  b.failures[0].file = a.failures[0].file;
  assert.deepEqual(comparePublicationFailures(a, b, { dataOnly: true }), a.failures);
  assert.throws(() => comparePublicationFailures(a, b), /data-only/);
});

test("custom errors with unreported properties refuse the report", () => {
  const { report } = runFixture('class Problem extends Error { constructor() { super("fixed"); this.value = 1; } } test("broken", () => { throw new Problem(); });');
  assert.equal(report.complete, false);
});
