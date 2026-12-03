import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { statedShutdownWindowOf, shutdownWindowLabel } from "../dist/shutdown-date.js";

describe("shutdown windows", () => {
  it("keeps the stated wording and the first possible day separate", () => {
    const window = statedShutdownWindowOf({ shutdown_window: { label: " early 2027 ", starts_on: "2027-01-01" } });
    assert.deepEqual(window, { label: "early 2027", starts_on: "2027-01-01" });
    assert.equal(shutdownWindowLabel(window!), "early 2027 (no day is given)");
  });

  it("rejects absent labels and invalid calendar dates", () => {
    for (const shutdown_window of [null, { label: "  ", starts_on: "2027-01-01" },
      { label: "early 2027", starts_on: "2027-02-29" },
      { label: "early 2027", starts_on: "2027-13-01" },
      { label: "early 2027", starts_on: "2027-01" }]) {
      assert.equal(statedShutdownWindowOf({ shutdown_window }), null);
    }
  });
});

import { shutdownDateOf, recordedBeforeItHappened } from "../dist/forecast-shutdowns.js";
import { shutdownPath } from "../dist/shutdown-paths.js";
import { shutdownPageContent } from "../dist/shutdown-page.js";

it("selects a window even after its first possible day without turning it into a deadline", () => {
  const record = { date: "2026-12-31", discontinued_date: "2026-12-31", recorded_date: "2027-01-15", shutdown_window: { label: "early 2027", starts_on: "2027-01-01" } };
  assert.equal(shutdownDateOf(record), "2027-01-01");
  assert.equal(recordedBeforeItHappened(record), true);
});

it("uses the window in the page path and keeps the page upcoming", () => {
  const entry = { vendorSlug: "supabase", service: "Supabase legacy API keys", what: "Keys will be retired.", deadline: "2027-01-01", window: { label: "early 2027", starts_on: "2027-01-01" } };
  assert.equal(shutdownPath(entry), "/shutdowns/supabase-early-2027-supabase-legacy-api-keys");
  for (const today of ["2027-01-15", "2027-04-15"]) {
    const page = shutdownPageContent(entry, today, { conditionsHtml: () => "", vendorPath: null });
    assert.equal(page.title, "Supabase legacy API keys: early 2027 (no day is given)");
    assert.match(page.body, /<p>Upcoming<\/p>/);
    assert.doesNotMatch(page.body, /Completed|January 1|days left/);
  }
});
