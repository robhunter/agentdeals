import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { comparePublicationFailures, encodeAssertionValue } from "../scripts/compare-publication-failures.js";

const failure = (file = "test/a.test.ts", path = ["suite", "case"], message = "failed", details = "{}") => ({ file, path, message, details, serializedObject: false });
const report = (...failures: ReturnType<typeof failure>[]) => ({ version: 1, complete: true, failures });

describe("publication failure comparison", () => {
  it("accepts inherited failures and returns their identities", () => {
    const item = failure();
    assert.deepEqual(comparePublicationFailures(report(item), report(item, failure("test/b.test.ts"))), [item]);
  });
  it("refuses a new failure or a changed message or assertion value", () => {
    const item = failure();
    assert.throws(() => comparePublicationFailures(report(item), report()), /absent/);
    assert.throws(() => comparePublicationFailures(report(item), report({ ...item, message: "different" })), /differs/);
    assert.throws(() => comparePublicationFailures(report(item), report({ ...item, details: '{"actual":["other"]}' })), /differs/);
  });
  it("counts all base files, including failures absent from the candidate", () => {
    const items = Array.from({ length: 6 }, (_, n) => failure(`test/${n}.test.ts`));
    assert.equal(comparePublicationFailures(report(items[0]), report(...items.slice(0, 5))).length, 1);
    assert.throws(() => comparePublicationFailures(report(items[0]), report(...items)), /limit is 5/);
  });
  it("distinguishes parent paths and refuses duplicate identities", () => {
    const item = failure();
    assert.throws(() => comparePublicationFailures(report(item), report(failure(item.file, ["other", "case"]))), /absent/);
    assert.throws(() => comparePublicationFailures(report(item, item), report(item)), /duplicate/);
    assert.throws(() => comparePublicationFailures(report(item), report(item, item)), /duplicate/);
  });
  it("refuses missing, incomplete, empty and malformed reports", () => {
    assert.throws(() => comparePublicationFailures(null, report()), /incomplete/);
    assert.throws(() => comparePublicationFailures(report(failure()), { version: 1, complete: false, failures: [] }), /incomplete/);
    assert.throws(() => comparePublicationFailures(report(), report()), /without a reported/);
    assert.throws(() => comparePublicationFailures(report({ ...failure(), path: [] }), report()), /invalid/);
  });
  it("permits equal serialized objects only for data-only candidates", () => {
    const item = { ...failure(), serializedObject: true };
    assert.throws(() => comparePublicationFailures(report(item), report(item)), /data-only/);
    assert.deepEqual(comparePublicationFailures(report(item), report(item), { dataOnly: true }), [item]);
    assert.throws(() => comparePublicationFailures(report({ ...item, details: "changed" }), report(item), { dataOnly: true }), /differs/);
    assert.throws(() => comparePublicationFailures(report(item), report(item), { dataOnly: false }), /data-only/);
  });
});


describe("assertion value encoding", () => {
  it("is deterministic and retains type and value distinctions", () => {
    assert.equal(encodeAssertionValue({ b: [1, undefined], a: -0 }), encodeAssertionValue({ a: -0, b: [1, undefined] }));
    assert.notEqual(encodeAssertionValue(-0), encodeAssertionValue(0));
    assert.notEqual(encodeAssertionValue(undefined), encodeAssertionValue(null));
    assert.notEqual(encodeAssertionValue(["one"]), encodeAssertionValue(["two"]));
    assert.doesNotThrow(() => encodeAssertionValue(Array.from({ length: 12 }, (_, n) => n)));
  });
  it("refuses values it cannot represent faithfully", () => {
    const circular: any = {}; circular.self = circular;
    assert.throws(() => encodeAssertionValue(circular));
    assert.throws(() => encodeAssertionValue(new Date()));
    assert.throws(() => encodeAssertionValue({ get value() { return 1; } }));
    assert.throws(() => encodeAssertionValue([, 1]));
    assert.throws(() => encodeAssertionValue({ [Symbol("x")]: 1 }));
  });
});
