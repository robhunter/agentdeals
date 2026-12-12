import { it } from "node:test";
import assert from "node:assert/strict";
import { guideLabelsBetween } from "./helpers/guide-response.ts";

it("allows both labels only when a request spans a UTC year-label boundary", () => {
  const labels = (start: string, end: string) => guideLabelsBetween(new Date(start), new Date(end));
  assert.deepEqual(labels("2026-12-09T23:59:58Z", "2026-12-09T23:59:59Z"), ["2026"]);
  assert.deepEqual(labels("2026-12-09T23:59:59Z", "2026-12-10T00:00:01Z"), ["2026", "2026–2027"]);
  assert.deepEqual(labels("2026-12-31T23:59:59Z", "2027-01-01T00:00:01Z"), ["2026–2027", "2027"]);
  assert.deepEqual(labels("2027-01-01T00:00:01Z", "2027-01-01T00:00:02Z"), ["2027"]);
});
