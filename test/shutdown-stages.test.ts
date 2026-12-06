import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { nextShutdownDate, shutdownDates } from "../dist/shutdown-deadline.js";

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const stages = [
  { date: "2026-12-01", label: "First <stage> & pause" },
  { date: "2027-01-10", label: "Final stage" },
];
const fixture = {
  vendor: "Stage fixture", date: "2027-01-10", recorded_date: "2026-11-01",
  change_type: "product_deprecated", date_source: "vendor_page", listing_effect: "none",
  summary: "The fixture service shuts down in stages.", previous_state: "Available", current_state: "Shut down",
  source_url: "https://example.com/stages", category: "Developer Tools", impact: "high", alternatives: [],
  shutdown_stages: [...stages].reverse(),
};

function text(html: string): string {
  return html.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
}

function card(page: string, title: string, sourceUrl?: string): { html: string; section: string } {
  let section = "";
  for (const part of page.split(/(?=<h2 id=")|(?=<div class="shutdown-card")/)) {
    section = part.match(/^<h2 id="([^"]+)"/)?.[1] ?? section;
    if ((sourceUrl === undefined || part.includes(`href="${sourceUrl}"`)) && part.startsWith('<div class="shutdown-card"') && text(part.match(/<h3[^>]*>([\s\S]*?)<\/h3>/)?.[1] ?? "") === title) {
      return { html: part.split('<div class="shutdown-links">')[0], section };
    }
  }
  throw new Error(`Missing card: ${title}`);
}

async function pages(day: string, zone: string, changes?: string, index?: string, extraRoutes: string[] = []): Promise<Record<string, string>> {
  const child = spawn("node", ["--import", path.join(REPO, "scripts/shifted-clock.mjs"), path.join(REPO, "dist/serve.js")], {
    cwd: REPO, stdio: ["ignore", "ignore", "pipe"],
    env: { ...process.env, TZ: zone, PORT: "0", BASE_URL: "http://localhost", AGENTDEALS_REFERRAL_HEALTH: "off",
      AGENTDEALS_CLOCK_SHIFT_MS: String(Date.parse(`${day}T12:00:00Z`) - Date.now()),
      ...(changes ? { AGENTDEALS_CHANGES_PATH: changes } : {}), ...(index ? { AGENTDEALS_INDEX_PATH: index } : {}) },
  });
  try {
    const port = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Server startup timeout")), 30000);
      let stderr = "";
      child.stderr!.on("data", chunk => {
        stderr += chunk.toString();
        const match = stderr.match(/running on http:\/\/localhost:(\d+)/);
        if (match) { clearTimeout(timer); resolve(match[1]); }
      });
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("exit", code => { clearTimeout(timer); reject(new Error(`Server exited ${code}: ${stderr}`)); });
    });
    const result: Record<string, string> = {};
    for (const route of ["/shutdowns", "/deadlines", ...extraRoutes]) {
      const response = await fetch(`http://localhost:${port}${route}`);
      assert.equal(response.status, 200);
      result[route] = await response.text();
    }
    return result;
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      await new Promise<void>(resolve => { child.once("exit", () => resolve()); child.kill("SIGKILL"); });
    }
  }
}

describe("staged shutdown dates", () => {
  const entry = { deadline: "2027-01-10", stages: [...stages].reverse() };
  it("orders stages without changing their stored order", () => {
    assert.deepEqual(shutdownDates(entry), stages);
    assert.deepEqual(entry.stages, [...stages].reverse());
  });
  for (const [day, expected] of [["2026-11-14", "2026-12-01"], ["2026-12-01", "2026-12-01"], ["2026-12-02", "2027-01-10"], ["2027-01-10", "2027-01-10"], ["2027-01-11", "2027-01-10"]]) {
    it(`selects the pending date on ${day}`, () => assert.equal(nextShutdownDate(entry, day), expected));
  }
  it("moves through more than one earlier stage", () => {
    const middle = { date: "2026-12-15", label: "Middle stage" };
    const multiple = { ...entry, stages: [stages[1], middle, stages[0]] };
    assert.equal(nextShutdownDate(multiple, "2026-12-02"), middle.date);
    assert.equal(nextShutdownDate(multiple, middle.date), middle.date);
    assert.equal(nextShutdownDate(multiple, "2026-12-16"), stages[1].date);
  });
  it("retains the final date when no stages are supplied", () => {
    assert.deepEqual(shutdownDates({ deadline: entry.deadline }), [{ date: entry.deadline, label: "" }]);
  });
  it("retains the final date when a schedule omits it", () => {
    assert.deepEqual(shutdownDates({ ...entry, stages: [stages[0]] }), [{ date: entry.deadline, label: "" }]);
  });
});

describe("staged shutdown cards and deadline lists", () => {
  let scratch: string;
  let changes: string;
  let index: string;
  let initial: Record<string, string>;
  before(async () => {
    scratch = mkdtempSync(path.join(tmpdir(), "shutdown-stages-"));
    changes = path.join(scratch, "changes.json");
    index = path.join(scratch, "index.json");
    writeFileSync(changes, JSON.stringify({ changes: [fixture] }));
    writeFileSync(index, JSON.stringify({ offers: [] }));
    initial = await pages("2026-11-14", "UTC", changes, index);
  });
  after(() => { if (scratch) rmSync(scratch, { recursive: true, force: true }); });

  it("shows all sourced stages in the header and counts to the first", () => {
    const found = card(initial["/shutdowns"], fixture.vendor);
    assert.equal(found.section, "imminent");
    const header = found.html.split('<p class="shutdown-what">')[0];
    assert.match(text(header), /December 1, 2026 : First <stage> & pause/);
    assert.match(text(header), /January 10, 2027 : Final stage/);
    assert.ok(header.indexOf("December 1") < header.indexOf("January 10"));
    assert.match(header, /17 days left/);
    assert.equal((header.match(/class="days-badge"/g) ?? []).length, 1);
    assert.equal((header.match(/href="https:\/\/example.com\/stages"/g) ?? []).length, 2);
    assert.match(header, /First &lt;stage&gt; &amp; pause/);
  });
  it("puts each pending stage in its own month", () => {
    const months = initial["/shutdowns"].match(/<section aria-labelledby="by-month">([\s\S]*?)<\/section>/)![1];
    const december = months.match(/data-month="2026-12">([\s\S]*?)<\/li>/);
    const january = months.match(/data-month="2027-01">([\s\S]*?)<\/li>/);
    assert.ok(december);
    assert.ok(january);
    assert.match(text(december[1]), /Stage fixture: First <stage> & pause \(December 1\)/);
    assert.match(text(january[1]), /Stage fixture: Final stage \(January 10\)/);
  });
  it("lists the earlier stage in deadlines even when the summary names no date", () => {
    const page = initial["/deadlines"];
    assert.match(page, /2026-12-01/);
    assert.match(page, /2027-01-10/);
    assert.match(page, /https:\/\/example.com\/stages/);
  });
  for (const [day, date, badge, completed] of [
    ["2026-12-01", "December 1, 2026", "Today", false],
    ["2026-12-02", "January 10, 2027", "39 days left", false],
    ["2027-01-10", "January 10, 2027", "Today", false],
    ["2027-01-11", "December 1, 2026", "Completed", true],
  ] as const) {
    it(`advances the countdown and keeps passed stages on ${day}`, async () => {
      const response = await pages(day, "UTC", changes, index);
      const found = card(response["/shutdowns"], fixture.vendor);
      assert.equal(found.section === "completed", completed);
      const header = found.html.split('<p class="shutdown-what">')[0];
      assert.equal(header.match(/<span class="deadline-icon">[^<]*<\/span>\s*<span>([^<]+)<\/span>/)![1], date);
      assert.match(header, new RegExp(`>${badge}<`));
      if (day > "2026-12-01") assert.match(text(header), /December 1, 2026 : First <stage> & pause.*Completed/);
      if (completed) assert.doesNotMatch(response["/shutdowns"], /Stage fixture: Final stage \(January 10\)/);
    });
  }
  it("uses the same pending dates and month groups west of Greenwich", async () => {
    const west = await pages("2026-11-14", "America/Los_Angeles", changes, index);
    assert.equal(card(west["/shutdowns"], fixture.vendor).html, card(initial["/shutdowns"], fixture.vendor).html);
  });
  it("keeps a listing stage on the existing card without adding a duplicate", async () => {
    const listing = path.join(scratch, "listing.json");
    writeFileSync(listing, JSON.stringify({ offers: [{ vendor: fixture.vendor, category: fixture.category,
      description: "Stage fixture shuts down on December 1, 2026 and January 10, 2027.",
      tier: "Free", url: fixture.source_url, verifiedDate: "2026-11-01" }] }));
    const response = await pages("2026-11-14", "UTC", changes, listing);
    const titles = [...response["/shutdowns"].matchAll(/<h3[^>]*>([\s\S]*?)<\/h3>/g)].map(match => text(match[1]));
    assert.equal(titles.filter(title => title === fixture.vendor).length, 1);
    assert.match(text(card(response["/shutdowns"], fixture.vendor).html), /December 1, 2026/);
  });
  it("excludes stages whose source record is withdrawn or unconfirmed", async () => {
    const rejected = path.join(scratch, "rejected.json");
    writeFileSync(rejected, JSON.stringify({ changes: [
      { ...fixture, vendor: "Withdrawn stage", resolution: { state: "retracted", date: "2026-11-12", detail: "Withdrawn" } },
      { ...fixture, vendor: "Unconfirmed stage", archive_check: { checked: "2026-11-12", outcome: "no_usable_capture" } },
      { ...fixture, vendor: "Unsourced stage", source_url: "" },
    ] }));
    const response = await pages("2026-11-14", "UTC", rejected, index);
    for (const vendor of ["Withdrawn stage", "Unconfirmed stage", "Unsourced stage"]) {
      assert.ok(!response["/shutdowns"].includes(vendor));
      const december = response["/deadlines"].split('<div class="dl-card').filter(part => part.includes(vendor));
      assert.deepEqual(december.filter(part => part.includes('class="dl-date">2026-12-01<')), []);
    }
  });
  it("retains the three published schedules and source summaries", async () => {
    const live = await pages("2026-11-14", "UTC");
    const records = JSON.parse(readFileSync(path.join(REPO, "data/deal_changes.json"), "utf8")).changes;
    for (const [vendor, service, first, last] of [["Zeabur", "Zeabur", "December 1, 2026", "December 31, 2026"], ["Chroma", "Chroma Cloud", "December 7, 2026", "December 22, 2026"], ["Val Town", "Val Town", "December 10, 2026", "January 10, 2027"]]) {
      const record = records.find((value: { vendor: string; shutdown_stages?: unknown }) => value.vendor === vendor && value.shutdown_stages);
      assert.ok(record);
      const found = card(live["/shutdowns"], service, record.source_url);
      assert.equal(found.section, "imminent");
      const header = text(found.html.split('<p class="shutdown-what">')[0]);
      assert.ok(header.includes(first) && header.includes(last), header);
      assert.equal(text(found.html.match(/<p class="shutdown-what">([\s\S]*?)<\/p>/)![1]), record.summary);
    }
    assert.match(live["/deadlines"], /2026-12-01/);
  });
});

describe("shutdown windows on the tracker", () => {
  let scratch: string;
  let changes: string;
  let index: string;
  before(() => {
    scratch = mkdtempSync(path.join(tmpdir(), "shutdown-window-"));
    changes = path.join(scratch, "changes.json");
    index = path.join(scratch, "index.json");
    writeFileSync(changes, JSON.stringify({ changes: [{ ...fixture, shutdown_stages: undefined, listing_effect: "ends",
      shutdown_window: { label: "early 2027", starts_on: "2027-01-01" } }] }));
    writeFileSync(index, JSON.stringify({ offers: [{ vendor: fixture.vendor, category: fixture.category,
      description: "Stage fixture provides developer tools.", tier: "Free", url: fixture.source_url, verifiedDate: "2026-11-01" }] }));
  });
  after(() => { if (scratch) rmSync(scratch, { recursive: true, force: true }); });
  for (const day of ["2026-11-14", "2027-01-15", "2027-04-15"]) {
    it(`keeps the vendor window upcoming on ${day}`, async () => {
      const route = "/shutdowns/stage-fixture-early-2027-stage-fixture";
      const response = await pages(day, "UTC", changes, index, [route, "/vendor/stage-fixture", "/pricing-changes", "/changes", "/pricing-changes/feed.xml", "/expiring", "/", "/compare-tool", "/api/deadlines", "/api/compare?a=Stage%20fixture&b=Stage%20fixture", "/api/vendor-risk/Stage%20fixture"]);
      const found = card(response["/shutdowns"], fixture.vendor);
      assert.match(text(response[route]), /Stage fixture: early 2027 \(no day is given\)/);
      assert.match(text(response[route]), /Upcoming/);
      assert.equal(found.section, "upcoming-window");
      assert.match(text(found.html), /early 2027 \(no day is given\)/);
      assert.doesNotMatch(text(found.html), /January 1|days left|Completed/);
      assert.doesNotMatch(found.html, /days-badge/);
      const deadline = response["/deadlines"].split('<div class="dl-card ').slice(1).find(part => part.includes("The fixture service shuts down"));
      assert.ok(deadline);
      const deadlineCard = deadline.split('<div class="dl-card ')[0];
      assert.match(text(deadlineCard), /early 2027 \(no day is given\)/);
      assert.match(text(deadlineCard), /Upcoming/);
      assert.doesNotMatch(deadlineCard, /dl-countdown|2027-01-01/);
      const apiDeadline = JSON.parse(response["/api/deadlines"]).deadlines.find((entry: { vendor: string }) => entry.vendor === fixture.vendor);
      assert.equal(apiDeadline.date_label, "early 2027 (no day is given)");
      assert.deepEqual(apiDeadline.shutdown_window, { label: "early 2027", starts_on: "2027-01-01" });
      assert.equal(apiDeadline.countdown_days, null);
      const homeCard = response["/"].split('<div class="cs-entry">').slice(1).find(part => part.includes("The fixture service shuts down"));
      if (day === "2026-11-14") {
        assert.ok(homeCard);
        const entry = homeCard.split('<div class="cs-entry">')[0];
        assert.match(text(entry), /early 2027 \(no day is given\)/);
        assert.doesNotMatch(entry, /cs-countdown|2027-01-01|in \d+ days/);
      }
      const elements = new Map<string, { innerHTML: string; style: object; value: string }>();
      const document = { getElementById(id: string) { if (!elements.has(id)) elements.set(id, { innerHTML: "", style: {}, value: "" }); return elements.get(id); } };
      const FixedDate = class extends Date { constructor(...args: [] | [string]) { super(...(args.length ? args : [`${day}T12:00:00Z`] as [string])); } };
      const context = vm.createContext({ document, Date: FixedDate, URLSearchParams, window: { location: { search: "" } }, history: {}, navigator: {}, console });
      const script = [...response["/compare-tool"].matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).find(s => s.includes("function renderComparison("));
      assert.ok(script);
      vm.runInContext(script, context);
      const comparison = JSON.parse(response["/api/compare?a=Stage%20fixture&b=Stage%20fixture"]);
      (context.renderComparison as (data: unknown) => void)(comparison);
      const rendered = elements.get("results")!.innerHTML;
      const upcoming = rendered.split(">Upcoming Changes</strong>")[1] ?? "";
      assert.match(upcoming, /effective early 2027 \(no day is given\)/);
      assert.match(upcoming, /The fixture service shuts down/);
      assert.doesNotMatch(rendered, /effective 2027-01-10/);
      const single = JSON.parse(response["/api/vendor-risk/Stage%20fixture"]);
      assert.equal(single.changes[0].date_meaning, "effective");
      (context.renderSingleVendor as (data: unknown) => void)(single);
      const singleRendered = elements.get("results")!.innerHTML;
      assert.match(singleRendered.split(">Upcoming Changes</strong>")[1] ?? "", /effective early 2027 \(no day is given\)/);
      assert.doesNotMatch(singleRendered, /effective 2027-01-10/);
      const change = { ...fixture, shutdown_window: { label: "early 2027", starts_on: "2027-01-01" }, date_meaning: "effective" };
      const riskCard = (context.renderVendorCard as (data: unknown) => string)({ vendor: fixture.vendor, category: fixture.category, tier: "Free", description: "", risk_level: "caution", risk_cause: change, deal_changes: [change] });
      assert.match(riskCard, /early 2027 \(no day is given\)/);
      assert.doesNotMatch(riskCard, /2027-01-10/);

      const expiring = response["/expiring"];
      const expiringCard = expiring.split('<div class="exp-entry').slice(1).find(part => part.includes("The fixture service shuts down"));
      assert.ok(expiringCard);
      assert.match(text(expiringCard.split('<div class="exp-entry')[0]), /early 2027 \(no day is given\)/);
      assert.doesNotMatch(expiringCard.split('<div class="exp-entry')[0], /exp-countdown|2027-01-01/);
      const expiringList = JSON.parse(expiring.match(/<script type="application\/ld\+json">(.*?)<\/script>/)![1]);
      const expiringItem = expiringList.itemListElement.find((entry: { item: { headline: string } }) => entry.item.headline.includes(fixture.vendor));
      assert.ok(expiringItem);
      assert.equal(expiringItem.item.datePublished, undefined);
      const list = JSON.parse(response["/deadlines"].match(/<script type="application\/ld\+json">(.*?)<\/script>/)![1]);
      const item = list.itemListElement.find((entry: { item: { headline: string } }) => entry.item.headline.includes(fixture.vendor));
      assert.ok(item);
      assert.equal(item.item.datePublished, undefined);
      for (const page of ["/vendor/stage-fixture", "/pricing-changes"]) {
        assert.match(text(response[page]), /effective early 2027 \(no day is given\)/);
        assert.doesNotMatch(text(response[page]), /effective 2027-01-10/);
      }
      assert.match(response["/pricing-changes/feed.xml"], /effective early 2027 \(no day is given\)/);
      assert.doesNotMatch(response["/pricing-changes/feed.xml"], /<ad:effective_date>/);
      const pricingUpcoming = response["/pricing-changes"].split('id="upcoming"')[1]?.split('<template id="upcoming-timeline-end"')[0] ?? "";
      assert.match(text(pricingUpcoming), /Stage fixture/);
      assert.match(pricingUpcoming, /pc-upcoming-badge/);
      assert.match(pricingUpcoming, /id="stage-fixture-2027-01-10"/);
      const changesUpcoming = response["/changes"].split('id="upcoming"')[1]?.split('<template id="upcoming-timeline-end"')[0] ?? "";
      assert.match(changesUpcoming, /chg-entry chg-upcoming/);
      assert.match(text(changesUpcoming), /effective early 2027 \(no day is given\)/);
      assert.match(text(response["/pricing-changes"]), /window and no day stays here until a dated record replaces it/);
      const vendorUpcoming = response["/vendor/stage-fixture"].split('<h3>Upcoming, soonest first</h3>')[1]?.split('<h3>Past, latest first</h3>')[0] ?? "";
      assert.match(text(vendorUpcoming), /Stage fixture|The fixture service shuts down/);
    });
  }
});

it("shows the stated window in a comparison FAQ", async () => {
  const scratch = mkdtempSync(path.join(tmpdir(), "comparison-window-"));
  try {
    const changes = path.join(scratch, "changes.json");
    writeFileSync(changes, JSON.stringify({ changes: [{ ...fixture, vendor: "Supabase", change_type: "limits_reduced", listing_effect: "narrows", shutdown_stages: undefined, shutdown_window: { label: "early 2027", starts_on: "2027-01-01" } }] }));
    const response = await pages("2027-01-15", "UTC", changes, undefined, ["/compare/supabase-vs-firebase"]);
    const html = text(response["/compare/supabase-vs-firebase"]);
    assert.match(html, /on a record effective early 2027 \(no day is given\)/);
    assert.doesNotMatch(html, /on a record dated 2027-01-10/);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

it("keeps a windowed reduction in the deadlines API without a countdown", async () => {
  const scratch = mkdtempSync(path.join(tmpdir(), "reduction-window-"));
  try {
    const changes = path.join(scratch, "changes.json");
    writeFileSync(changes, JSON.stringify({ changes: [{ ...fixture, change_type: "limits_reduced", shutdown_stages: undefined, shutdown_window: { label: "early 2027", starts_on: "2027-01-01" } }] }));
    for (const day of ["2026-11-14", "2027-04-15"]) {
      const response = await pages(day, "UTC", changes, undefined, ["/api/deadlines"]);
      const entries = JSON.parse(response["/api/deadlines"]).deadlines.filter((entry: { vendor: string }) => entry.vendor === fixture.vendor);
      assert.equal(entries.length, 1);
      assert.equal(entries[0].date_label, "early 2027 (no day is given)");
      assert.equal(entries[0].countdown_days, null);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

it("shows windowed disclosures in recommendations without a fabricated day", async () => {
  const scratch = mkdtempSync(path.join(tmpdir(), "recommendation-window-"));
  try {
    const changes = path.join(scratch, "changes.json");
    const index = path.join(scratch, "index.json");
    const original = JSON.parse(readFileSync(path.join(REPO, "data/index.json"), "utf8"));
    original.offers = original.offers.filter((offer: { vendor: string }) => offer.vendor === "Supabase");
    assert.ok(original.offers.length > 0);
    writeFileSync(index, JSON.stringify(original));
    writeFileSync(changes, JSON.stringify({ changes: [{ ...fixture, vendor: "Supabase", date: "2026-12-31", change_type: "limits_reduced", listing_effect: "narrows", shutdown_stages: undefined, shutdown_window: { label: "early 2027", starts_on: "2027-01-01" } }] }));
    const route = "/api/stack?use_case=database&requirements=database";
    const response = await pages("2027-01-15", "UTC", changes, index, ["/best/free-databases", route]);
    const html = response["/best/free-databases"];
    const disclosures = [...html.matchAll(/<div class="best-disclosure">([\s\S]*?)<\/div>/g)].map(match => text(match[1]));
    assert.ok(disclosures.some(disclosure => /early 2027 \(no day is given\)/.test(disclosure) && /fixture service/.test(disclosure)));
    assert.ok(disclosures.every(disclosure => !disclosure.includes("2026-12-31")));
    const result = JSON.parse(response[route]);
    const warning = result.risk_warnings.find((value: string) => value.includes("fixture service"));
    assert.match(warning, /Supabase.*early 2027 \(no day is given\)/);
    assert.doesNotMatch(warning, /2026-12-31/);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

it("does not supersede a price lineup with an undated window", async () => {
  const scratch = mkdtempSync(path.join(tmpdir(), "lineup-window-"));
  try {
    const changes = path.join(scratch, "changes.json");
    writeFileSync(changes, JSON.stringify({ changes: [
      { ...fixture, vendor: "Cursor", date: "2026-03-01", change_type: "pricing_restructured", summary: "Earlier lineup $10 and $20.", shutdown_stages: undefined },
      { ...fixture, vendor: "Cursor", date: "2026-12-31", change_type: "pricing_restructured", summary: "Window lineup $15 and $25.", shutdown_stages: undefined, shutdown_window: { label: "early 2027", starts_on: "2027-01-01" } },
    ] }));
    const response = await pages("2027-01-15", "UTC", changes, undefined, ["/ai-coding-tools-pricing"]);
    const html = response["/ai-coding-tools-pricing"];
    const row = [...html.matchAll(/<tr[^>]*>[\s\S]*?<\/tr>/g)].map(match => match[0]).find(part => part.includes("Earlier lineup"));
    assert.ok(row);
    assert.doesNotMatch(text(row), /Superseded by our/);
    assert.match(text(html), /early 2027 \(no day is given\).*Window lineup/);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

it("keeps the window sorting day out of page-review results", async () => {
  const scratch = mkdtempSync(path.join(tmpdir(), "page-review-window-"));
  try {
    const changes = path.join(scratch, "changes.json");
    writeFileSync(changes, JSON.stringify({ changes: [{ ...fixture, vendor: "Supabase", date: "2026-12-31", shutdown_stages: undefined, shutdown_window: { label: "early 2027", starts_on: "2027-01-01" } }] }));
    const response = await pages("2027-01-15", "UTC", changes, undefined, ["/api/page-reviews"]);
    const report = JSON.parse(response["/api/page-reviews"]);
    assert.ok(report.pages.some((page: { vendors_asserted: string[] }) => page.vendors_asserted.includes("supabase")));
    for (const page of report.pages) {
      for (const finding of [...page.verdict_records_changed_since_review, ...page.records_changed_since_read]) {
        assert.notEqual(finding.slug, "supabase");
      }
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

it("shows window labels in stack health results", async () => {
  const scratch = mkdtempSync(path.join(tmpdir(), "stack-window-"));
  try {
    const changes = path.join(scratch, "changes.json");
    const index = path.join(scratch, "index.json");
    writeFileSync(changes, JSON.stringify({ changes: [{ ...fixture, change_type: "limits_reduced", shutdown_stages: undefined, shutdown_window: { label: "early 2027", starts_on: "2027-01-01" } }] }));
    writeFileSync(index, JSON.stringify({ offers: [{ vendor: fixture.vendor, category: fixture.category, description: "Developer tools", tier: "Free", url: fixture.source_url, verifiedDate: "2027-01-15" }] }));
    const response = await pages("2027-01-15", "UTC", changes, index, ["/stack-check", "/api/audit-stack?services=Stage%20fixture"]);
    const result = JSON.parse(response["/api/audit-stack?services=Stage%20fixture"]);
    assert.equal(result.services[0].recent_changes[0].shutdown_window.label, "early 2027");
    const elements = new Map<string, { innerHTML: string; style: object; textContent: string; disabled: boolean }>();
    const document = {
      getElementById(id: string) { if (!elements.has(id)) elements.set(id, { innerHTML: "", style: {}, textContent: "", disabled: false }); return elements.get(id); },
      createElement() { return { set textContent(value: string) { this.innerHTML = value; }, innerHTML: "" }; },
    };
    const context = vm.createContext({ document, URLSearchParams, window: { location: { search: "", origin: "http://localhost" } }, history: {}, navigator: {}, console });
    const script = [...response["/stack-check"].matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).find(s => s.includes("function renderResults("));
    assert.ok(script);
    vm.runInContext(script, context);
    result.services[0].risk_level = "caution";
    result.services[0].risk_cause = result.services[0].recent_changes[0];
    (context.renderResults as (data: unknown, names: string[]) => void)(result, [fixture.vendor]);
    const rendered = elements.get("service-cards")!.innerHTML;
    assert.equal((rendered.match(/early 2027 \(no day is given\)/g) ?? []).length, 2);
    assert.doesNotMatch(rendered, /2027-01-10/);
    result.services[0].risk_cause.shutdown_window = undefined;
    (context.renderResults as (data: unknown, names: string[]) => void)(result, [fixture.vendor]);
    assert.match(elements.get("service-cards")!.innerHTML, /2027-01-10/);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

it("does not assign a window to the stored day's monthly report", async () => {
  const scratch = mkdtempSync(path.join(tmpdir(), "report-window-"));
  try {
    const changes = path.join(scratch, "changes.json");
    writeFileSync(changes, JSON.stringify({ changes: [
      { ...fixture, date: "2026-12-31", shutdown_stages: undefined, shutdown_window: { label: "early 2027", starts_on: "2027-01-01" } },
      { ...fixture, vendor: "Dated control", date: "2026-12-15", shutdown_stages: undefined, summary: "A dated control changes." },
    ] }));
    const response = await pages("2027-04-15", "UTC", changes, undefined, ["/reports/2026-12"]);
    assert.doesNotMatch(text(response["/reports/2026-12"]), /early 2027|Stage fixture/);
    assert.match(text(response["/reports/2026-12"]), /Dated control/);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

it("keeps windows out of quarterly reports and dated change counts", async () => {
  const scratch = mkdtempSync(path.join(tmpdir(), "quarter-window-"));
  try {
    const changes = path.join(scratch, "changes.json");
    writeFileSync(changes, JSON.stringify({ changes: [
      { ...fixture, vendor: "Quarter window", date: "2026-03-31", shutdown_stages: undefined, shutdown_window: { label: "early 2026", starts_on: "2026-04-01" } },
      { ...fixture, vendor: "Q2 window", date: "2026-04-15", shutdown_stages: undefined, shutdown_window: { label: "spring 2026", starts_on: "2026-04-01" } },
      { ...fixture, vendor: "Dated control", date: "2026-04-14", shutdown_stages: undefined, summary: "A dated control changes." },
      { ...fixture, vendor: "Future control", date: "2026-05-01", shutdown_stages: undefined },
    ] }));
    const response = await pages("2026-04-15", "UTC", changes, undefined, ["/q1-2026-developer-pricing-report", "/q2-pricing-preview-2026", "/changes", "/pricing-changes", "/digest/2026-w16", "/digest/archive"]);
    assert.doesNotMatch(text(response["/q1-2026-developer-pricing-report"]), /Quarter window|Q2 window/);
    assert.match(text(response["/q1-2026-developer-pricing-report"]), /Dated control/);
    assert.doesNotMatch(text(response["/q2-pricing-preview-2026"]), /Quarter window|Q2 window/);
    assert.match(text(response["/q2-pricing-preview-2026"]), /Dated control/);
    assert.match(response["/changes"], /<div class="stat-value">1<\/div>\s*<div class="stat-label">Last 30 Days/);
    assert.match(response["/pricing-changes"], /<div class="stat-value">1<\/div>\s*<div class="stat-label">This Month/);
    const highImpact = response["/digest/2026-w16"].split("High Impact (1)")[1].split("Deadlines stated for")[0];
    assert.doesNotMatch(text(highImpact), /Q2 window/);
    assert.match(text(highImpact), /Dated control/);
    assert.match(response["/digest/archive"], /\/digest\/2026-w16[^]*?week-count">1 change</);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

it("keeps a window on an event page when its stored date predates the recent updates cutoff", async () => {
  const scratch = mkdtempSync(path.join(tmpdir(), "event-window-"));
  try {
    const changes = path.join(scratch, "changes.json");
    writeFileSync(changes, JSON.stringify({ changes: [
      { ...fixture, vendor: "Google window fixture", date: "2026-03-31", shutdown_stages: undefined, shutdown_window: { label: "early 2027", starts_on: "2027-01-01" } },
      { ...fixture, vendor: "Google dated fixture", date: "2026-04-01", shutdown_stages: undefined, summary: "A dated event control." },
    ] }));
    for (const day of ["2026-11-14", "2027-04-15"]) {
      const response = await pages(day, "UTC", changes, undefined, ["/events/google-cloud-next-2026"]);
      const event = response["/events/google-cloud-next-2026"];
      const upcoming = event.split('<h2 id="upcoming-changes">')[1];
      assert.ok(upcoming);
      assert.match(text(upcoming), /Google window fixture.*early 2027 \(no day is given\)/);
      assert.doesNotMatch(text(upcoming), /Google dated fixture/);
      assert.match(text(event), /Google dated fixture/);
    }
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

it("counts a dated retirement preview only once in the change timeline", async () => {
  const scratch = mkdtempSync(path.join(tmpdir(), "retirement-count-"));
  try {
    const changes = path.join(scratch, "changes.json");
    writeFileSync(changes, JSON.stringify({ changes: [
      { ...fixture, date: "2026-11-01", discontinued_date: "2027-01-10", shutdown_stages: undefined },
      { ...fixture, vendor: "Window control", date: "2026-12-31", discontinued_date: undefined, shutdown_stages: undefined, shutdown_window: { label: "early 2027", starts_on: "2027-01-01" } },
    ] }));
    const response = await pages("2026-12-01", "UTC", changes, undefined, ["/changes"]);
    const timeline = response["/changes"];
    assert.equal((timeline.match(/<div class="chg-entry/g) ?? []).length, 2);
    assert.match(timeline, /class="chg-preview/);
    const list = [...timeline.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(match => JSON.parse(match[1])).find(node => node["@type"] === "ItemList");
    assert.equal(list.numberOfItems, 2);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

it("keeps undated windows out of scorecard chronology and identifies them on the risk page", async () => {
  const { trackedSinceGrading, negativesSinceGrading, scorecard, lastChangeShown } = await import("../dist/risk-scorecard.js");
  const entry = { vendor: "Supabase", risk: "medium" as const, category: "Databases", reasoning: "", graded: "2026-11-15", lastChange: "2027-01-01", changeType: "limits_reduced" };
  const window = { ...fixture, vendor: "Supabase", date: "2027-01-01", change_type: "limits_reduced", shutdown_stages: undefined, shutdown_window: { label: "early 2027", starts_on: "2027-01-01" } };
  const dated = { ...window, date: "2026-12-01", shutdown_window: undefined };
  for (const grade of ["2026-11-15", "2027-01-15", "2027-05-01"]) {
    const graded = { ...entry, graded: grade };
    assert.equal(trackedSinceGrading(graded, [window]).length, 0);
    assert.equal(negativesSinceGrading(graded, [window]).length, 0);
    assert.equal(scorecard([graded], [window]).find((band: { grade: string }) => band.grade === "medium")!.rate, 0);
    assert.equal(lastChangeShown(graded, [window], "2027-05-01"), null);
  }
  assert.equal(negativesSinceGrading(entry, [dated]).length, 1);
  const scratch = mkdtempSync(path.join(tmpdir(), "risk-window-"));
  try {
    const changes = path.join(scratch, "changes.json");
    writeFileSync(changes, JSON.stringify({ changes: [window] }));
    const response = await pages("2027-04-15", "UTC", changes, undefined, ["/free-tier-risk"]);
    const html = text(response["/free-tier-risk"]);
    assert.match(html, /early 2027 \(no day is given\).*not scored.*no effective day is given/);
    assert.match(html, /A window cannot establish whether the change took effect after the grade/);
    assert.doesNotMatch(html, /2027-01-01/);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

it("excludes undated windows from risk patterns and dated tracker counts", async () => {
  const scratch = mkdtempSync(path.join(tmpdir(), "risk-pattern-window-"));
  try {
    const changes = path.join(scratch, "changes.json");
    const window = { ...fixture, vendor: "Window fixture", date: "2026-03-01", change_type: "limits_reduced", shutdown_stages: undefined, shutdown_window: { label: "early 2026", starts_on: "2026-01-01" } };
    const dated = { ...window, vendor: "Dated fixture", date: "2026-03-02", shutdown_window: undefined };
    writeFileSync(changes, JSON.stringify({ changes: [window, dated] }));
    const response = await pages("2027-04-15", "UTC", changes, undefined, ["/free-tier-risk", "/free-tier-tracker", "/state-of-free-tiers"]);
    const report = response["/state-of-free-tiers"];
    assert.match(text(report), /1 negative vs 0 positive/);
    assert.match(text(report), /Of 1 tracked changes excluding windows with no effective day, 1 \(100%\)/);
    const squeeze = report.split("The Free Tier Squeeze")[1].split("The Bright Spots")[0];
    assert.match(text(squeeze), /Dated fixture/);
    assert.doesNotMatch(text(squeeze), /Window fixture/);
    const category = report.split("Category Erosion")[1].split("</table>")[0];
    assert.match(category, /<td style="text-align:right;color:#f85149;font-weight:600">1<\/td>/);
    assert.match(text(report), /direction counts exclude windows with no effective day/);
    assert.match(text(report), /tracked with a date or stated window/);
    const risk = response["/free-tier-risk"];
    assert.match(text(risk), /We track 1 dated pricing changes/);
    assert.match(text(risk), /1 negative changes.*0 positive changes/);
    assert.match(text(risk), /Based on 1 tracked changes across all categories/);
    assert.match(risk, /title="Negative: 1"/);
    assert.match(text(risk), /Windows without an effective day are excluded from these pattern and category counts/);
    const tracker = text(response["/free-tier-tracker"]);
    assert.match(tracker, /1 Total Q1 Changes/);
    assert.match(tracker, /Dated fixture/);
    assert.doesNotMatch(tracker, /Window fixture/);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
