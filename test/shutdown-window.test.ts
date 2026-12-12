import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { statedShutdownWindowOf, shutdownWindowLabel } from "../dist/shutdown-date.js";
import { invalidShutdownWindows } from "../dist/shutdown-window-validation.js";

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

it("rejects a window on a discovery date or a hand-written recording date", () => {
  const window = { label: "early 2027", starts_on: "2027-01-01" };
  const record = { date: "2026-12-31", recorded_date: "2026-12-31", shutdown_window: window };
  const discovered = { ...record, date_source: "discovered" };
  const typed = { ...record, date_source: "hand_written" };
  const vendor = { ...record, date_source: "vendor_page" };
  assert.deepEqual(invalidShutdownWindows([discovered, typed, vendor]), [discovered, typed]);
});

import { shutdownDateOf, recordedBeforeItHappened } from "../dist/forecast-shutdowns.js";
import { shutdownPath } from "../dist/shutdown-paths.js";
import { shutdownPageContent } from "../dist/shutdown-page.js";
import { splitAtTheDayServed } from "../dist/upcoming-changes.js";
import { changeEntryDateLabel, changeDateClause, changeDatePublished, changeEventStartDate } from "../dist/change-dates.js";
import { riskCauseOf } from "../dist/data.js";

it("selects a window even after its first possible day without turning it into a deadline", () => {
  const record = { date: "2026-12-31", discontinued_date: "2026-12-31", recorded_date: "2027-01-15", shutdown_window: { label: "early 2027", starts_on: "2027-01-01" } };
  assert.equal(shutdownDateOf(record), "2027-01-01");
  assert.equal(recordedBeforeItHappened(record), true);
});

it("sorts a window by its first possible day and keeps its label on the risk cause", () => {
  const window = { vendor: "Example", date: "2026-12-31", date_source: "vendor_page", change_type: "product_deprecated", summary: "Retiring", shutdown_window: { label: "early 2027", starts_on: "2027-01-01" } };
  const dated = { ...window, date: "2027-02-01", shutdown_window: undefined };
  const split = splitAtTheDayServed([dated, window], "2027-01-15");
  assert.deepEqual(split.upcoming.map(c => c.date), ["2027-01-01", "2027-02-01"]);
  assert.equal(split.inEffect.length, 0);
  assert.equal(changeEntryDateLabel(riskCauseOf(window)!), "effective early 2027 (no day is given)");
  assert.equal(changeDateClause(window), "effective early 2027 (no day is given)");
  assert.deepEqual(changeDatePublished(window), {});
  assert.deepEqual(changeEventStartDate(window), {});
  const cancelled = { ...window, resolution: { state: "cancelled", date: "2027-01-10" } };
  assert.equal(splitAtTheDayServed([cancelled], "2027-01-15").inEffect.length, 1);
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


describe("shutdown windows in change feeds", () => {
  it("does not publish the old day as the effective date", async () => {
    const { effectiveDateOf, feedEntryDateSentence } = await import("../dist/change-feed.js");
    const change = { date: "2026-12-31", date_source: "vendor_page", recorded_date: "2026-11-15",
      shutdown_window: { label: "early 2027", starts_on: "2027-01-01" } };
    assert.equal(effectiveDateOf(change), null);
    assert.equal(feedEntryDateSentence(change), "effective early 2027 (no day is given) · recorded 2026-11-15.");
  });
});

it("does not mark a product discontinued on the superseded day", async () => {
  const { discontinuationDate, discontinuedOnOrBefore } = await import("../dist/product-deprecation.js");
  const change = { vendor: "Example", change_type: "product_deprecated", summary: "Example is shutting down on December 31, 2026.",
    current_state: "Example is retired.", discontinued_date: "2026-12-31",
    shutdown_window: { label: "early 2027", starts_on: "2027-01-01" } };
  assert.equal(discontinuationDate(change), null);
  assert.equal(discontinuedOnOrBefore([change], "2027-04-15"), null);
});

it("uses the window wherever the short change date is shown", async () => {
  const { changeDateLabel } = await import("../dist/change-dates.js");
  assert.equal(changeDateLabel({ date: "2026-12-31", date_source: "vendor_page",
    shutdown_window: { label: "early 2027", starts_on: "2027-01-01" } }), "early 2027 (no day is given)");
});


it("window dates do not become offer expiries or completed event dates", async () => {
  const { offerExpiryAfter, latestEventDate } = await import("../dist/change-dates.js");
  const window = { vendor: "Example", date: "2026-12-31", date_source: "vendor_page",
    change_type: "free_tier_removed", summary: "Free tier ends",
    shutdown_window: { label: "early 2027", starts_on: "2027-01-01" } };
  assert.equal(offerExpiryAfter([window], "2026-11-01"), null);
  assert.equal(latestEventDate([window], "2027-04-15"), null);
});

it("does not count a window as an effective or discovered month", async () => {
  const { monthlyChangeSeries } = await import("../dist/change-dates.js");
  const window = { date: "2026-12-31", date_source: "vendor_page", shutdown_window: { label: "early 2027", starts_on: "2027-01-01" } };
  const dated = { date: "2026-12-15", date_source: "vendor_page" };
  const discovered = { date: "2026-12-16", date_source: "discovered" };
  const result = monthlyChangeSeries([window, dated, discovered]);
  assert.deepEqual(result.effective.get("2026-12"), [dated]);
  assert.deepEqual(result.discovered.get("2026-12"), [discovered]);
});

it("does not treat a window as a completed removal or restoration", async () => {
  const { freeTierEndingRecord } = await import("../dist/data.js");
  const window = { label: "early 2027", starts_on: "2027-01-01" };
  const removal = { change_type: "free_tier_removed", date: "2026-12-31" };
  const restoration = { change_type: "new_free_tier", date: "2027-02-01" };
  assert.equal(freeTierEndingRecord([{ ...removal, shutdown_window: window }]), null);
  assert.deepEqual(freeTierEndingRecord([removal, { ...restoration, shutdown_window: window }]), removal);
  assert.equal(freeTierEndingRecord([removal, restoration]), null);
  assert.deepEqual(freeTierEndingRecord([removal, { ...removal, date: "2027-01-01", shutdown_window: window }]), removal);
});

it("does not calculate a risk lapse or age from a window's stored day", async () => {
  const { vendorRiskAssessment, classifyStability, lapsingDemotionStated, freeTierRestoredOn } = await import("../dist/data.js");
  const change = { vendor: "Example", date: "2026-12-31", date_source: "vendor_page", change_type: "limits_reduced", summary: "Limits will fall", source_url: "https://example.com", shutdown_window: { label: "early 2027", starts_on: "2027-01-01" } };
  for (const day of ["2027-01-15", "2028-04-15"]) {
    const now = Date.parse(`${day}T00:00:00Z`);
    assert.equal(vendorRiskAssessment([change], now).level, "caution");
    assert.equal(classifyStability([change], now), "watch");
    assert.match(lapsingDemotionStated(change), /without a day, its lapse date cannot be calculated/);
    assert.doesNotMatch(lapsingDemotionStated(change), /2027-06-30/);
    assert.equal(vendorRiskAssessment([{ ...change, shutdown_window: undefined }], now).level, day === "2027-01-15" ? "caution" : "stable");
  }
  const removal = { ...change, change_type: "free_tier_removed" };
  const restoration = { ...change, change_type: "new_free_tier", date: "2027-02-01", shutdown_window: undefined };
  assert.equal(freeTierRestoredOn(removal, [removal, restoration]), null);
  assert.equal(vendorRiskAssessment([removal, restoration], Date.parse("2028-04-15T00:00:00Z")).level, "risky");
});


it("announced narrowing wording and ordering use the window", async () => {
  const { narrowingSentence } = await import("../dist/vendor-verdict.js");
  const window = { vendor: "Example", date: "2026-12-31", date_source: "vendor_page", change_type: "product_deprecated", listing_effect: "narrows", summary: "Retiring", source_url: "https://example.com", shutdown_window: { label: "early 2027", starts_on: "2027-01-01" } };
  const dated = { ...window, date: "2026-12-30", shutdown_window: undefined };
  assert.match(narrowingSentence([window], null, false, "2027-04-15"), /announced for early 2027 \(no day is given\)/);
  assert.match(narrowingSentence([window, dated], null, false, "2026-11-01"), /first is a product deprecation on 2026-12-30/);
  assert.match(narrowingSentence([window, { ...dated, date: "2027-02-01" }], null, false, "2026-11-01"), /first is a product deprecation in early 2027 \(no day is given\)/);
});
