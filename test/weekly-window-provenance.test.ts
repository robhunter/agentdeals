import { describe, it, afterEach } from "node:test";
import assert from "node:assert";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  isoWeekWindow,
  withinWindow,
  changesInWindow,
  discoveryBatchNote,
  firstReadHeading,
  partitionByDateProvenance,
} from "../dist/change-dates.js";
import { FEED_CORRECTIONS } from "../dist/feed-corrections.js";
import { statedShutdownWindowOf } from "../dist/shutdown-date.js";
import { recordsStillInForce, CORRECTION_TO_OUR_OWN_RECORD } from "../dist/change-resolution.js";
import { statesWhenItTookEffect } from "./effective-date-rule.ts";
import { assertFutureChangesInDigestWindow } from "./weekly-deadline-window.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(__dirname, "..");
const fixedClock = pathToFileURL(path.join(REPO, "test", "fixed-instant-clock.mjs")).href;
const noonOn = (instant: number) => Date.parse(`${new Date(instant).toISOString().slice(0, 10)}T12:00:00Z`);
const fixedClockEnv = (instant: number) => ({
  NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${fixedClock}`,
  TEST_FIXED_INSTANT_MS: String(instant),
});

const publishedChanges = JSON.parse(
  readFileSync(path.join(REPO, "data", "deal_changes.json"), "utf-8")
).changes as Array<{
  date: string;
  date_source: string;
  change_type: string;
  vendor: string;
  summary: string;
  shutdown_window?: { label: string; starts_on: string } | null;
  resolution?: { state: string; date: string } | null;
}>;

const eventDated = statesWhenItTookEffect;

function madeByTheVendor(c: { change_type: string }): boolean {
  return c.change_type !== CORRECTION_TO_OUR_OWN_RECORD;
}

function vendorChangesStillInForce<T extends { change_type: string; resolution?: { state: string; date: string } | null }>(
  records: T[]
): T[] {
  return recordsStillInForce(records).filter(madeByTheVendor);
}

function weekStartOf(date: string): string {
  return isoWeekWindow(new Date(date + "T12:00:00Z")).start;
}

function isoWeekSlug(weekStart: string): string {
  const thursday = new Date(Date.parse(weekStart + "T00:00:00Z") + 3 * 86400000);
  const yearStart = Date.UTC(thursday.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((thursday.getTime() - yearStart) / 86400000 + 1) / 7);
  return `${thursday.getUTCFullYear()}-w${String(week).padStart(2, "0")}`;
}

function weeksHoldingOurCorrections(): string[] {
  const corrections = recordsStillInForce(publishedChanges).filter((c) => !madeByTheVendor(c));
  return [...new Set(corrections.map((c) => weekStartOf(c.date)))].sort();
}

function digestAndWeeklyDigestOver(changesPath: string, instant: number) {
  const dataModule = pathToFileURL(path.join(REPO, "dist", "data.js")).href;
  const run = spawnSync(
    "node",
    [
      "-e",
      `import(${JSON.stringify(dataModule)}).then((m) => process.stdout.write(JSON.stringify({ weekly: m.getWeeklyDigest(), formatted: m.getFormattedWeeklyDigest(0, 200) })))`,
    ],
    { env: { ...process.env, ...fixedClockEnv(instant), AGENTDEALS_CHANGES_PATH: changesPath, TZ: "UTC" }, encoding: "utf-8" }
  );
  assert.strictEqual(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

function dated(dateSource: string, date: string) {
  const recorded_date = dateSource === "hand_written" ? "2026-12-31" : date;
  return { vendor: "Acme", date, date_source: dateSource, change_type: "limits_reduced", recorded_date };
}

function announcedChange(vendor: string, date: string) {
  return {
    vendor,
    date,
    date_source: "vendor_page",
    change_type: "product_deprecated",
    recorded_date: "2026-10-16",
    summary: `${vendor} retires its free model.`,
  };
}

function weeklyDigestAt(instant: string, changes: unknown[], formatted = false) {
  const dir = mkdtempSync(path.join(tmpdir(), "weekly-window-at-"));
  const changesPath = path.join(dir, "deal_changes.json");
  const indexPath = path.join(dir, "index.json");
  writeFileSync(changesPath, JSON.stringify({ changes }));
  writeFileSync(indexPath, JSON.stringify({ offers: [] }));
  try {
    const dataModule = pathToFileURL(path.join(REPO, "dist", "data.js")).href;
    const run = spawnSync(
      "node",
      [
        "--import",
        path.join(REPO, "scripts", "shifted-clock.mjs"),
        "-e",
        `import(${JSON.stringify(dataModule)}).then((m) => process.stdout.write(JSON.stringify(m.${formatted ? "getFormattedWeeklyDigest" : "getWeeklyDigest"}())))`,
      ],
      {
        env: {
          ...process.env,
          AGENTDEALS_CHANGES_PATH: changesPath,
          AGENTDEALS_INDEX_PATH: indexPath,
          AGENTDEALS_CLOCK_SHIFT_MS: String(Date.parse(instant) - Date.now()),
          TZ: "UTC",
        },
        encoding: "utf-8",
      }
    );
    assert.strictEqual(run.status, 0, run.stderr);
    return JSON.parse(run.stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("weekly digest with an undated effective window", () => {
  it("does not use the sorting day as a completed change or deadline", () => {
    const window = { ...announcedChange("Windowfixture", "2026-10-31"), category: "Databases", shutdown_window: { label: "early 2027", starts_on: "2026-11-01" } };
    const dated = { ...announcedChange("Datedfixture", "2026-11-02"), category: "Databases" };
    for (const instant of ["2026-10-30T12:00:00Z", "2026-11-01T12:00:00Z", "2026-11-03T12:00:00Z"]) {
      const digest = weeklyDigestAt(instant, [window, dated]);
      assert.ok(!digest.deal_changes.some((c: { vendor: string }) => c.vendor === "Windowfixture"));
      assert.ok(!digest.upcoming_deadlines.some((c: { vendor: string }) => c.vendor === "Windowfixture"));
      const key = instant.startsWith("2026-11-03") ? "deal_changes" : "upcoming_deadlines";
      assert.ok(digest[key].some((c: { vendor: string }) => c.vendor === "Datedfixture"));
    }
    const formatted = weeklyDigestAt("2026-11-01T12:00:00Z", [window, dated], true);
    assert.equal(formatted.changes_in_week, 0);
    assert.ok(!formatted.top_changes.some((c: { vendor: string }) => c.vendor === "Windowfixture"));
    const datedWeek = weeklyDigestAt("2026-11-03T12:00:00Z", [window, dated], true);
    assert.equal(datedWeek.changes_in_week, 1);
    assert.equal(datedWeek.top_changes[0].vendor, "Datedfixture");
  });
});

const WEEKS_OF_ARCHIVE = 120;
const FEED_WEEKS = 4;

async function mostRecentWeekWithADiscoveryBatch() {
  const { getFormattedWeeklyDigest } = await import("../dist/data.js");
  for (let weeksAgo = 0; weeksAgo < WEEKS_OF_ARCHIVE; weeksAgo++) {
    const digest = getFormattedWeeklyDigest(weeksAgo, 200);
    if (digest.discovered_in_week > 0) return digest;
  }
  throw new Error(
    `no week in the last ${WEEKS_OF_ARCHIVE} carries a change with no known effective date, so the split between the two counts cannot be checked`
  );
}

function digestOver(changesPath: string, instant: number) {
  const dataModule = pathToFileURL(path.join(REPO, "dist", "data.js")).href;
  const run = spawnSync(
    "node",
    [
      "-e",
      `import(${JSON.stringify(dataModule)}).then((m) => process.stdout.write(JSON.stringify(m.getFormattedWeeklyDigest(0, 200))))`,
    ],
    { env: { ...process.env, ...fixedClockEnv(instant), AGENTDEALS_CHANGES_PATH: changesPath, TZ: "UTC" }, encoding: "utf-8" }
  );
  assert.strictEqual(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

async function digestForWeekStarting(weekStart: string) {
  const { getFormattedWeeklyDigest } = await import("../dist/data.js");
  const weeksAgo = Math.round(
    (Date.parse(isoWeekWindow(new Date()).start) - Date.parse(weekStart)) / (7 * 86400000)
  );
  const digest = getFormattedWeeklyDigest(weeksAgo, 200);
  assert.strictEqual(digest.week_of, weekStart);
  return digest;
}

async function latestArchivedWeekWithChangesAndNoDiscoveryBatch(): Promise<string> {
  const thisWeek = isoWeekWindow(new Date()).start;
  for (let weeksAgo = 1; weeksAgo <= 26; weeksAgo++) {
    const weekStart = new Date(Date.parse(thisWeek) - weeksAgo * 7 * 86400000).toISOString().slice(0, 10);
    const digest = await digestForWeekStarting(weekStart);
    if (digest.changes_in_week > 0 && digest.discovered_in_week === 0) return weekStart;
  }
  assert.fail("no archived week in the last 26 holds changes without a discovery batch");
}

function combinedCountPhrase(digest: { changes_in_week: number; discovered_in_week: number }): string {
  return `across ${digest.changes_in_week + digest.discovered_in_week} developer tool pricing change`;
}

function weekCorrectedBy(correction: { id: string }): string {
  const match = correction.id.match(/weekly-digest-(\d{4}-\d{2}-\d{2})$/);
  assert.ok(match, `a correction id should name the week it replaces: ${correction.id}`);
  return match![1];
}

function countCorrectedBy(correction: { summaryHtml: string }): string {
  const match = correction.summaryHtml.match(/across \d+ developer tool pricing change/);
  assert.ok(match, "a correction should quote the count it replaces");
  return match![0];
}

function changeCount(n: number): string {
  return `${n} change${n === 1 ? "" : "s"}`;
}

const ARCHIVED_BATCH_WEEK = "2026-08-24";
const ARCHIVED_BATCH_SLUG = "2026-w35";

describe("one definition of the week a digest is about", () => {
  it("runs Monday to Sunday whichever day of the week it is handed", () => {
    assert.deepStrictEqual(isoWeekWindow(new Date("2026-08-26T09:00:00Z")), {
      start: "2026-08-24",
      end: "2026-08-30",
    });
    assert.deepStrictEqual(isoWeekWindow(new Date("2026-08-24T00:00:00Z")), {
      start: "2026-08-24",
      end: "2026-08-30",
    });
    assert.deepStrictEqual(isoWeekWindow(new Date("2026-08-30T23:59:00Z")), {
      start: "2026-08-24",
      end: "2026-08-30",
    });
  });

  it("includes both end dates and stays open when no end is given", () => {
    const week = { start: "2026-08-24", end: "2026-08-30" };
    assert.strictEqual(withinWindow("2026-08-24", week), true);
    assert.strictEqual(withinWindow("2026-08-30", week), true);
    assert.strictEqual(withinWindow("2026-08-23", week), false);
    assert.strictEqual(withinWindow("2026-08-31", week), false);
    assert.strictEqual(withinWindow("2099-01-01", { start: "2026-08-24" }), true);
  });

  it("keeps a record dated outside the window out of both halves", () => {
    const week = { start: "2026-08-24", end: "2026-08-30" };
    const { dated: inside, discovered } = changesInWindow(
      [
        dated("hand_written", "2026-08-26"),
        dated("discovered", "2026-08-28"),
        dated("hand_written", "2026-09-30"),
        dated("hand_written", "2026-08-20"),
        dated("discovered", "2026-09-01"),
      ] as never[],
      week
    );
    assert.deepStrictEqual(inside.map((c: { date: string }) => c.date), ["2026-08-26"]);
    assert.deepStrictEqual(discovered.map((c: { date: string }) => c.date), ["2026-08-28"]);
  });

  it("answers the Last 30 Days question with the same call the week uses", () => {
    const thirtyDaysAgo = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
    const viaWindow = changesInWindow(publishedChanges as never[], { start: thirtyDaysAgo }).dated.length;
    const viaPartition = partitionByDateProvenance(publishedChanges as never[]).dated.filter(
      (c: { date: string }) => c.date >= thirtyDaysAgo
    ).length;
    assert.strictEqual(viaWindow, viaPartition);
  });
});

describe("the sentence a batch with no known effective date gets", () => {
  it("names the window twice and never counts the batch as changes that took effect in it", () => {
    const note = discoveryBatchNote(153, "this week");
    assert.match(note, /^153 changes recorded this week have no known effective date\./);
    assert.match(note, /so none is counted as a change that took effect this week\.$/);
    assert.ok(!/153 changes (that )?took effect/.test(note), note);
  });

  it("reads as one change when there is one", () => {
    const note = discoveryBatchNote(1, "this week");
    assert.match(note, /^1 change recorded this week has no known effective date\./);
    assert.match(note, /so it is not counted as a change that took effect this week\.$/);
  });

  it("counts the batch in its own heading", () => {
    assert.strictEqual(firstReadHeading(153), "Effective date unknown (153)");
  });
});

describe("a weekly digest counts only changes with an effective date", () => {
  it("puts every discovered record on the discovery side and none in the change count", async () => {
    const { getFormattedWeeklyDigest } = await import("../dist/data.js");
    const digest = getFormattedWeeklyDigest(0, 200);
    const window = { start: digest.week_of, end: digest.week_ending };
    const countable = vendorChangesStillInForce(publishedChanges);
    const expectedDated = countable.filter((c) => eventDated(c) && withinWindow(c.date, window));
    const expectedDiscovered = countable.filter((c) => !eventDated(c) && withinWindow(c.date, window));

    assert.strictEqual(digest.changes_in_week, expectedDated.length);
    assert.strictEqual(digest.discovered_in_week, expectedDiscovered.length);
    for (const c of digest.top_changes) assert.ok(eventDated(c), `${c.vendor} ${c.date_source}`);
    for (const c of digest.discovered_changes) assert.ok(!eventDated(c), `${c.vendor} ${c.date_source}`);
  });

  it("counts each change type over the dated half only", async () => {
    const { getFormattedWeeklyDigest } = await import("../dist/data.js");
    const digest = getFormattedWeeklyDigest(0, 200);
    const window = { start: digest.week_of, end: digest.week_ending };
    const inWeek = recordsStillInForce(publishedChanges).filter(
      (c) => eventDated(c) && withinWindow(c.date, window)
    );
    const count = (t: string) => inWeek.filter((c) => c.change_type === t).length;
    assert.strictEqual(digest.summary.free_tiers_removed, count("free_tier_removed"));
    assert.strictEqual(digest.summary.limits_reduced, count("limits_reduced"));
    assert.strictEqual(digest.summary.new_free_tiers, count("new_free_tier"));
    assert.strictEqual(digest.summary.limits_increased, count("limits_increased"));
    assert.strictEqual(digest.summary.products_deprecated, count("product_deprecated"));
    assert.strictEqual(digest.summary.pricing_restructured, count("pricing_restructured"));
  });

  it("leaves a record we have withdrawn out of the week its date falls in", () => {
    const instant = noonOn(Date.now());
    const week = isoWeekWindow(new Date(instant));
    const template = publishedChanges.find((c) => c.date_source === "discovered")!;
    const standingRecord = { ...template, vendor: "Weekly Window Control", date: week.start, resolution: null };
    const withdrawnRecord = {
      ...template,
      vendor: "Weekly Window Withdrawal",
      date: week.start,
      resolution: { state: "retracted", date: week.start },
    };

    const file = JSON.parse(readFileSync(path.join(REPO, "data", "deal_changes.json"), "utf-8"));
    file.changes.push(standingRecord, withdrawnRecord);
    const dir = mkdtempSync(path.join(tmpdir(), "weekly-window-"));
    const changesPath = path.join(dir, "deal_changes.json");
    writeFileSync(changesPath, JSON.stringify(file));

    try {
      const digest = digestOver(changesPath, instant);
      const discoveredInWeek = (records: typeof file.changes) =>
        records.filter((c: { date: string }) => !eventDated(c) && withinWindow(c.date, week)).length;

      const vendorsCounted = digest.discovered_changes.map((c: { vendor: string }) => c.vendor);
      assert.strictEqual(digest.week_of, week.start);
      assert.strictEqual(
        vendorsCounted.length,
        digest.discovered_in_week,
        "the week holds more records than the digest lists, so the two names below prove nothing"
      );
      assert.strictEqual(digest.discovered_in_week, discoveredInWeek(vendorChangesStillInForce(file.changes)));
      assert.ok(
        digest.discovered_in_week < discoveredInWeek(file.changes),
        "counting the raw file and counting what is in force agree, so this proves nothing"
      );
      assert.ok(vendorsCounted.includes(standingRecord.vendor), vendorsCounted.join(", "));
      assert.ok(!vendorsCounted.includes(withdrawnRecord.vendor), vendorsCounted.join(", "));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("never states the combined total as a number of changes", async () => {
    const digest = await mostRecentWeekWithADiscoveryBatch();
    const combined = digest.changes_in_week + digest.discovered_in_week;
    assert.ok(
      !digest.headline.includes(`across ${combined} developer tool pricing change`),
      digest.headline
    );
    assert.ok(digest.headline.includes(String(digest.changes_in_week)), digest.headline);
    assert.ok(!digest.digest_markdown.includes(`> ${combined} developer tool pricing change`));
  });

  it("agrees with itself on singular and plural", async () => {
    const { getFormattedWeeklyDigest } = await import("../dist/data.js");
    for (let weeksAgo = 0; weeksAgo < 40; weeksAgo++) {
      const digest = getFormattedWeeklyDigest(weeksAgo, 200);
      if (digest.changes_in_week === 1) {
        assert.ok(
          !digest.headline.includes("1 developer tool pricing changes"),
          `${weeksAgo}: ${digest.headline}`
        );
      }
    }
  });

  it("gives the discovery batch its own heading and its own sentence", async () => {
    const digest = await mostRecentWeekWithADiscoveryBatch();
    assert.ok(digest.discovery_note.length > 0);
    assert.ok(digest.digest_markdown.includes(`## ${firstReadHeading(digest.discovered_in_week)}`));
    assert.ok(digest.digest_markdown.includes(digest.discovery_note));
    assert.ok(digest.digest_html.includes(`<h2>${firstReadHeading(digest.discovered_in_week)}</h2>`));
  });

  it("says nothing about discovery in a week that has none", async () => {
    const { getFormattedWeeklyDigest } = await import("../dist/data.js");
    const quiet: number[] = [];
    for (let weeksAgo = 1; weeksAgo < 60; weeksAgo++) {
      const digest = getFormattedWeeklyDigest(weeksAgo, 200);
      if (digest.discovered_in_week !== 0) continue;
      quiet.push(weeksAgo);
      assert.strictEqual(digest.discovery_note, "");
      assert.strictEqual(digest.discovered_changes.length, 0);
      assert.ok(!digest.digest_markdown.includes("no known effective date"), String(weeksAgo));
      assert.ok(!digest.digest_html.includes("no known effective date"), String(weeksAgo));
      assert.strictEqual(Math.min(digest.changes_in_week, 200), digest.top_changes.length);
    }
    assert.ok(quiet.length > 20, `expected most archived weeks to carry no discovery batch, got ${quiet.length}`);
  });
});

describe("a weekly digest counts only changes the vendor made", () => {
  it("keeps a correction of ours out of the week and the deadlines, and keeps the vendor's change in both", () => {
    const instant = noonOn(Date.now());
    const today = new Date(instant).toISOString().slice(0, 10);
    const tomorrow = new Date(instant + 86400000).toISOString().slice(0, 10);
    const template = publishedChanges.find((c) => c.change_type === CORRECTION_TO_OUR_OWN_RECORD);
    assert.ok(template, "the change log holds no correction of ours to model the control on");
    const correction = {
      ...template,
      vendor: "Weekly Correction Control",
      date: today,
      date_source: "hand_written",
      recorded_date: today,
      resolution: null,
    };
    const vendorChange = {
      ...template,
      vendor: "Weekly Vendor Control",
      change_type: "limits_reduced",
      date: today,
      date_source: "vendor_page",
      recorded_date: today,
      resolution: null,
    };
    const deadline = {
      ...vendorChange,
      vendor: "Weekly Deadline Control",
      change_type: "product_deprecated",
      date: tomorrow,
    };
    assert.ok(eventDated(correction), "a correction dated the day we made it should read as dated, or the control proves nothing");

    const file = JSON.parse(readFileSync(path.join(REPO, "data", "deal_changes.json"), "utf-8"));
    file.changes.push(correction, vendorChange, deadline);
    const dir = mkdtempSync(path.join(tmpdir(), "weekly-vendor-"));
    const changesPath = path.join(dir, "deal_changes.json");
    writeFileSync(changesPath, JSON.stringify(file));

    try {
      const { weekly, formatted } = digestAndWeeklyDigestOver(changesPath, instant);
      const week = { start: formatted.week_of, end: formatted.week_ending };
      const vendors = (list: Array<{ vendor: string }>) => list.map((c) => c.vendor);

      assert.strictEqual(
        formatted.changes_in_week,
        vendorChangesStillInForce(file.changes).filter((c) => eventDated(c) && withinWindow(c.date, week)).length
      );
      assert.ok(!vendors(formatted.top_changes).includes(correction.vendor), vendors(formatted.top_changes).join(", "));
      assert.ok(!vendors(formatted.discovered_changes).includes(correction.vendor));
      assert.ok(!vendors(weekly.deal_changes).includes(correction.vendor), vendors(weekly.deal_changes).join(", "));
      assert.ok(!vendors(weekly.upcoming_deadlines).includes(correction.vendor), vendors(weekly.upcoming_deadlines).join(", "));

      assert.ok(vendors(formatted.top_changes).includes(vendorChange.vendor), vendors(formatted.top_changes).join(", "));
      assert.ok(vendors(weekly.deal_changes).includes(vendorChange.vendor), vendors(weekly.deal_changes).join(", "));
      assert.ok(
        weekly.upcoming_deadlines.some((d: { vendor: string; date: string }) => d.vendor === deadline.vendor && d.date === deadline.date),
        vendors(weekly.upcoming_deadlines).join(", ")
      );
      assert.ok(weekly.summary.startsWith(`${weekly.deal_changes.length} pricing change`), weekly.summary);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("counts none of our corrections in any week that holds one", async () => {
    const weeks = weeksHoldingOurCorrections();
    assert.ok(weeks.length > 0, "the change log holds no correction of ours, so this proves nothing");
    for (const weekStart of weeks) {
      const digest = await digestForWeekStarting(weekStart);
      const window = { start: digest.week_of, end: digest.week_ending };
      const expected = vendorChangesStillInForce(publishedChanges).filter((c) => eventDated(c) && withinWindow(c.date, window));
      assert.strictEqual(digest.changes_in_week, expected.length, weekStart);
      for (const c of [...digest.top_changes, ...digest.discovered_changes]) {
        assert.ok(madeByTheVendor(c), `${weekStart}: ${c.vendor} ${c.change_type}`);
      }
    }
  });
});

describe("the digest returns only what the window it names contains", () => {
  it("keeps every returned change inside the range it publishes", async () => {
    const { getWeeklyDigest } = await import("../dist/data.js");
    const digest = getWeeklyDigest();
    const [start, end] = digest.date_range.split(" to ");
    assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(start) && /^\d{4}-\d{2}-\d{2}$/.test(end), digest.date_range);
    for (const c of digest.deal_changes) {
      assert.ok(eventDated(c), `${c.vendor} ${c.date_source}`);
      assert.ok(withinWindow(c.date, { start, end }), `${c.vendor} ${c.date} outside ${digest.date_range}`);
    }
  });

  it("keeps every first-read record inside the week it names", async () => {
    const { getWeeklyDigest } = await import("../dist/data.js");
    const digest = getWeeklyDigest();
    const [start, end] = digest.week.split(" to ");
    for (const c of digest.discovered_changes) {
      assert.ok(!eventDated(c), `${c.vendor} ${c.date_source}`);
      assert.ok(withinWindow(c.date, { start, end }), `${c.vendor} ${c.date} outside ${digest.week}`);
    }
  });

  it("routes a future-dated change to the deadlines rather than to the week", async () => {
    const { getWeeklyDigest } = await import("../dist/data.js");
    const digest = getWeeklyDigest();
    const today = new Date().toISOString().slice(0, 10);
    assertFutureChangesInDigestWindow(digest, recordsStillInForce(publishedChanges).filter((c) => eventDated(c) && c.date > today), today);
  });

  it("finishes the 25th deadline's whole day and leaves later records outside the stated window", () => {
    const earlier = Array.from({ length: 24 }, (_, i) =>
      announcedChange(`Earlier Model ${i + 1}`, `2026-11-${String(i + 2).padStart(2, "0")}`)
    );
    const finalDay = [announcedChange("Final Model A", "2026-11-26"), announcedChange("Final Model B", "2026-11-26")];
    const later = announcedChange("Later Model", "2026-11-27");
    const records = [later, ...finalDay, ...earlier.reverse(), finalDay[0]];
    const digest = weeklyDigestAt("2026-11-01T12:00:00Z", records);
    assert.strictEqual(digest.upcoming_deadlines.length, 26);
    assert.match(digest.summary, /26 upcoming deadlines through 2026-11-26\./);
    assert.deepStrictEqual(digest.upcoming_deadlines.slice(-2).map((d: { vendor: string }) => d.vendor), ["Final Model A", "Final Model B"]);
    assert.ok(!digest.upcoming_deadlines.some((d: { vendor: string }) => d.vendor === later.vendor));
    assertFutureChangesInDigestWindow(digest, records, "2026-11-01");
  });

  it("retains distinct records whenever a deadline field differs, in either input order", () => {
    const shutdown = announcedChange("Shared Day API", "2026-11-26");
    const price = { ...shutdown, change_type: "pricing_restructured", summary: "Input and output prices rise." };
    const anotherShutdown = { ...shutdown, summary: "A different model retires." };
    for (const pair of [[shutdown, price], [shutdown, anotherShutdown], [shutdown, { ...shutdown, change_type: "pricing_restructured" }], [shutdown, { ...shutdown, vendor: "Other API" }], [shutdown, { ...shutdown, date: "2026-11-25" }]]) {
      for (const records of [pair, [...pair].reverse()]) {
        const digest = weeklyDigestAt("2026-11-01T12:00:00Z", records);
        assert.deepStrictEqual(digest.upcoming_deadlines, [...records].sort((a, b) => a.date.localeCompare(b.date)).map(({ vendor, date, change_type, summary }) => ({ vendor, date, change_type, summary })));
        assert.match(digest.summary, /2 upcoming deadlines through 2026-11-26\./);
        assertFutureChangesInDigestWindow(digest, records, "2026-11-01");
      }
    }
  });

  it("collapses exact duplicate deadlines without collapsing distinct same-day records", () => {
    const shutdown = announcedChange("Shared Day API", "2026-11-26");
    const price = { ...shutdown, change_type: "pricing_restructured", summary: "Input and output prices rise." };
    const digest = weeklyDigestAt("2026-11-01T12:00:00Z", [shutdown, { ...shutdown }, price, { ...price }]);
    assert.deepStrictEqual(digest.upcoming_deadlines, [shutdown, price].map(({ vendor, date, change_type, summary }) => ({ vendor, date, change_type, summary })));
    assertFutureChangesInDigestWindow(digest, [shutdown, price], "2026-11-01");
  });

  it("finishes the final day when distinct records on it share a vendor", () => {
    const earlier = Array.from({ length: 24 }, (_, i) => announcedChange(`Earlier Model ${i + 1}`, `2026-11-${String(i + 2).padStart(2, "0")}`));
    const shutdown = announcedChange("Shared Day API", "2026-11-26");
    const price = { ...shutdown, change_type: "pricing_restructured", summary: "Input and output prices rise." };
    const later = announcedChange("Later Model", "2026-11-27");
    const records = [...earlier, shutdown, price, later];
    const digest = weeklyDigestAt("2026-11-01T12:00:00Z", records);
    assert.strictEqual(digest.upcoming_deadlines.length, 26);
    assert.deepStrictEqual(digest.upcoming_deadlines.slice(-2).map((d: { summary: string }) => d.summary), [shutdown.summary, price.summary]);
    assert.match(digest.summary, /26 upcoming deadlines through 2026-11-26\./);
    assertFutureChangesInDigestWindow(digest, records, "2026-11-01");
  });

  it("keeps exactly 25 deadlines when their dates are distinct", () => {
    const records = Array.from({ length: 26 }, (_, i) =>
      announcedChange(`Distinct Day Model ${i + 1}`, `2026-11-${String(i + 2).padStart(2, "0")}`)
    );
    const digest = weeklyDigestAt("2026-11-01T12:00:00Z", [...records].reverse());
    assert.strictEqual(digest.upcoming_deadlines.length, 25);
    assert.match(digest.summary, /25 upcoming deadlines through 2026-11-26\./);
    assertFutureChangesInDigestWindow(digest, records, "2026-11-01");
  });

  it("keeps a first deadline day with more than 25 records whole", () => {
    const records = Array.from({ length: 30 }, (_, i) => announcedChange(`Same Day Model ${i + 1}`, "2026-11-02"));
    const later = announcedChange("Next Day Model", "2026-11-03");
    const digest = weeklyDigestAt("2026-11-01T12:00:00Z", [later, ...records]);
    assert.strictEqual(digest.upcoming_deadlines.length, 30);
    assert.match(digest.summary, /30 upcoming deadlines through 2026-11-02\./);
    assertFutureChangesInDigestWindow(digest, [...records, later], "2026-11-01");
  });

  it("states the last date of a short window and no date for an empty one", () => {
    const record = announcedChange("Only Future Model", "2026-11-03");
    const digest = weeklyDigestAt("2026-11-01T12:00:00Z", [record]);
    assert.deepStrictEqual(digest.upcoming_deadlines.map((d: { vendor: string }) => d.vendor), [record.vendor]);
    assert.match(digest.summary, /1 upcoming deadline through 2026-11-03\./);
    assertFutureChangesInDigestWindow(digest, [record], "2026-11-01");
    const empty = weeklyDigestAt("2026-11-01T12:00:00Z", []);
    assert.deepStrictEqual(empty.upcoming_deadlines, []);
    assertFutureChangesInDigestWindow(empty, [], "2026-11-01");
  });

  it("on a Monday, counts only the change that has taken effect and leaves the week's later ones to the deadlines", () => {
    const later = [
      announcedChange("Thursday Model A", "2026-10-22"),
      announcedChange("Thursday Model B", "2026-10-22"),
      announcedChange("Friday Model A", "2026-10-23"),
      announcedChange("Friday Model B", "2026-10-23"),
    ];
    const digest = weeklyDigestAt("2026-10-19T12:00:00Z", [announcedChange("Monday Model", "2026-10-19"), ...later]);
    assert.strictEqual(digest.week, "2026-10-19 to 2026-10-25");
    assert.deepStrictEqual(digest.deal_changes.map((c: { vendor: string }) => c.vendor), ["Monday Model"]);
    assert.strictEqual(digest.date_range, "2026-09-19 to 2026-10-19");
    assert.ok(digest.summary.startsWith("1 pricing change with a known effective date tracked in the past 30 days"), digest.summary);
    for (const c of later) {
      assert.ok(
        digest.upcoming_deadlines.some((d: { vendor: string; date: string }) => d.vendor === c.vendor && d.date === c.date),
        `${c.vendor} ${c.date} should be an upcoming deadline`
      );
    }
  });

  it("on a Wednesday holding three of the week's changes, reports the week up to today", () => {
    const digest = weeklyDigestAt("2026-10-21T12:00:00Z", [
      announcedChange("Monday Model", "2026-10-19"),
      announcedChange("Tuesday Model", "2026-10-20"),
      announcedChange("Wednesday Model", "2026-10-21"),
      announcedChange("Thursday Model", "2026-10-22"),
      announcedChange("Friday Model", "2026-10-23"),
    ]);
    assert.strictEqual(digest.week, "2026-10-19 to 2026-10-25");
    assert.strictEqual(digest.date_range, "2026-10-19 to 2026-10-21");
    assert.deepStrictEqual(
      digest.deal_changes.map((c: { vendor: string }) => c.vendor),
      ["Wednesday Model", "Tuesday Model", "Monday Model"]
    );
    assert.ok(digest.summary.startsWith("3 pricing changes with a known effective date tracked this week"), digest.summary);
  });

  it("opens its summary with the number of changes it actually returns", async () => {
    const { getWeeklyDigest } = await import("../dist/data.js");
    const digest = getWeeklyDigest();
    const opening = digest.deal_changes.length === 0
      ? "No pricing change"
      : `${digest.deal_changes.length} pricing change`;
    assert.ok(digest.summary.startsWith(opening), digest.summary);
    assert.ok(digest.summary.includes("with a known effective date"), digest.summary);
    if (digest.discovered_changes.length > 0) {
      assert.match(digest.summary, /recorded this week (has|have) no known effective date/);
    }
  });
});

describe("the feed corrects a published week with an entry of its own", () => {
  it("gives the correction an id no weekly entry can collide with", () => {
    assert.ok(FEED_CORRECTIONS.length > 0);
    for (const c of FEED_CORRECTIONS) {
      assert.ok(c.id.startsWith("urn:agentdeals:correction:"), c.id);
      assert.ok(!c.id.startsWith("urn:agentdeals:weekly-digest:"), c.id);
      assert.match(c.updated, /^\d{4}-\d{2}-\d{2}T/);
      assert.ok(c.summaryHtml.includes("<p>"), c.id);
    }
  });

  it("quotes the count it is correcting and names what replaced it", () => {
    const correction = FEED_CORRECTIONS.find((c) => c.id.includes("weekly-digest-2026-08-24"));
    assert.ok(correction, "the week of 2026-08-24 should carry a correction");
    assert.ok(correction!.summaryHtml.includes("154 developer tool pricing changes"), correction!.summaryHtml);
    assert.ok(correction!.summaryHtml.includes("2026-08-28"), correction!.summaryHtml);
    assert.ok(correction!.summaryHtml.includes("known effective date"), correction!.summaryHtml);
  });
});

describe("every weekly surface reports the same week", () => {
  let serverPort = 0;
  let serverInstant = 0;
  let proc: ChildProcess | null = null;

  function startHttpServer(timeZone = "UTC", instant = noonOn(Date.now())): Promise<ChildProcess> {
    serverInstant = instant;
    return new Promise((resolve, reject) => {
      const serverPath = path.join(REPO, "dist", "serve.js");
      const p = spawn("node", [serverPath], {
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, ...fixedClockEnv(instant), PORT: "0", BASE_URL: "http://127.0.0.1", TZ: timeZone },
      });
      const timeout = setTimeout(() => { p.kill("SIGKILL"); reject(new Error("Server startup timeout")); }, 20000);
      p.stderr!.on("data", (data: Buffer) => {
        const match = data.toString().match(/running on http:\/\/localhost:(\d+)/);
        if (match) { serverPort = parseInt(match[1], 10); clearTimeout(timeout); resolve(p); }
      });
      p.on("error", (err) => { clearTimeout(timeout); reject(err); });
    });
  }

  afterEach(() => {
    if (proc) { proc.kill("SIGKILL"); proc = null; }
  });

  it("publishes one count for the current week on the page and in the API", async () => {
    proc = await startHttpServer();
    const base = `http://127.0.0.1:${serverPort}`;
    const weekly = await (await fetch(`${base}/api/digest/weekly?limit=200`)).json() as {
      changes_in_week: number; discovered_in_week: number; headline: string;
    };
    const page = await (await fetch(`${base}/this-week`)).text();

    const headline = page.match(/<p class="tw-headline">([^<]+)<\/p>/)?.[1] ?? "";
    assert.match(headline, new RegExp(`(?:across )?${weekly.changes_in_week} developer tool pricing changes?`));
    if (weekly.discovered_in_week > 0) {
      const combined = weekly.changes_in_week + weekly.discovered_in_week;
      assert.ok(!page.includes(`across ${combined} developer tool pricing change`), "/this-week");
      assert.ok(page.includes(firstReadHeading(weekly.discovered_in_week)), "/this-week");
    } else {
      assert.ok(!page.includes("no known effective date"), "/this-week");
    }
  });

  it("keeps a corrected count out of every weekly entry and inside the entry correcting it", async () => {
    proc = await startHttpServer();
    const base = `http://127.0.0.1:${serverPort}`;
    const feed = await (await fetch(`${base}/feed.xml`)).text();

    const entries = feed.split("<entry>").slice(1);
    const corrections = entries.filter((e) => e.includes("urn:agentdeals:correction:"));
    const weeks = entries.filter((e) => !e.includes("urn:agentdeals:correction:"));

    for (const entry of weeks) {
      const id = entry.match(/<id>urn:agentdeals:weekly-digest:(\d{4}-\d{2}-\d{2})<\/id>/);
      assert.ok(id, "a weekly entry should name the week it covers");
      const digest = await digestForWeekStarting(id![1]);
      if (digest.discovered_in_week === 0) continue;
      assert.ok(
        !entry.includes(combinedCountPhrase(digest)),
        `/feed.xml weekly entry for ${digest.week_of}`
      );
    }

    assert.ok(FEED_CORRECTIONS.length > 0);
    for (const correction of FEED_CORRECTIONS) {
      await digestForWeekStarting(weekCorrectedBy(correction));
      const quoted = countCorrectedBy(correction);
      assert.ok(
        corrections.some((e) => e.includes(quoted)),
        `a corrected count should survive inside the entry correcting it: ${correction.id}`
      );
      assert.ok(
        !weeks.some((e) => e.includes(quoted)),
        `a corrected count should survive nowhere else: ${correction.id}`
      );
    }
  });

  it("carries a feed entry for each recent week that tracked a change, and for no other", async () => {
    proc = await startHttpServer();
    const base = `http://127.0.0.1:${serverPort}`;
    const feed = await (await fetch(`${base}/feed.xml`)).text();
    const dataModule = pathToFileURL(path.join(REPO, "dist", "data.js")).href;
    const run = spawnSync("node", ["-e", `import(${JSON.stringify(dataModule)}).then(m => process.stdout.write(JSON.stringify(Array.from({length: ${FEED_WEEKS}}, (_, i) => m.getFormattedWeeklyDigest(i, 50)))))`], {
      env: { ...process.env, ...fixedClockEnv(serverInstant), TZ: "UTC" }, encoding: "utf-8",
    });
    assert.strictEqual(run.status, 0, run.stderr);
    const digests = JSON.parse(run.stdout) as Array<{ week_of: string; top_changes: unknown[] }>;
    const expected = digests.filter(digest => digest.top_changes.length > 0).map(digest => `urn:agentdeals:weekly-digest:${digest.week_of}`);
    const served = [...feed.matchAll(/<id>(urn:agentdeals:weekly-digest:[^<]+)<\/id>/g)].map((m) => m[1]);
    assert.deepStrictEqual(served, expected);
  });

  it("counts the last thirty days on /changes the way the week is counted", async () => {
    proc = await startHttpServer();
    const base = `http://127.0.0.1:${serverPort}`;
    const changesPage = await (await fetch(`${base}/changes`)).text();
    const thirtyDaysAgo = new Date(serverInstant - 30 * 86400000).toISOString().slice(0, 10);
    const today = new Date(serverInstant).toISOString().slice(0, 10);
    const records = vendorChangesStillInForce(publishedChanges).filter(c => !statedShutdownWindowOf(c));
    const expected = changesInWindow(records as never[], { start: thirtyDaysAgo, end: today }).dated.length;
    const rendered = changesPage.match(/<div class="stat-value">(\d+)<\/div>\s*<div class="stat-label">Last 30 Days<\/div>/);
    assert.ok(rendered, "/changes should publish a Last 30 Days count");
    assert.strictEqual(parseInt(rendered![1], 10), expected);
  });

  it("labels the discovery batch on the archived week that holds it", async () => {
    proc = await startHttpServer();
    const base = `http://127.0.0.1:${serverPort}`;
    const digest = await digestForWeekStarting(ARCHIVED_BATCH_WEEK);
    assert.ok(digest.discovered_in_week > 0, "the archived week under test should hold a discovery batch");
    const week = await (await fetch(`${base}/digest/${ARCHIVED_BATCH_SLUG}`)).text();
    assert.ok(week.includes(`<strong>${digest.changes_in_week}</strong> change`), "the archived week should count its dated changes separately from stated deadlines");
    assert.ok(week.includes(firstReadHeading(digest.discovered_in_week)), "the archived week should name its discovery batch");
    assert.ok(
      !week.includes(`${changeCount(digest.changes_in_week + digest.discovered_in_week)} tracked in week`),
      "the archived week should not count the batch as changes"
    );
  });

  it("separates the two counts in the archive index", async () => {
    proc = await startHttpServer();
    const base = `http://127.0.0.1:${serverPort}`;
    const digest = await digestForWeekStarting(ARCHIVED_BATCH_WEEK);
    assert.ok(digest.discovered_in_week > 0, "the archived week under test should hold a discovery batch");
    const archive = await (await fetch(`${base}/digest/archive`)).text();
    assert.ok(
      archive.includes(`${changeCount(digest.changes_in_week)} + ${digest.discovered_in_week} first read`),
      "the archive should split the week it holds"
    );
    assert.ok(
      !archive.includes(changeCount(digest.changes_in_week + digest.discovered_in_week)),
      "the archive should not count the batch as changes"
    );
  });

  it("counts on each week page and in the archive only the changes the vendor made", async () => {
    proc = await startHttpServer();
    const base = `http://127.0.0.1:${serverPort}`;
    const archive = await (await fetch(`${base}/digest/archive`)).text();
    const weeks = weeksHoldingOurCorrections();
    assert.ok(weeks.length > 0, "the change log holds no correction of ours, so this proves nothing");
    for (const weekStart of weeks) {
      const digest = await digestForWeekStarting(weekStart);
      const slug = isoWeekSlug(weekStart);
      const page = await (await fetch(`${base}/digest/${slug}`)).text();
      const pageCount = page.match(/<p class="page-meta">[^<]*?\b(\d+) changes? tracked (?:in week|and)/);
      assert.ok(pageCount, `/digest/${slug} should state its count`);
      assert.strictEqual(parseInt(pageCount![1], 10), digest.changes_in_week, `/digest/${slug}`);
      const row = archive.match(new RegExp(`href="/digest/${slug}"><span class="week-label">[^<]*</span><span class="week-count">(\\d+) changes?`));
      assert.ok(row, `the archive should list ${slug}`);
      assert.strictEqual(parseInt(row![1], 10), digest.changes_in_week, `/digest/archive row for ${slug}`);
    }
  });

  it("files a change in the same week whatever zone the server clock is set to", async () => {
    const day = new Date().toISOString().slice(0, 10);
    const instant = Date.parse(`${day}T00:30:00Z`);
    proc = await startHttpServer("UTC", instant);
    const utc = await (await fetch(`http://127.0.0.1:${serverPort}/digest/archive`)).text();
    proc.kill("SIGKILL");
    proc = await startHttpServer("America/Los_Angeles", instant);
    const behindUtc = await (await fetch(`http://127.0.0.1:${serverPort}/digest/archive`)).text();
    assert.strictEqual(behindUtc, utc);
  });

  it("tells an API caller how many of its records carry an effective date", async () => {
    proc = await startHttpServer();
    const base = `http://127.0.0.1:${serverPort}`;
    const body = await (await fetch(`${base}/api/changes?since=2026-08-22&limit=10000`)).json() as {
      changes: Array<{ date_source: string }>;
      date_provenance: { event_dated: number; discovered: number; note: string };
    };
    const expectedDated = body.changes.filter(eventDated).length;
    const expectedDiscovered = body.changes.length - expectedDated;
    assert.ok(expectedDiscovered > 0, "the window should carry a discovery batch to report");
    assert.strictEqual(body.date_provenance.event_dated, expectedDated);
    assert.strictEqual(body.date_provenance.discovered, expectedDiscovered);
    const opening = expectedDiscovered === 1
      ? "1 change recorded in this window has no known effective date."
      : `${expectedDiscovered} changes recorded in this window have no known effective date.`;
    assert.ok(body.date_provenance.note.startsWith(opening), body.date_provenance.note);
  });

  it("keeps the dated count separate from deadlines on an archived week with no discovery batch", async () => {
    proc = await startHttpServer();
    const base = `http://127.0.0.1:${serverPort}`;
    const weekStart = await latestArchivedWeekWithChangesAndNoDiscoveryBatch();
    const digest = await digestForWeekStarting(weekStart);
    const slug = isoWeekSlug(weekStart);
    const week = await (await fetch(`${base}/digest/${slug}`)).text();
    const datedCount = Number(week.match(/<p class="page-meta">[^<]*?\b(\d+) changes? tracked (?:in week|and)/)?.[1]);
    assert.strictEqual(datedCount, digest.changes_in_week, `/digest/${slug} should count dated changes separately`);
    assert.ok(!week.includes("no known effective date"), `/digest/${slug} has no batch without a known effective date to report`);
  });
});
