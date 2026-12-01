import { test } from "node:test";
import assert from "node:assert/strict";
import { comparePublicationSuiteResults } from "../scripts/publication-suite-result.js";

const failure = { file: "test/example.test.ts", path: ["example"], message: "different", details: "values", serializedObject: false };
const run = (childStatus: number, failures = childStatus ? [failure] : []) => ({
  exitStatus: childStatus,
  guard: { version: 1, clean: true, childStatus, signal: null },
  report: { version: 1, complete: true, failures },
});

test("matching failed suites can be compared after both guards finish cleanly", () => {
  assert.deepEqual(comparePublicationSuiteResults(run(1), run(1)), [failure]);
  assert.deepEqual(comparePublicationSuiteResults(run(0), undefined), []);
  assert.throws(() => comparePublicationSuiteResults(run(1), run(0)), /absent on base/);
});

test("guard failures and inconsistent child exits cannot be treated as inherited failures", () => {
  for (const change of [
    { guard: undefined },
    { guard: { ...run(1).guard, clean: false } },
    { guard: { ...run(1).guard, signal: "SIGTERM" } },
    { guard: { ...run(1).guard, childStatus: 2 } },
    { exitStatus: 0 },
  ]) {
    assert.throws(() => comparePublicationSuiteResults({ ...run(1), ...change }, run(1)), /safely/);
    assert.throws(() => comparePublicationSuiteResults(run(1), { ...run(1), ...change }), /safely/);
  }
});

test("incomplete or contradictory reports cannot be treated as inherited failures", () => {
  for (const result of [
    { ...run(1), report: undefined },
    { ...run(1), report: { ...run(1).report, complete: false } },
    run(1, []),
    run(0, [failure]),
  ]) {
    assert.throws(() => comparePublicationSuiteResults(result, run(1)), /disagree/);
    assert.throws(() => comparePublicationSuiteResults(run(1), result), /disagree/);
  }
});
