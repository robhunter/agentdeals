import { describe, it, before, after } from "node:test";
import assert from "node:assert";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertCoversPopulation, assertPopulationFloor, vendorsInTheCatalogue, categoriesInTheCatalogue } from "./population-floor.ts";
import { NAMED_SUBSET_RULE, NAMED_SUBSET_FIELD_RULE, CRITERIA_PATH, wholeRankedOrderList } from "../dist/ranking.js";
import { toSlug } from "../dist/slug.js";
import {
  loadOffers,
  changesTheVendorMade,
  loadDealChanges,
  enrichOffers,
  getOfferDetails,
  checkVendorRisk,
  A_COMPLETE_LOG_NOTICE,
  A_DEMOTION_IN_FORCE_RULE,
  NO_DEMOTION_IN_FORCE_RULE,
  RECENT_CHANGE_WINDOW_DAYS,
  VERDICT_WINDOW_DAYS,
  stablePicksAmong,
} from "../dist/data.js";
import { substitutesFor } from "../dist/product-role.js";
import { changeTouchesTheListing } from "../dist/product-deprecation.js";
import { deadlineTextsOf, statedDeadlines } from "../dist/stated-deadlines.js";
import { recordsStillInForce } from "../dist/change-resolution.js";
import { A_DATED_HEADING_MARKER, A_DATED_SECTION_MARKER, ANNOUNCED_HEADING } from "../dist/change-dates.js";
import { NOTHING_CHANGING_SOON_HTML, RECENT_CHANGES_ON_THE_HOME_PAGE, UPCOMING_DEADLINES_ON_THE_HOME_PAGE, atMostShownHere, onlyTheMostRecentShown } from "../dist/homepage-claims.js";
import { CUTS_THIS_YEAR_HEADING } from "../dist/free-tier-tracker.js";
import { COMING_UP_HEADING } from "../dist/coming-up.js";
import { monthHeadingLabel } from "../dist/change-log-sections.js";
import { currentYearLabel } from "../dist/pricing-guide-title.js";
import { UPCOMING_CHANGES_INTRO } from "../dist/upcoming-changes.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(__dirname, "..");
const A_DAY_IN_MS = 86400000;
const DEMOTED_HEADING = "Demoted — and exactly why";
const QUALIFIED_HEADING = "Quick Comparison";
const STATED_COUNTS = /([\d,]+) offers? meets? the criteria and ([\d,]+) offers? (?:is|are) demoted with a named reason/;
const CHANGES_STATED = /(?:across )?([\d,]+) developer tool pricing changes? tracked this week|across ([\d,]+) developer tool pricing changes?/;
const CHANGE_SECTION = /^(?:Scheduled this week|Biggest Losses|Bright Spots|Other Notable Changes) \(([\d,]+)\)$/;
const A_DATE = /\b\d{4}-\d{2}-\d{2}\b/;
const A_MONTH = "(?:January|February|March|April|May|June|July|August|September|October|November|December)";
const A_RANGE_OF_DAYS = new RegExp(`\\b${A_MONTH} \\d{1,2}(?:\u2013| \u2013 ${A_MONTH} )\\d{1,2}, \\d{4}\\b`);
const EVERY_DATE = new RegExp(A_DATE.source, "g");
const A_ROLLING_WINDOW = /\bin the last \d+ days?\b|\bunconfirmed in \d+ days\b|\bthis week\b/i;
const A_SENTENCE = /[^.!?]+[.!?]*/g;
const A_RUN_OF_DIGITS = /\d[\d,]*/g;
const LISTING_BASIS = /Of those, /;
const HOLDS_IN_ALL = /We hold ([\d,]+) /;
const EVERY_HELD_COUNT = new RegExp(HOLDS_IN_ALL.source, "g");
const CARRY_NO_DEMERIT = /([\d,]+) carr(?:y|ies) no recorded demerit/;
const DEMOTED_IN_BASIS = /([\d,]+) (?:is|are) demoted with the reason named/;
const GATED_IN_BASIS = /([\d,]+) (?:is|are) listed last behind a stated gate/;
const RECOUNTED_ELSEWHERE = [LISTING_BASIS, HOLDS_IN_ALL, STATED_COUNTS, CHANGES_STATED];
const PAGES_DATING_A_DEMOTION_FLOOR = 30;
const ROLLING_VERDICT_HEADINGS = ["At-Risk Vendors", "Stable Picks"];
const CLOCK_BASE_DAYS = Number(process.env.AGENTDEALS_CLOCK_BASE_DAYS ?? 0);
const OBSERVED_FAQ_TRANSITIONS: { before: string; after: string }[] = JSON.parse(readFileSync(path.join(__dirname, "fixtures/overnight-faq-2026-12-10.json"), "utf8"));

interface Surfaces {
  day: string;
  subjectChanges: { vendor: string; heading: string; date: string; summary: string; upcoming: boolean; historyLink: boolean }[];
  listingRows: { vendor: string; name: string; terms: string; retirement: string | null }[];
  timelineEntries: { heading: string; vendor: string; date: string }[];
  timelineAlternatives: { heading: string; vendor: string; owner: string; date: string }[];
  upcomingDeclaresMonthMove: boolean;
  upcomingOverflowDate: string | null;
  upcomingDeclaresNotInEffect: boolean;
  title: string | null;
  regions: Record<string, string[]>;
  vendors: string[];
  vendorSequence: string[];
  demotedHeadingFound: boolean;
  headings: string[];
  windowedHeadings: string[];
  datedHeadings: string[];
  datedCitationHeadings: string[];
  destinationsOf: Record<string, string[]>;
  quotedDateVendors: Record<string, string[]>;
  headingAtAnchor: Record<string, string>;
  completeLogHeadings: string[];
  headingsSayingNothingQualifies: string[];
  datesBehindEachDemotion: Record<string, string[]>;
  metaDescription: string | null;
  itemListEntries: { name: string; url: string | null }[];
  faqAnswers: string[];
  statedCounts: { qualified: number; demoted: number } | null;
  offersHeld: number[];
  changesStated: number | null;
  changesListed: number;
}

function startServer(inventoryOut: string, clockShiftMs: number): Promise<{ proc: ChildProcess; base: string }> {
  return new Promise((resolve, reject) => {
    const args = clockShiftMs ? ["--import", path.join(REPO, "scripts", "shifted-clock.mjs")] : [];
    const proc = spawn("node", [...args, path.join(REPO, "dist", "serve.js")], {
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        TZ: "UTC",
        PORT: "0",
        BASE_URL: "http://localhost",
        AGENTDEALS_PAGE_INVENTORY_OUT: inventoryOut,
        AGENTDEALS_CLOCK_SHIFT_MS: String(clockShiftMs),
      },
    });
    const timeout = setTimeout(() => {
      proc.kill();
      reject(new Error("Server startup timeout"));
    }, 60000);
    proc.stderr!.on("data", (data: Buffer) => {
      const match = data.toString().match(/running on http:\/\/localhost:(\d+)/);
      if (match) {
        clearTimeout(timeout);
        resolve({ proc, base: `http://localhost:${match[1]}` });
      }
    });
    proc.on("error", err => {
      clearTimeout(timeout);
      reject(err);
    });
    proc.on("exit", code => {
      clearTimeout(timeout);
      reject(new Error(`The server exited with status ${code} before reporting a port`));
    });
  });
}

function decodeEntities(text: string): string {
  return text
    .replace(/&mdash;/g, "—")
    .replace(/&ndash;/g, "–")
    .replace(/&minus;/g, "−")
    .replace(/&rsaquo;/g, "›")
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function asCount(text: string): number {
  return Number(text.replace(/,/g, ""));
}

function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim();
}

const A_CHANGED_MARKER = /<a\b[^>]*href="\/(?:vendor\/[a-z0-9-]+#changes|changes#vendor-[a-z0-9-]+)"[^>]*>CHANGED [A-Z]{3} \d{1,2}<\/a>/g;

function headingsOf(html: string): { at: number; text: string; level: number }[] {
  return [...html.matchAll(/<h([1-4])[^>]*>([\s\S]*?)<\/h[1-4]>/g)].map(m => ({
    at: m.index!,
    text: stripTags(m[2]!.replace(A_CHANGED_MARKER, "")),
    level: Number(m[1]!),
  }));
}

function paragraphAround(body: string, at: number): string {
  const open = body.lastIndexOf("<p", at);
  const close = body.indexOf("</p>", at);
  if (open === -1 || close === -1) return "";
  return body.slice(open, close);
}

function headingsADeclarationCovers(body: string, at: number): string[] {
  const headings = headingsOf(body);
  const own = headings.filter(heading => heading.at < at).pop();
  if (!own) return [];
  const covered = [own.text];
  for (const heading of headings) {
    if (heading.at <= own.at) continue;
    if (heading.level <= own.level) break;
    covered.push(heading.text);
  }
  return covered;
}

interface Declaration {
  headings: string[];
  destinations: string[];
}

function declarationsOf(body: string, marker: string): Declaration[] {
  const found: Declaration[] = [];
  for (let at = body.indexOf(marker); at !== -1; at = body.indexOf(marker, at + 1)) {
    const destinations = [...paragraphAround(body, at).matchAll(/href="([^"]+)"/g)].map(m => m[1]!);
    if (destinations.length === 0) continue;
    found.push({ headings: headingsADeclarationCovers(body, at), destinations });
  }
  return found;
}

function headingAtEachAnchor(body: string): Record<string, string> {
  const headings = headingsOf(body);
  const resolved: Record<string, string> = {};
  for (const anchor of body.matchAll(/\sid="([^"]+)"/g)) {
    const name = anchor[1]!;
    if (name in resolved) continue;
    const tagStart = body.lastIndexOf("<", anchor.index!);
    const own = headings.find(heading => heading.at === tagStart);
    const next = own ?? headings.find(heading => heading.at >= tagStart);
    if (next) resolved[name] = next.text;
  }
  return resolved;
}

const A_DATE_IN_A_HEADING = /\b(?:\d{4}-\d{2}-\d{2}|[A-Z]{3} \d{1,2}|\d{1,2} [A-Z][a-z]{2,8} \d{4}|[A-Z][a-z]{2,8} \d{1,2},? \d{4})\b/g;

function withoutItsDate(heading: string): string {
  return heading.replace(A_DATE_IN_A_HEADING, "").replace(/\s+/g, " ").trim();
}

interface SectionGroupedByADate {
  page: string;
  heading: string;
  served: "always" | "when it holds one";
}

const SECTIONS_GROUPED_BY_A_DATE: SectionGroupedByADate[] = [
  { page: "/", heading: "Recent pricing changes", served: "always" },
  { page: "/ci-cd-pricing", heading: "Category Breakdown", served: "always" },
  { page: "/deadlines", heading: "Developer Tool Deadline Tracker", served: "always" },
  { page: "/expiring", heading: "Upcoming Free Tier Changes", served: "always" },
  { page: "/shutdowns", heading: "Developer Tool Shutdown Tracker 2026", served: "always" },
  { page: "/free-tier-tracker", heading: CUTS_THIS_YEAR_HEADING, served: "always" },
  { page: "/", heading: "Upcoming deal changes", served: "when it holds one" },
  { page: "/pricing-changes", heading: "Upcoming Changes", served: "when it holds one" },
  { page: "/changes", heading: "Latest Pricing Changes", served: "always" },
  { page: "/changes", heading: "Upcoming Changes", served: "when it holds one" },
  { page: "/trends/cloud-hosting", heading: ANNOUNCED_HEADING, served: "when it holds one" },
  { page: "/this-week", heading: COMING_UP_HEADING, served: "when it holds one" },
  { page: "/this-week", heading: "Scheduled this week", served: "when it holds one" },
];

const DECLARED_DATED_HEADINGS_FLOOR = 126;

export function vendorsByRegion(body: string): Record<string, string[]> {
  const regions = new Map<string, Set<string>>();
  const headings = headingsOf(body);
  const headingFor = (index: number): string => {
    let current = "(above the first heading)";
    for (const heading of headings) {
      if (heading.at > index) break;
      current = heading.text;
    }
    return current;
  };
  for (const match of body.matchAll(/href="\/vendor\/([a-z0-9-]+)"/g)) {
    const region = headingFor(match.index!);
    if (!regions.has(region)) regions.set(region, new Set());
    regions.get(region)!.add(match[1]!);
  }
  return Object.fromEntries([...regions].map(([k, v]) => [k, [...v].sort()]));
}

function headingsWhoseSectionSays(body: string, says: (section: string) => boolean): string[] {
  const headings = headingsOf(body);
  return headings
    .filter((heading, at) => says(stripTags(body.slice(heading.at, headings[at + 1]?.at ?? body.length))))
    .map(heading => heading.text);
}

function headingsCoveringARollingWindow(body: string): string[] {
  return headingsWhoseSectionSays(body, section => A_ROLLING_WINDOW.test(section));
}

function headingsDeclaringACompleteLog(body: string): string[] {
  return headingsWhoseSectionSays(body, section => section.includes(A_COMPLETE_LOG_NOTICE));
}

function headingsSayingNothingQualifies(body: string): string[] {
  return headingsWhoseSectionSays(body, section => section.includes(stripTags(NOTHING_CHANGING_SOON_HTML)));
}

function demotedRegionOf(body: string): string | null {
  const headings = headingsOf(body);
  const at = headings.findIndex(h => h.text === DEMOTED_HEADING);
  if (at === -1) return null;
  return body.slice(headings[at]!.at, headings[at + 1]?.at ?? body.length);
}

function datesBehindEachDemotion(body: string): Record<string, string[]> {
  const region = demotedRegionOf(body);
  if (region === null) return {};
  const cardStarts: { slug: string; at: number }[] = [];
  for (const link of region.matchAll(/href="\/vendor\/([a-z0-9-]+)"/g)) {
    if (cardStarts[cardStarts.length - 1]?.slug !== link[1]!) cardStarts.push({ slug: link[1]!, at: link.index! });
  }
  const dated: Record<string, string[]> = {};
  cardStarts.forEach((card, i) => {
    const html = region.slice(card.at, cardStarts[i + 1]?.at ?? region.length);
    const reasons = [...html.matchAll(/<ul class="demerit-list">([\s\S]*?)<\/ul>/g)].map(m => m[1]!).join(" ");
    dated[card.slug] = [...new Set([...reasons.matchAll(EVERY_DATE)].map(m => m[0]))];
  });
  return dated;
}

function elementAt(body: string, at: number, tag: string): string {
  const tags = new RegExp(`<(/?)${tag}\\b[^>]*>`, "g");
  tags.lastIndex = at;
  let depth = 0;
  for (let match = tags.exec(body); match; match = tags.exec(body)) {
    depth += match[1] ? -1 : 1;
    if (depth === 0) return body.slice(at, tags.lastIndex);
  }
  return "";
}

function quotedDateVendorsByHeading(body: string): Record<string, string[]> {
  const cards = [...body.matchAll(/<div\b[^>]*class="(?:dl-card|cs-entry)\b[^"]*"[^>]*>/g)]
    .map(match => ({ at: match.index!, html: elementAt(body, match.index!, "div") }));
  for (const list of body.matchAll(/<ul class="coming-up-list">([\s\S]*?)<\/ul>/g)) {
    const starts = list.index! + list[0].indexOf(list[1]!);
    for (const item of list[1]!.matchAll(/<li\b[^>]*>/g)) {
      const at = starts + item.index!;
      cards.push({ at, html: elementAt(body, at, "li") });
    }
  }
  const headings = headingsOf(body);
  const sources = new Map<string, Map<string, boolean>>();
  for (const card of cards) {
    const heading = headings.filter(h => h.at < card.at).pop()?.text;
    if (heading === undefined) continue;
    const vendor = card.html.match(/<a\b[^>]*href="\/vendor\/([a-z0-9-]+)"[^>]*class="(?:dl-vendor|cs-vendor|change-vendor)"[^>]*>/)?.[1];
    if (!vendor) continue;
    const quoted = /<a\b[^>]*class="record-source"[^>]*>/.test(card.html)
      && !/<a\b[^>]*class="change-source"[^>]*>/.test(card.html);
    if (!sources.has(heading)) sources.set(heading, new Map());
    const vendors = sources.get(heading)!;
    vendors.set(vendor, (vendors.get(vendor) ?? true) && quoted);
  }
  return Object.fromEntries([...sources].map(([heading, vendors]) => [
    heading, [...vendors].filter(([, quoted]) => quoted).map(([vendor]) => vendor),
  ]));
}

function timelineEntriesOf(body: string): Pick<Surfaces, "timelineEntries" | "timelineAlternatives"> {
  const headings = headingsOf(body);
  const entries: Surfaces["timelineEntries"] = [];
  const alternatives: Surfaces["timelineAlternatives"] = [];
  for (const match of body.matchAll(/<div\b[^>]*class="(?:(?:chg|pc)-(?:entry|preview)|timeline-item)\b[^"]*"[^>]*>/g)) {
    const html = elementAt(body, match.index!, "div");
    const heading = headings.filter(h => h.at < match.index!).pop()?.text;
    const printedVendor = html.match(/<span\b[^>]*class="(?:(?:chg|pc)-vendor|timeline-vendor)"[^>]*>([\s\S]*?)<\/span>/)?.[1];
    const vendor = html.match(/<a\b[^>]*href="\/vendor\/([a-z0-9-]+)"[^>]*class="(?:(?:chg|pc)-vendor|timeline-vendor)"[^>]*>/)?.[1]
      ?? (printedVendor ? toSlug(stripTags(printedVendor)) : undefined);
    const date = html.match(/<(?:div|span) class="(?:(?:chg|pc)-date|timeline-date)">effective (\d{4}-\d{2}-\d{2})<\/(?:div|span)>/)?.[1];
    if (heading && vendor && date) {
      entries.push({ heading, vendor, date });
      const at = html.search(/<div class="(?:chg|pc)-alts">/);
      const named = at < 0 ? "" : elementAt(html, at, "div");
      if (stripTags(named).startsWith("Alternatives:")) {
        for (const link of named.matchAll(/href="\/vendor\/([a-z0-9-]+)"/g)) {
          alternatives.push({ heading, vendor: link[1]!, owner: vendor, date });
        }
      }
    }
  }
  for (const row of body.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)) {
    const cells = [...row[1]!.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map(cell => cell[1]!);
    const date = stripTags(cells[0] ?? "").match(/^effective (\d{4}-\d{2}-\d{2})$/)?.[1];
    const vendor = cells[1]?.match(/^\s*<a\b[^>]*href="\/vendor\/([a-z0-9-]+)"[^>]*>[^<]*<\/a>\s*$/)?.[1];
    const heading = headings.filter(h => h.at < row.index!).pop()?.text;
    if (heading && vendor && date) entries.push({ heading, vendor, date });
  }
  return { timelineEntries: entries, timelineAlternatives: alternatives };
}

function subjectChangesOf(body: string): Surfaces["subjectChanges"] {
  const title = headingsOf(body).find(heading => heading.level === 1)?.text ?? "";
  const subject = title.match(/^Best (.+) Alternatives with Free Tiers \(\d{4}\)$/)?.[1] ?? title.match(/^(.+) Alternatives$/)?.[1];
  if (!subject) return [];
  const vendor = toSlug(subject);
  const changes: Surfaces["subjectChanges"] = [];
  for (const section of body.matchAll(/<div class="changes-summary">/g)) {
    const html = elementAt(body, section.index!, "div");
    const heading = headingsOf(html)[0]?.text;
    if (!heading) continue;
    const upcoming = withoutItsCount(heading) === "Upcoming Changes" && stripTags(html).includes(UPCOMING_CHANGES_INTRO);
    const historyLink = [...html.matchAll(/<p class="more-link">([\s\S]*?)<\/p>/g)]
      .some(link => link[1]!.includes(`href="/vendor/${vendor}"`) && stripTags(link[1]!).startsWith(`See ${subject}'s full history`));
    for (const card of html.matchAll(/<div class="change-item(?: [^"]*)?">/g)) {
      const entry = elementAt(html, card.index!, "div");
      const date = entry.match(/<span class="change-date">effective (\d{4}-\d{2}-\d{2})<\/span>/)?.[1];
      const summaryAt = entry.indexOf('<div class="change-summary">');
      if (date && summaryAt >= 0) changes.push({ vendor, heading, date, summary: stripTags(elementAt(entry, summaryAt, "div")), upcoming, historyLink });
    }
  }
  return changes;
}

function listingRowsOf(body: string): Surfaces["listingRows"] {
  const rows: Surfaces["listingRows"] = [];
  for (const row of body.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)) {
    const cells = [...row[1]!.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map(cell => cell[1]!);
    const link = cells[0]?.match(/^\s*<a\b[^>]*href="\/vendor\/([a-z0-9-]+)"[^>]*>([^<]+)<\/a>\s*$/);
    if (!link || cells.length !== 4) continue;
    const name = stripTags(link[2]!);
    const terms = stripTags(cells[2]!);
    const retirement = terms.startsWith(`${name} retires `)
      ? terms.split(". ")[0]!.match(/ on (\d{4}-\d{2}-\d{2})\.?$/)?.[1] ?? null
      : null;
    rows.push({ vendor: link[1]!, name, terms, retirement });
  }
  return rows;
}

function upcomingOverflowDate(body: string): string | null {
  const headings = headingsOf(body);
  const at = headings.findIndex(heading => heading.text === "Upcoming Changes");
  if (at < 0) return null;
  const section = body.slice(headings[at]!.at, headings[at + 1]?.at ?? body.length);
  const overflow = section.match(/<p class="upcoming-overflow">[\d,]+ more scheduled changes from ([A-Z][a-z]+ \d{1,2}, \d{4}) are listed on <a href="\/deadlines">\/deadlines<\/a>\.<\/p>/);
  if (!overflow) return null;
  const date = Date.parse(`${overflow[1]} 00:00:00 GMT`);
  return Number.isFinite(date) ? new Date(date).toISOString().slice(0, 10) : null;
}

function jsonLdBlocks(body: string): unknown[] {
  const out: unknown[] = [];
  const re = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    try {
      out.push(JSON.parse(m[1]!));
    } catch {
      out.push({ unparseable: m[1] });
    }
  }
  return out;
}

function walkJsonLd(body: string, visit: (node: Record<string, unknown>) => void): void {
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (!node || typeof node !== "object") return;
    visit(node as Record<string, unknown>);
    for (const value of Object.values(node)) walk(value);
  };
  jsonLdBlocks(body).forEach(walk);
}

function surfacesOf(body: string, day = new Date().toISOString().slice(0, 10)): Surfaces {
  const itemListEntries: { name: string; url: string | null }[] = [];
  const faqAnswers: string[] = [];
  walkJsonLd(body, node => {
    if (node["@type"] === "ItemList" && Array.isArray(node.itemListElement)) {
      for (const el of node.itemListElement as Array<Record<string, any>>) {
        const name = el?.item?.name ?? el?.name;
        const url = el?.item?.url ?? el?.url;
        if (typeof name === "string") itemListEntries.push({ name, url: typeof url === "string" ? url : null });
      }
    }
    if (node["@type"] === "Question" && typeof (node.acceptedAnswer as any)?.text === "string") {
      faqAnswers.push(`${node.name} :: ${(node.acceptedAnswer as any).text}`);
    }
  });
  const meta = body.match(/<meta name="description" content="([^"]*)"/);
  const title = body.match(/<title>([\s\S]*?)<\/title>/);
  const metaDescription = meta ? decodeEntities(meta[1]!) : null;
  const counts = metaDescription?.match(STATED_COUNTS) ?? null;
  const changes = metaDescription?.match(CHANGES_STATED) ?? null;
  const dated = declarationsOf(body, A_DATED_SECTION_MARKER);
  const citations = declarationsOf(body, A_DATED_HEADING_MARKER);
  const destinationsOf: Record<string, string[]> = {};
  for (const declaration of [...dated, ...citations]) {
    for (const heading of declaration.headings) {
      destinationsOf[heading] = [...new Set([...(destinationsOf[heading] ?? []), ...declaration.destinations])];
    }
  }
  return {
    day,
    subjectChanges: subjectChangesOf(body),
    listingRows: listingRowsOf(body),
    ...timelineEntriesOf(body),
    upcomingOverflowDate: upcomingOverflowDate(body),
    upcomingDeclaresNotInEffect: headingsWhoseSectionSays(body, section => section.includes(UPCOMING_CHANGES_INTRO)).includes("Upcoming Changes"),
    upcomingDeclaresMonthMove: headingsWhoseSectionSays(body, section =>
      section.includes(A_DATED_SECTION_MARKER)
      && section.includes("On that date it stops being upcoming and is listed only under the month it falls in")
    ).includes("Upcoming Changes") && dated.some(declaration => declaration.headings.includes("Upcoming Changes")),
    changesStated: changes ? asCount(changes[1] ?? changes[2]!) : null,
    changesListed: headingsOf(body)
      .map(heading => heading.text.match(CHANGE_SECTION))
      .reduce((sum, section) => sum + (section ? asCount(section[1]!) : 0), 0),
    title: title ? decodeEntities(title[1]!) : null,
    regions: vendorsByRegion(body),
    vendors: [...new Set([...body.matchAll(/href="\/vendor\/([a-z0-9-]+)"/g)].map(m => m[1]!))].sort(),
    vendorSequence: [...body.matchAll(/href="\/vendor\/([a-z0-9-]+)"/g)].map(m => m[1]!),
    demotedHeadingFound: demotedRegionOf(body) !== null,
    headings: headingsOf(body).map(heading => heading.text),
    windowedHeadings: headingsCoveringARollingWindow(body),
    datedHeadings: [...new Set(dated.flatMap(declaration => declaration.headings))],
    datedCitationHeadings: [...new Set(citations.flatMap(declaration => declaration.headings))],
    destinationsOf,
    quotedDateVendors: quotedDateVendorsByHeading(body),
    headingAtAnchor: headingAtEachAnchor(body),
    completeLogHeadings: headingsDeclaringACompleteLog(body),
    headingsSayingNothingQualifies: headingsSayingNothingQualifies(body),
    datesBehindEachDemotion: datesBehindEachDemotion(body),
    metaDescription,
    itemListEntries,
    faqAnswers: faqAnswers.sort(),
    statedCounts: counts ? { qualified: asCount(counts[1]!), demoted: asCount(counts[2]!) } : null,
    offersHeld: [...stripTags(body).matchAll(EVERY_HELD_COUNT)].map(m => asCount(m[1]!)),
  };
}

function listsNoRecordToday(surfaces: Surfaces, heading: string): boolean {
  return surfaces.headingsSayingNothingQualifies.includes(heading) && (surfaces.regions[heading] ?? []).length === 0;
}

function dateRulesStated(pages: Map<string, Surfaces>, sections: SectionGroupedByADate[]): { gone: string[]; rendered: string[]; silent: string[] } {
  const silent: string[] = [];
  const rendered: string[] = [];
  const gone: string[] = [];
  for (const { page, heading, served } of sections) {
    const surfaces = pages.get(page)!;
    const actualHeading = surfaces.headings.find(h => h === heading || h.replace(/ \([\d,]+\)$/, "") === heading);
    if (!actualHeading) {
      if (served === "always") gone.push(`${page} "${heading}"`);
      continue;
    }
    if (served === "when it holds one" && listsNoRecordToday(surfaces, actualHeading)) continue;
    rendered.push(`${page} "${heading}"`);
    if (surfaces.datedHeadings.includes(actualHeading) || surfaces.datedCitationHeadings.includes(actualHeading)) continue;
    silent.push(`${page} "${heading}"`);
  }
  return { gone, rendered, silent };
}

function headingsNaming(surfaces: Surfaces, vendor: string): string {
  return Object.entries(surfaces.regions)
    .filter(([, vendors]) => vendors.includes(vendor))
    .map(([heading]) => heading)
    .sort()
    .join(" + ");
}

function coversADifferentDay(before: Surfaces, after: Surfaces): boolean {
  return before.title !== after.title;
}

function headingsNamingEach(surfaces: Surfaces, vendor: string): string[] {
  return Object.entries(surfaces.regions)
    .filter(([, vendors]) => vendors.includes(vendor))
    .map(([heading]) => heading);
}

function citedUndated(surfaces: Surfaces, heading: string): string {
  return surfaces.datedCitationHeadings.includes(heading) ? withoutItsDate(heading) : heading;
}

const A_COUNT_ENDING_A_HEADING = / \(\d[\d,]*\)$/;

function withoutItsCount(heading: string): string {
  return heading.replace(A_COUNT_ENDING_A_HEADING, "");
}

function stableName(surfaces: Surfaces, heading: string): string {
  return withoutItsCount(citedUndated(surfaces, heading));
}

function headingsGainedAndLost(before: Surfaces, after: Surfaces, vendor: string): { lost: string[]; gained: string[] } {
  const was = new Map(headingsNamingEach(before, vendor).map(h => [stableName(before, h), h]));
  const now = new Map(headingsNamingEach(after, vendor).map(h => [stableName(after, h), h]));
  return {
    lost: [...was].filter(([stable]) => !now.has(stable)).map(([, heading]) => heading),
    gained: [...now].filter(([stable]) => !was.has(stable)).map(([, heading]) => heading),
  };
}

function headingsADeclarationSendsThemTo(surfaces: Surfaces, after: Surfaces, headings: string[]): Set<string> {
  const promised = new Set<string>();
  for (const heading of headings) {
    for (const destination of surfaces.destinationsOf[heading] ?? []) {
      if (!destination.startsWith("#")) continue;
      const lands = after.headingAtAnchor[destination.slice(1)];
      if (lands !== undefined) promised.add(lands);
    }
  }
  return promised;
}

function stableRegions(surfaces: Surfaces): Map<string, Set<string>> {
  const named = new Map<string, Set<string>>();
  for (const [heading, vendors] of Object.entries(surfaces.regions)) {
    const stable = stableName(surfaces, heading);
    if (!named.has(stable)) named.set(stable, new Set());
    for (const vendor of vendors) named.get(stable)!.add(vendor);
  }
  return named;
}

function destinationNames(
  destination: string,
  vendor: string,
  after: Surfaces,
  pages: Map<string, Surfaces>,
): boolean {
  if (destination.startsWith("#")) {
    const heading = after.headingAtAnchor[destination.slice(1)];
    if (heading === undefined) return false;
    return (stableRegions(after).get(stableName(after, heading)) ?? new Set<string>()).has(vendor);
  }
  if (!destination.startsWith("/")) return false;
  return pages.get(destination.split("#")[0]!)?.vendors.includes(vendor) ?? false;
}

function missingDateDestinations(before: Surfaces, after: Surfaces, pages: Map<string, Surfaces>): string[] {
  if (coversADifferentDay(before, after)) return [];
  const stranded: string[] = [];
  const namedNow = stableRegions(after);
  const declared = [...new Set([...before.datedHeadings, ...before.datedCitationHeadings])];
  for (const heading of declared) {
    const held = namedNow.get(stableName(before, heading)) ?? new Set<string>();
    for (const vendor of (before.regions[heading] ?? []).filter(v => !held.has(v))) {
      if (before.quotedDateVendors[heading]?.includes(vendor)) continue;
      const destinations = before.destinationsOf[heading] ?? [];
      if (destinations.some(destination => destinationNames(destination, vendor, after, pages))) continue;
      stranded.push(`"${heading}": ${vendor} is not at ${destinations.join(" or ") || "any destination it names"}`);
    }
  }
  return stranded;
}

function movedOnlyBetweenDatedSections(before: Surfaces, after: Surfaces, vendor: string): boolean {
  const { lost, gained } = headingsGainedAndLost(before, after, vendor);
  if (lost.length === 0 && gained.length === 0) return true;
  const tableDestinations = effectiveTableDestinations(before, after, vendor);
  const tableLossDated = tableDestinations.size > 0 && before.timelineEntries
    .filter(entry => entry.heading === "Upcoming Changes" && entry.vendor === vendor)
    .every(entry => entry.date === after.day);
  if (!lost.every(heading => before.datedHeadings.includes(heading)
    || (heading === "Upcoming Changes" && tableLossDated)
    || promotesOverflowEntry(before, after, vendor, heading)
    || promotesOverflowAlternative(before, after, vendor, heading))) return false;
  const sentTo = headingsADeclarationSendsThemTo(before, after, lost);
  return gained.every(heading => after.datedHeadings.includes(heading) || sentTo.has(heading)
    || entersItsEffectiveMonth(before, after, vendor, heading)
    || entersDeclaredTimeline(before, after, vendor, heading)
    || tableDestinations.has(heading)
    || entersSubjectHistory(before, after, vendor, heading)
    || entersEffectiveAlternative(before, after, vendor, heading));
}

function entersSubjectHistory(before: Surfaces, after: Surfaces, vendor: string, heading: string): boolean {
  if (Date.parse(after.day) - Date.parse(before.day) !== A_DAY_IN_MS || withoutItsCount(heading) !== "Recent Pricing Changes") return false;
  return after.subjectChanges.some(entry => entry.vendor === vendor && entry.heading === heading && entry.date === after.day && entry.historyLink
    && before.subjectChanges.some(previous => previous.vendor === vendor && previous.upcoming && previous.date === entry.date && previous.summary === entry.summary)
    && !after.subjectChanges.some(next => next.vendor === vendor && next.upcoming && next.date === entry.date && next.summary === entry.summary)
    && !before.subjectChanges.some(previous => previous.vendor === vendor && withoutItsCount(previous.heading) === "Recent Pricing Changes" && previous.date === entry.date && previous.summary === entry.summary));
}

function entersItsEffectiveMonth(before: Surfaces, after: Surfaces, vendor: string, heading: string): boolean {
  if (!before.upcomingDeclaresMonthMove) return false;
  if (Date.parse(after.day) - Date.parse(before.day) !== A_DAY_IN_MS) return false;
  return before.timelineEntries.some(entry =>
    entry.heading === "Upcoming Changes" && entry.vendor === vendor && entry.date === after.day
    && heading === monthHeadingLabel(entry.date.slice(0, 7))
    && !after.timelineEntries.some(next => next.heading === "Upcoming Changes" && next.vendor === vendor && next.date === entry.date)
    && after.timelineEntries.some(next => next.heading === heading && next.vendor === vendor && next.date === entry.date));
}

function promotesOverflowEntry(before: Surfaces, after: Surfaces, vendor: string, heading: string): boolean {
  if (Date.parse(after.day) - Date.parse(before.day) !== A_DAY_IN_MS) return false;
  if (!before.upcomingDeclaresMonthMove || !after.upcomingDeclaresMonthMove || !before.upcomingOverflowDate) return false;
  const entries = before.timelineEntries.filter(entry => entry.heading === heading && entry.vendor === vendor);
  return entries.length > 0 && entries.every(entry =>
    heading === monthHeadingLabel(entry.date.slice(0, 7))
    && entry.date > after.day && entry.date >= before.upcomingOverflowDate!
    && (after.upcomingOverflowDate === null || entry.date <= after.upcomingOverflowDate)
    && after.timelineEntries.filter(next => next.heading === "Upcoming Changes" && next.vendor === vendor && next.date === entry.date).length
      - before.timelineEntries.filter(previous => previous.heading === "Upcoming Changes" && previous.vendor === vendor && previous.date === entry.date).length
      >= entries.filter(previous => previous.date === entry.date).length);
}

function promotesOverflowAlternative(before: Surfaces, after: Surfaces, vendor: string, heading: string): boolean {
  const entries = before.timelineAlternatives.filter(entry => entry.heading === heading && entry.vendor === vendor);
  return entries.length > 0 && entries.every(entry =>
    promotesOverflowEntry(before, after, entry.owner, heading)
    && after.timelineAlternatives.filter(next => next.heading === "Upcoming Changes" && next.vendor === vendor && next.owner === entry.owner && next.date === entry.date).length
      - before.timelineAlternatives.filter(previous => previous.heading === "Upcoming Changes" && previous.vendor === vendor && previous.owner === entry.owner && previous.date === entry.date).length
      >= entries.filter(previous => previous.owner === entry.owner && previous.date === entry.date).length);
}

function entersDeclaredTimeline(before: Surfaces, after: Surfaces, vendor: string, heading: string): boolean {
  if (Date.parse(after.day) - Date.parse(before.day) !== A_DAY_IN_MS) return false;
  return before.timelineEntries.some(entry =>
    entry.heading === ANNOUNCED_HEADING && before.datedHeadings.includes(entry.heading)
    && entry.vendor === vendor && entry.date === after.day
    && headingsADeclarationSendsThemTo(before, after, [entry.heading]).has(heading)
    && !after.timelineEntries.some(next => next.heading === entry.heading && next.vendor === vendor && next.date === entry.date)
    && after.timelineEntries.some(next => next.heading === heading && next.vendor === vendor && next.date === entry.date));
}

function effectiveTableDestinations(before: Surfaces, after: Surfaces, vendor: string): Set<string> {
  if (!before.upcomingDeclaresNotInEffect || Date.parse(after.day) - Date.parse(before.day) !== A_DAY_IN_MS) return new Set();
  const entries = before.timelineEntries.filter(entry => entry.heading === "Upcoming Changes" && entry.vendor === vendor && entry.date === after.day);
  if (entries.length === 0) return new Set();
  if (after.timelineEntries.some(entry => entry.heading === "Upcoming Changes" && entry.vendor === vendor && entry.date === after.day)) return new Set();
  const history = (surfaces: Surfaces) => surfaces.timelineEntries.filter(entry => entry.heading !== "Upcoming Changes" && entry.vendor === vendor && entry.date === after.day);
  const destinations = history(after);
  if (destinations.length - history(before).length < entries.length) return new Set();
  return new Set(destinations.map(entry => entry.heading));
}

function entersEffectiveAlternative(before: Surfaces, after: Surfaces, vendor: string, heading: string): boolean {
  if (!before.upcomingDeclaresMonthMove || Date.parse(after.day) - Date.parse(before.day) !== A_DAY_IN_MS) return false;
  return after.timelineAlternatives.some(entry => entry.vendor === vendor && entry.heading === heading
    && entry.date === after.day && heading === monthHeadingLabel(entry.date.slice(0, 7))
    && before.timelineEntries.some(previous => previous.heading === "Upcoming Changes" && previous.vendor === entry.owner && previous.date === entry.date)
    && !after.timelineEntries.some(next => next.heading === "Upcoming Changes" && next.vendor === entry.owner && next.date === entry.date)
    && after.timelineEntries.some(next => next.heading === heading && next.vendor === entry.owner && next.date === entry.date));
}

function vendorsThatChangeHeading(before: Surfaces, after: Surfaces): string[] {
  return [...new Set([...before.vendors, ...after.vendors])]
    .filter(vendor => headingsNaming(before, vendor) !== headingsNaming(after, vendor))
    .sort();
}

function headingsWhoseMembershipIsAVerdict(surfaces: Surfaces, vendor: string): string[] {
  return Object.entries(surfaces.regions)
    .filter(([heading, vendors]) =>
      vendors.includes(vendor) &&
      !surfaces.completeLogHeadings.includes(heading) &&
      !surfaces.datedHeadings.includes(heading))
    .map(([heading]) => heading);
}

function namedOnlyUnderARollingWindow(surfaces: Surfaces, vendor: string): boolean {
  const headings = headingsWhoseMembershipIsAVerdict(surfaces, vendor);
  return headings.length > 0 && headings.every(heading => surfaces.windowedHeadings.includes(heading));
}

function datedDemotionFor(surfaces: Surfaces, vendor: string): boolean {
  return (surfaces.datesBehindEachDemotion[vendor] ?? []).length > 0;
}

function movesWithNoDatedReason(before: Surfaces, after: Surfaces): string[] {
  if (coversADifferentDay(before, after)) return [];
  return vendorsThatChangeHeading(before, after).filter(vendor => {
    if (namedOnlyUnderARollingWindow(before, vendor) || namedOnlyUnderARollingWindow(after, vendor)) return false;
    if (movedOnlyBetweenDatedSections(before, after, vendor)) return false;
    return datedDemotionFor(before, vendor) === datedDemotionFor(after, vendor);
  });
}

function itemListChangesWithoutReason(before: Surfaces, after: Surfaces): string[] {
  const named = before.itemListEntries;
  const namedTomorrow = after.itemListEntries;
  const key = (entry: Surfaces["itemListEntries"][number]) => JSON.stringify([entry.name, entry.url]);
  const sameEntry = (first: Surfaces["itemListEntries"][number], next: Surfaces["itemListEntries"][number]) =>
    first.url === next.url && equivalentYearLabel(first.name, next.name, before.day, after.day);
  const moved = new Set(vendorsThatChangeHeading(before, after));
  const headingsThatMoved = new Set(
    [...Object.keys(before.regions), ...Object.keys(after.regions)]
      .filter(heading => (heading in before.regions) !== (heading in after.regions)),
  );
  const changed = [...named.filter(entry => !namedTomorrow.some(next => sameEntry(entry, next))), ...namedTomorrow.filter(entry => !named.some(first => sameEntry(first, entry)))];
  const notMoved = changed.filter(entry => {
    const nameStillPresent = named.some(other => other.name === entry.name) && namedTomorrow.some(other => other.name === entry.name);
    return nameStillPresent || (!moved.has(toSlug(entry.name)) && !headingsThatMoved.has(entry.name));
  }).map(key);
  return notMoved;
}

function sentencesOf(text: string): string[] {
  return (text.match(A_SENTENCE) ?? [])
    .map(sentence => sentence.trim())
    .filter(sentence => sentence !== "" && !RECOUNTED_ELSEWHERE.some(recounted => recounted.test(sentence)));
}

function sentencesThatDiffer(before: string[], after: string[]): string[] {
  const said = before.flatMap(sentencesOf);
  const says = after.flatMap(sentencesOf);
  return [...said.filter(s => !says.includes(s)), ...says.filter(s => !said.includes(s))];
}

function withoutItsFigures(sentence: string): string {
  return sentence.replace(A_RUN_OF_DIGITS, "#");
}

function equivalentYearLabel(before: string, after: string, day: string, otherDay: string): boolean {
  if (before === after) return true;
  const label = currentYearLabel(new Date(`${day}T00:00:00Z`));
  const nextLabel = currentYearLabel(new Date(`${otherDay}T00:00:00Z`));
  if (label === nextLabel) return false;
  const pattern = new RegExp(`(?<![\\d–-])${label}(?![\\d–-])`, "g");
  return [...before.matchAll(pattern)].some(match =>
    before.slice(0, match.index) + nextLabel + before.slice(match.index! + label.length) === after,
  );
}

function sentencesItChangedWithoutSayingWhy(before: Surfaces, after: Surfaces): string[] {
  const [beforeMeta, afterMeta] = metadataAfterDatedRetirements(before, after);
  const unexplained = (sentence: string) => !A_DATE.test(sentence) && !A_RANGE_OF_DAYS.test(sentence) && !A_ROLLING_WINDOW.test(sentence);
  const matches = (a: string, b: string) => equivalentYearLabel(a, b, before.day, after.day)
    || withoutItsFigures(a) === withoutItsFigures(b);
  const compare = (said: string, says: string) => {
    const first = sentencesOf(said).filter(unexplained);
    const next = sentencesOf(says).filter(unexplained);
    return [...first.filter(a => !next.some(b => matches(a, b))), ...next.filter(b => !first.some(a => matches(a, b)))].map(withoutItsFigures);
  };
  const remaining = [...after.faqAnswers];
  const question = (answer: string) => answer.slice(0, answer.indexOf(" :: "));
  const changes = compare(beforeMeta, afterMeta);
  for (const answer of before.faqAnswers) {
    const index = remaining.findIndex(next => equivalentYearLabel(question(answer), question(next), before.day, after.day));
    const next = index < 0 ? "" : remaining.splice(index, 1)[0]!;
    const observed = before.day === "2026-12-09" && after.day === "2026-12-10"
      && OBSERVED_FAQ_TRANSITIONS.some(transition => transition.before === answer && transition.after === next);
    if (!observed) changes.push(...compare(answer, next));
  }
  for (const answer of remaining) changes.push(...compare("", answer));
  return changes;
}

function metadataAfterDatedRetirements(before: Surfaces, after: Surfaces): [string, string] {
  const said = before.metaDescription ?? "";
  const says = after.metaDescription ?? "";
  const unchanged: [string, string] = [said, says];
  if (Date.parse(after.day) - Date.parse(before.day) !== A_DAY_IN_MS) return unchanged;
  const lede = /^Compare ([\d,]+) free (.+?) tools, free tiers, and developer deals\./;
  const first = said.match(lede);
  const next = says.match(lede);
  if (!first || !next || first[2] !== next[2]) return unchanged;
  const loss = asCount(first[1]!) - asCount(next[1]!);
  const retiring = before.listingRows.filter(row => row.retirement === after.day
    && after.listingRows.some(next => next.vendor === row.vendor && next.terms === row.terms && next.retirement === row.retirement));
  if (loss <= 0 || loss > new Set(retiring.map(row => row.vendor)).size) return unchanged;
  const nonFree = /(?:^| )([\d,]+) (?:is|are) not (?:a free offer|free offers)\./;
  const priorNonFree = asCount(said.match(nonFree)?.[1] ?? "0");
  const nextNonFree = asCount(says.match(nonFree)?.[1] ?? "0");
  if (priorNonFree - nextNonFree < 0 || priorNonFree - nextNonFree > loss) return unchanged;
  let previous = said.replace(nonFree, "");
  let current = says.replace(nonFree, "");
  const sample = /Nothing on record contradicts our terms for (.+?)( and more)?\.$/;
  const priorSample = previous.match(sample);
  const nextSample = current.match(sample);
  if (priorSample && nextSample && said.replace(sample, "").length > says.replace(sample, "").length) {
    const names = priorSample[1]!.split(", ");
    const nextNames = nextSample[1]!.split(", ");
    const namedRows = nextNames.every(name => after.listingRows.some(row => row.name === name && row.retirement !== after.day));
    if (names.every((name, index) => nextNames[index] === name) && nextNames.length >= names.length && namedRows) {
      previous = previous.replace(sample, "");
      current = current.replace(sample, "");
    }
  }
  return [previous, current];
}

function answersByQuestion(answers: string[]): Map<string, string> {
  return new Map(answers.map(answer => {
    const at = answer.indexOf(" :: ");
    return [answer.slice(0, at), answer.slice(at + 4)] as [string, string];
  }));
}

function vendorsNoLongerNamed(before: Surfaces, after: Surfaces): string[] {
  if (coversADifferentDay(before, after)) return [];
  const gained = after.vendors.filter(vendor =>
    !before.vendors.includes(vendor)
    && !namedOnlyUnderARollingWindow(after, vendor)
    && !movedOnlyBetweenDatedSections(before, after, vendor));
  const lost = before.vendors.filter(vendor =>
    !after.vendors.includes(vendor)
    && !namedOnlyUnderARollingWindow(before, vendor)
    && !movedOnlyBetweenDatedSections(before, after, vendor)
    && !datedDemotionFor(before, vendor));
  return [...lost, ...gained].sort();
}

async function readEveryPage(base: string, paths: string[], day: string): Promise<{ read: Map<string, Surfaces>; refused: string[] }> {
  const read = new Map<string, Surfaces>();
  const refused: string[] = [];
  for (const pagePath of paths) {
    const response = await fetch(base + pagePath);
    const body = await response.text();
    if (response.status !== 200) refused.push(`${pagePath} answered ${response.status}`);
    else read.set(pagePath, surfacesOf(body, day));
  }
  return { read, refused };
}

describe("a subject's own dated cards enter its history", () => {
  const card = (date = "2026-12-31", summary = "Legacy keys retire.") => `<div class="change-item"><span class="change-date">effective ${date}</span><div class="change-summary">${summary}</div></div>`;
  const section = (heading: string, content: string) => `<div class="changes-summary"><h3>${heading} (1)</h3>${content}</div>`;
  const intro = `<p>${UPCOMING_CHANGES_INTRO}</p>`;
  const link = '<p class="more-link"><a href="/vendor/alfa">See alfa\'s full history &rarr;</a></p>';
  const page = (content: string, day: string, subject = "alfa") => surfacesOf(`<title>Alternatives</title><h1>${subject} Alternatives</h1>${content}`, day);
  const before = (content = card(), note = intro, day = "2026-12-30") => page(section("Upcoming Changes", note + content), day);
  const after = (content = card(), historyLink = link, day = "2026-12-31") => page(section("Recent Pricing Changes", content + historyLink), day);

  it("explains the subject gaining its self-history link on the card's effective date", () => {
    assert.deepEqual(movesWithNoDatedReason(before(), after()), []);
    assert.deepEqual(vendorsNoLongerNamed(before(), after()), []);
    const headed = (content: string, day: string) => surfacesOf(`<title>Alternatives</title><h1>Best alfa Alternatives with Free Tiers (2026)</h1>${content}`, day);
    assert.deepEqual(movesWithNoDatedReason(headed(section("Upcoming Changes", intro + card()), "2026-12-30"), headed(section("Recent Pricing Changes", card() + link), "2026-12-31")), []);
  });

  it("does not assign another vendor's history link to the subject", () => {
    assert.deepEqual(movesWithNoDatedReason(before(), after(card(), link.replaceAll("alfa", "bravo"))), ["bravo"]);
  });

  it("requires the subject's own upcoming declaration", () => {
    assert.deepEqual(movesWithNoDatedReason(before(card(), ""), after()), ["alfa"]);
  });

  it("does not borrow a date from the card's summary", () => {
    assert.deepEqual(movesWithNoDatedReason(before(card().replace("effective", "recorded")), after()), ["alfa"]);
    assert.deepEqual(movesWithNoDatedReason(before(card("2026-12-30", "Effective 2026-12-31.")), after(card("2026-12-30", "Effective 2026-12-31."))), ["alfa"]);
  });

  it("requires the same dated card in the subject's history", () => {
    assert.deepEqual(movesWithNoDatedReason(before(), after(card("2026-12-31", "A different retirement."))), ["alfa"]);
    assert.deepEqual(movesWithNoDatedReason(before(), after(card("2027-01-01"))), ["alfa"]);
  });

  it("rejects a card retained in Upcoming or already present in history", () => {
    assert.deepEqual(movesWithNoDatedReason(before(), page(section("Upcoming Changes", intro + card()) + section("Recent Pricing Changes", card() + link), "2026-12-31")), ["alfa"]);
    assert.deepEqual(movesWithNoDatedReason(page(section("Upcoming Changes", intro + card()) + section("Recent Pricing Changes", card()), "2026-12-30"), after()), ["alfa"]);
  });

  it("does not explain another heading or a nonconsecutive clock", () => {
    assert.deepEqual(movesWithNoDatedReason(before(), after(card(), link, "2027-01-01")), ["alfa"]);
    assert.deepEqual(movesWithNoDatedReason(before(), page(section("Recent Pricing Changes", card() + link) + '<h2>Recommended</h2><a href="/vendor/alfa">alfa</a>', "2026-12-31")), ["alfa"]);
  });
});

describe("dated table retirements explain their own category count", () => {
  const row = (name: string, terms: string) => `<tr><td><a href="/vendor/${toSlug(name)}">${name}</a></td><td>Free</td><td>${terms}</td><td>2026-11-01</td></tr>`;
  const retirement = (date = "2026-12-31", name = "bravo") => row(name, `${name} retires its service on ${date}. Existing users keep access until then.`);
  const rows = (date = "2026-12-31") => row("alfa", "Free.") + retirement(date) + row("charlie", "Free.");
  const page = (count: number, note: string, sample: string, table: string, day: string, extra = "") => surfacesOf(`<title>Widgets</title><meta name="description" content="Compare ${count} free widget tools, free tiers, and developer deals.${note} Nothing on record contradicts our terms for ${sample} and more.${extra}"><h1>Widgets</h1><table>${table}</table>`, day);
  const before = (table = rows(), count = 3, day = "2026-12-30") => page(count, " 1 is not a free offer.", "alfa", table, day);
  const after = (table = rows(), count = 2, day = "2026-12-31", sample = "alfa, charlie", extra = "") => page(count, "", sample, table, day, extra);
  const unexplained = (first: Surfaces, next: Surfaces) => sentencesItChangedWithoutSayingWhy(first, next);

  it("explains a count loss and longer sample from the row's own dated retirement", () => {
    assert.deepEqual(unexplained(before(), after()), []);
    assert.deepEqual(before().listingRows.find(row => row.vendor === "bravo")?.retirement, "2026-12-31");
  });

  it("requires a retiring vendor on both clocks with the same stated terms", () => {
    assert.ok(unexplained(before(), after(rows().replace(retirement(), ""))).length > 0);
    assert.ok(unexplained(before(), after(rows().replace("Existing users keep access until then.", "Different terms."))).length > 0);
  });

  it("does not borrow another vendor's retirement date", () => {
    const mismatched = rows().replace("bravo retires", "delta retires");
    assert.ok(unexplained(before(mismatched), after(mismatched)).length > 0);
  });

  it("requires the retirement date to be the new consecutive day", () => {
    for (const date of ["2026-12-30", "2027-01-01"]) assert.ok(unexplained(before(rows(date)), after(rows(date))).length > 0);
    assert.ok(unexplained(before(rows(), 3, "2026-12-29"), after()).length > 0);
  });

  it("does not accept a loss larger than the dated vendor population", () => {
    assert.ok(unexplained(before(), after(rows(), 1)).length > 0);
    const duplicate = rows() + retirement();
    assert.ok(unexplained(before(duplicate), after(duplicate, 1)).length > 0);
  });

  it("requires a positive count loss before accepting any sample change", () => {
    assert.ok(unexplained(before(), after(rows(), 3)).length > 0);
    assert.ok(unexplained(before(), after(rows(), 4)).length > 0);
  });

  it("keeps unrelated lede and FAQ rewrites visible", () => {
    assert.ok(unexplained(before(), after(rows(), 2, "2026-12-31", "alfa, charlie", " Recommended for everyone.")).some(sentence => sentence.includes("Recommended")));
    const next = after();
    next.faqAnswers.push("Which one? :: Use delta.");
    assert.ok(unexplained(before(), next).some(sentence => sentence.includes("delta")));
  });

  it("requires sample extensions to retain their prefix and name current table vendors", () => {
    for (const sample of ["charlie, alfa", "alfa, delta", "alfa, bravo"]) assert.ok(unexplained(before(), after(rows(), 2, "2026-12-31", sample)).length > 0);
  });

  it("does not drop more non-free offers than the count loses", () => {
    const first = before();
    first.metaDescription = first.metaDescription!.replace("1 is not a free offer", "2 are not free offers");
    assert.ok(unexplained(first, after()).length > 0);
  });

  it("does not let a retirement explain a sample rewrite without a shorter lede", () => {
    const first = page(3, "", "alfa", rows(), "2026-12-30");
    assert.ok(unexplained(first, after()).length > 0);
  });
});

describe("a quoted deadline can leave without a change-log entry", () => {
  const source = (kind: string) => `<a href="https://example.com/terms" class="${kind}">Source</a>`;
  const vendor = (slug: string, style: string) => `<a href="/vendor/${slug}" class="${style}">${slug}</a>`;
  const card = (slug: string, kind: string) => `<div class="dl-card urgency-warning"><div class="dl-body"><div class="dl-meta">${vendor(slug, "dl-vendor")}</div><div class="dl-summary">Terms ${source(kind)}</div></div></div>`;
  const item = (slug: string, kind: string) => `<li><span class="coming-up-date">2026-11-02</span> ${vendor(slug, "change-vendor")}: Terms ${source(kind)}</li>`;
  const section = (heading: string, content: string) => `<h2>${heading}</h2><p>${A_DATED_SECTION_MARKER} <a href="/changes">The full change log</a>.</p>${content}`;
  const page = (content: string) => surfacesOf(`<title>Deadlines</title>${content}`);
  const empty = page("");
  const missing = (html: string, pages = new Map<string, Surfaces>()) => missingDateDestinations(page(html), empty, pages);

  for (const [layout, render] of [
    ["tracker card", (slug: string, kind: string) => card(slug, kind)],
    ["home-page entry", (slug: string, kind: string) => card(slug, kind).replace("dl-card urgency-warning", "cs-entry").replace("dl-vendor", "cs-vendor")],
    ["coming-up item", (slug: string, kind: string) => `<ul class="coming-up-list">${item(slug, kind)}</ul>`],
  ] as const) {
    it(`lets a quoted date leave a ${layout} without a change-log entry`, () => {
      assert.deepEqual(missing(section("Upcoming", render("alfa", "record-source"))), []);
    });

    it(`requires a change record leaving a ${layout} to appear at its destination`, () => {
      const html = section("Upcoming", render("alfa", "change-source"));
      assert.deepEqual(missing(html), ['"Upcoming": alfa is not at /changes']);
      const log = page('<h1>Changes</h1><a href="/vendor/alfa">alfa</a>');
      assert.deepEqual(missing(html, new Map([["/changes", log]])), []);
    });

    it(`does not treat an uncited ${layout} as a quoted date`, () => {
      assert.deepEqual(missing(section("Upcoming", render("alfa", ""))), ['"Upcoming": alfa is not at /changes']);
    });
  }

  it("keeps the source distinction between neighboring deadline cards", () => {
    for (const cards of [card("alfa", "record-source") + card("bravo", "change-source"), card("bravo", "change-source") + card("alfa", "record-source")]) {
      assert.deepEqual(missing(section("Upcoming", cards)), ['"Upcoming": bravo is not at /changes']);
    }
  });

  it("keeps the source distinction between neighboring coming-up items", () => {
    assert.deepEqual(missing(section("Upcoming", `<ul class="coming-up-list">${item("alfa", "record-source")}${item("bravo", "change-source")}</ul>`)), ['"Upcoming": bravo is not at /changes']);
  });

  it("does not exempt a vendor whose quoted date and change record both leave", () => {
    for (const cards of [card("alfa", "record-source") + card("alfa", "change-source"), card("alfa", "change-source") + card("alfa", "record-source")]) {
      assert.deepEqual(missing(section("Upcoming", cards)), ['"Upcoming": alfa is not at /changes']);
    }
  });

  it("does not transfer a quoted-date exemption to another heading", () => {
    const html = section("Upcoming", card("alfa", "record-source")) + section("Later", card("alfa", "change-source"));
    assert.deepEqual(missing(html), ['"Later": alfa is not at /changes']);
  });

  it("does not transfer a quoted-date exemption to an alternative linked from the card", () => {
    const html = card("alfa", "record-source").replace('</div></div>', '<div class="dl-alts"><a href="/vendor/bravo">bravo</a></div></div></div>');
    assert.deepEqual(missing(section("Upcoming", html)), ['"Upcoming": bravo is not at /changes']);
  });

  it("does not exempt a card that also cites a change record", () => {
    const html = card("alfa", "record-source").replace("Terms ", `Terms ${source("change-source")} `);
    assert.deepEqual(missing(section("Upcoming", html)), ['"Upcoming": alfa is not at /changes']);
  });

  it("does not read a citation outside a deadline card as its source", () => {
    assert.deepEqual(missing(section("Upcoming", card("alfa", "change-source") + source("record-source"))), ['"Upcoming": alfa is not at /changes']);
  });
});

describe("a timeline entry moves into its effective month", () => {
  const rule = `${A_DATED_SECTION_MARKER} A change is upcoming while its effective date is later than 2026-10-19. On that date it stops being upcoming and is listed only under the month it falls in, in <a href="/changes">the timeline below</a>.`;
  const section = (heading: string, content: string, note = "") => `<h2>${heading}</h2><p>${note}</p>${content}`;
  const page = (content: string, day: string) => surfacesOf(`<title>Changes</title>${content}`, day);

  for (const layout of ["chg", "pc"]) {
    const entry = (vendor = "alfa", date = "2026-10-20", label = "effective", kind = "entry") =>
      `<div class="${layout}-${kind}"><div class="${layout}-left"><div class="${layout}-date">${label} ${date}</div></div><div><a href="/vendor/${vendor}" class="${layout}-vendor">${vendor}</a></div></div>`;
    const before = (content = entry(), note = rule, day = "2026-10-19") => page(section("Upcoming Changes", content, note), day);
    const after = (content = entry(), heading = "October 2026", day = "2026-10-20", upcoming = "") =>
      page(section("Upcoming Changes", upcoming, rule) + section(heading, content), day);
    const unexplained = (first: Surfaces, next: Surfaces) => movesWithNoDatedReason(first, next);

    it(`${layout}: reads the entry's effective date and vendor from its own card`, () => {
      assert.deepEqual(before().timelineEntries, [{ heading: "Upcoming Changes", vendor: "alfa", date: "2026-10-20" }]);
    });

    it(`${layout}: explains an entry leaving Upcoming on its effective date`, () => {
      assert.deepEqual(unexplained(before(), after()), []);
      assert.deepEqual(unexplained(before(entry("alfa", "2026-10-20", "effective", "preview")), after()), []);
    });

    it(`${layout}: handles the last day of a month without assigning the entry to the new month`, () => {
      assert.deepEqual(unexplained(before(entry("alfa", "2026-10-31"), rule, "2026-10-30"), after(entry("alfa", "2026-10-31"), "October 2026", "2026-10-31")), []);
    });

    it(`${layout}: explains a month gain while another entry keeps the vendor in Upcoming`, () => {
      const later = entry("alfa", "2026-11-01");
      assert.deepEqual(unexplained(before(entry() + later), after(entry(), "October 2026", "2026-10-20", later)), []);
    });

    it(`${layout}: rejects a vendor gaining an older month even when another entry crosses its date`, () => {
      const older = entry("alfa", "2026-09-20");
      const next = page(section("October 2026", entry()) + section("September 2026", older), "2026-10-20");
      assert.deepEqual(unexplained(before(), next), ["alfa"]);
    });

    it(`${layout}: rejects a month gain without a crossing effective date`, () => {
      for (const date of ["2026-10-19", "2026-10-21"]) {
        assert.deepEqual(unexplained(before(entry("alfa", date)), after(entry("alfa", date))), ["alfa"]);
      }
      assert.deepEqual(unexplained(before(), after(entry("alfa", "2026-10-19"))), ["alfa"]);
    });

    it(`${layout}: requires consecutive days and the month named by the effective date`, () => {
      assert.deepEqual(unexplained(before(), after(entry(), "October 2026", "2026-10-22")), ["alfa"]);
      assert.deepEqual(unexplained(before(entry("alfa", "2026-10-22")), after(entry("alfa", "2026-10-22"), "October 2026", "2026-10-22")), ["alfa"]);
      assert.deepEqual(unexplained(before(), after(entry(), "September 2026")), ["alfa"]);
    });

    it(`${layout}: rejects a move when the same entry remains in Upcoming`, () => {
      assert.deepEqual(unexplained(before(), after(entry(), "October 2026", "2026-10-20", entry())), ["alfa"]);
    });

    it(`${layout}: does not borrow another vendor's crossing date`, () => {
      const first = before(entry("bravo") + entry("alfa", "2026-10-19"));
      const next = after(entry("bravo") + entry("alfa", "2026-10-19"));
      assert.deepEqual(unexplained(first, next), ["alfa"]);
      assert.deepEqual(unexplained(first, after(entry("bravo") + entry("alfa"))), ["alfa"]);
    });

    it(`${layout}: does not borrow an effective date from the summary or an alternative`, () => {
      const discovered = entry("alfa", "2026-10-20", "recorded").replace("</div></div>", "</div><p>effective 2026-10-20</p></div>");
      assert.deepEqual(unexplained(before(discovered), after(discovered)), ["alfa"]);
      const alternative = entry("bravo").replace("</a>", '</a><a href="/vendor/alfa">alfa</a>');
      assert.deepEqual(unexplained(before(alternative), after(alternative)), ["alfa"]);
    });

    const withAlternative = (owner = "bravo", date = "2026-10-20", label = "Alternatives:") => entry(owner, date).slice(0, -6)
      + `<div class="${layout}-alts"><span>${label}</span><a href="/vendor/alfa">alfa</a></div></div>`;

    it(`${layout}: moves an explicitly labeled alternative with its owning effective record`, () => {
      assert.deepEqual(unexplained(before(withAlternative()), after(withAlternative())), []);
      assert.deepEqual(unexplained(before(entry("bravo")), after(withAlternative())), []);
    });

    it(`${layout}: retains the printed owner when that record has no vendor link`, () => {
      const unlinked = (html: string) => html.replace(/<a href="\/vendor\/bravo" class="[^"]+-vendor">bravo<\/a>/, `<span class="${layout}-vendor">bravo</span>`);
      assert.deepEqual(unexplained(before(unlinked(entry("bravo"))), after(unlinked(withAlternative()))), []);
      assert.deepEqual(unexplained(before(unlinked(withAlternative())), after(unlinked(withAlternative()))), []);
      assert.ok(unexplained(before(unlinked(entry("bravo"))), after(withAlternative("charlie"))).includes("alfa"));
    });

    it(`${layout}: does not treat an unlabeled related link as an alternative`, () => {
      assert.ok(unexplained(before(withAlternative("bravo", "2026-10-20", "Related:")), after(withAlternative("bravo", "2026-10-20", "Related:"))).includes("alfa"));
    });

    it(`${layout}: binds an alternative's month move to its owning record`, () => {
      assert.ok(unexplained(before(entry("bravo")), after(withAlternative("charlie"))).includes("alfa"));
      assert.ok(unexplained(before(entry("bravo")), after(withAlternative("bravo", "2026-10-21"))).includes("alfa"));
    });

    it(`${layout}: requires consecutive clocks for a labeled alternative`, () => {
      assert.ok(unexplained(before(entry("bravo", "2026-10-22")), after(withAlternative("bravo", "2026-10-22"), "October 2026", "2026-10-22")).includes("alfa"));
    });

    it(`${layout}: requires Upcoming to state the calendar rule, its month destination and a link`, () => {
      for (const note of ["", rule.replace(A_DATED_SECTION_MARKER, ""), rule.replace("On that date it stops being upcoming and is listed only under the month it falls in", "The entry moves elsewhere"), rule.replace(/<a[^>]*>.*?<\/a>/, "the timeline below")]) {
        assert.deepEqual(unexplained(before(entry(), note), after()), ["alfa"]);
      }
    });
  }
});

describe("a scheduled entry enters space freed in Upcoming Changes", () => {
  const rule = `${A_DATED_SECTION_MARKER} A change is upcoming while its effective date is later than 2026-10-19. On that date it stops being upcoming and is listed only under the month it falls in, in <a href="/changes">the timeline below</a>.`;
  const overflow = (date = "April 4, 2027", destination = "/deadlines") => `<p class="upcoming-overflow">25 more scheduled changes from ${date} are listed on <a href="${destination}">${destination}</a>.</p>`;
  const section = (heading: string, content: string) => `<h2>${heading}</h2>${content}`;
  for (const layout of ["chg", "pc"]) {
    const entry = (vendor = "alfa", date = "2027-04-04", label = "effective") => `<div class="${layout}-entry"><div class="${layout}-date">${label} ${date}</div><a href="/vendor/${vendor}" class="${layout}-vendor">${vendor}</a></div>`;
    const page = (upcoming: string, month = "", note = overflow(), day = "2026-10-19", declaration = rule, monthHeading = "April 2027") => surfacesOf(`<title>Changes</title>${section("Upcoming Changes", `<p>${declaration}</p>${upcoming}${note}`)}${section(monthHeading, month)}`, day);
    const before = () => page(entry("bravo", "2026-10-20"), entry());
    const after = () => page(entry(), entry("bravo", "2026-10-20"), overflow("April 5, 2027"), "2026-10-20", rule, "October 2026");

    it(`${layout}: reads the printed overflow cutoff from Upcoming only`, () => {
      assert.equal(before().upcomingOverflowDate, "2027-04-04");
      assert.equal(page("", overflow(), "").upcomingOverflowDate, null);
      assert.equal(page("", "", overflow("April 4, 2027", "/elsewhere")).upcomingOverflowDate, null);
    });

    it(`${layout}: explains the next overflow entry gaining Upcoming when an earlier entry takes effect`, () => {
      assert.deepEqual(movesWithNoDatedReason(before(), after()), []);
      assert.deepEqual(movesWithNoDatedReason(before(), page(entry(), "", "", "2026-10-20")), []);
      assert.deepEqual(movesWithNoDatedReason(before(), page(entry(), "", overflow(), "2026-10-20")), []);
    });

    it(`${layout}: explains a month loss when another entry already names the vendor in Upcoming`, () => {
      const earlier = entry("alfa", "2026-12-01");
      assert.deepEqual(movesWithNoDatedReason(page(earlier, entry()), page(earlier + entry(), "", "", "2026-10-20")), []);
    });

    it(`${layout}: explains an upcoming gain while another month keeps the vendor`, () => {
      const older = section("April 2026", entry("alfa", "2026-04-04"));
      const withOlder = (day: string, upcoming: string, month: string) =>
        surfacesOf(`<title>Changes</title>${section("Upcoming Changes", `<p>${rule}</p>${upcoming}${day === "2026-10-19" ? overflow() : ""}`)}${section("April 2027", month)}${older}`, day);
      assert.deepEqual(movesWithNoDatedReason(withOlder("2026-10-19", "", entry()), withOlder("2026-10-20", entry(), "")), []);
      const moved = surfacesOf(`<title>Changes</title>${section("March 2027", entry())}${older}`, "2026-10-20");
      assert.ok(movesWithNoDatedReason(withOlder("2026-10-19", "", entry()), moved).includes("alfa"));
    });

    it(`${layout}: explains promotion of an alternative while another month keeps it`, () => {
      const alternative = `<div class="${layout}-alts">Alternatives: <a href="/vendor/alfa">alfa</a></div>`;
      const owner = entry("bravo").replace(/<\/div>$/, `${alternative}</div>`);
      const older = section("April 2026", entry("alfa", "2026-04-04"));
      const withOlder = (day: string, upcoming: string, month: string) =>
        surfacesOf(`<title>Changes</title>${section("Upcoming Changes", `<p>${rule}</p>${upcoming}${day === "2026-10-19" ? overflow() : ""}`)}${section("April 2027", month)}${older}`, day);
      assert.deepEqual(movesWithNoDatedReason(withOlder("2026-10-19", "", owner), withOlder("2026-10-20", owner, "")), []);
      assert.ok(movesWithNoDatedReason(withOlder("2026-10-19", "", owner), withOlder("2026-10-20", entry("bravo"), "")).includes("alfa"));
    });

    it(`${layout}: counts distinct records sharing a vendor and effective date`, () => {
      assert.deepEqual(movesWithNoDatedReason(page(entry(), entry()), page(entry() + entry(), "", "", "2026-10-20")), []);
      assert.deepEqual(movesWithNoDatedReason(page("", entry() + entry()), page(entry() + entry(), "", "", "2026-10-20")), []);
    });

    it(`${layout}: rejects a same-day promotion that does not retain every record`, () => {
      assert.ok(movesWithNoDatedReason(page(entry(), entry()), page(entry(), "", "", "2026-10-20")).includes("alfa"));
      assert.ok(movesWithNoDatedReason(page("", entry() + entry()), page(entry(), "", "", "2026-10-20")).includes("alfa"));
    });

    for (const [name, change] of [
      ["missing overflow sentence", () => [page("", entry(), ""), after()]],
      ["cutoff beyond the promoted record", () => [page("", entry(), overflow("April 5, 2027")), after()]],
      ["cutoff before tomorrow's still omitted records", () => [before(), page(entry(), "", overflow("April 3, 2027"), "2026-10-20")]],
      ["unrelated overflow destination", () => [page("", entry(), overflow("April 4, 2027", "/elsewhere")), after()]],
      ["missing calendar declaration", () => [page("", entry(), overflow(), "2026-10-19", ""), after()]],
      ["missing destination calendar declaration", () => [before(), page(entry(), "", "", "2026-10-20", "")]],
      ["wrong month heading", () => [page("", entry(), overflow(), "2026-10-19", rule, "March 2027"), after()]],
      ["nonconsecutive days", () => [before(), page(entry(), "", "", "2026-10-21")]],
      ["another vendor's record", () => [before(), page(entry("charlie"), "", "", "2026-10-20")]],
      ["changed effective date", () => [before(), page(entry("alfa", "2027-04-05"), "", "", "2026-10-20")]],
      ["a discovery date", () => [page("", entry("alfa", "2027-04-04", "recorded")), after()]],
      ["a summary's effective date", () => [page("", entry("alfa", "2027-04-04", "recorded") + "<p>effective 2027-04-04</p>"), after()]],
    ] as const) {
      it(`${layout}: rejects a promotion with ${name}`, () => {
        assert.ok(movesWithNoDatedReason(...change() as [Surfaces, Surfaces]).includes("alfa"));
      });
    }
  }
});

describe("an announced record joins its declared history", () => {
  const entry = (vendor = "alfa", date = "2026-10-20", label = "effective") => `<div class="timeline-item"><div class="timeline-head"><a href="/vendor/${vendor}" class="timeline-vendor">${vendor}</a><span class="timeline-date">${label} ${date}</span></div></div>`;
  const rule = `${A_DATED_SECTION_MARKER} On its own date a record here joins <a href="#timeline">the Pricing Change Timeline, below</a>.`;
  const page = (announced: string, history = "", day = "2026-10-19", note = rule, anchor = "timeline") => surfacesOf(`<title>Trends</title><h2>${ANNOUNCED_HEADING}</h2><p>${note}</p>${announced}<h2 id="${anchor}">Pricing Change Timeline</h2>${history}`, day);
  const later = entry("alfa", "2026-11-01");

  it("explains a vendor gaining history while its later record stays announced", () => {
    assert.deepEqual(movesWithNoDatedReason(page(entry() + later), page(later, entry(), "2026-10-20")), []);
  });

  for (const [name, change] of [
    ["no calendar declaration", () => [page(entry() + later, "", "2026-10-19", ""), page(later, entry(), "2026-10-20")]],
    ["a different destination", () => [page(entry() + later), page(later, entry(), "2026-10-20", rule, "elsewhere")]],
    ["the wrong crossing date", () => [page(entry("alfa", "2026-10-21") + later), page(later, entry("alfa", "2026-10-21"), "2026-10-20")]],
    ["a changed record date", () => [page(entry() + later), page(later, entry("alfa", "2026-10-19"), "2026-10-20")]],
    ["the record still announced", () => [page(entry() + later), page(entry() + later, entry(), "2026-10-20")]],
    ["another vendor's crossing", () => [page(entry("bravo") + entry("alfa", "2026-10-19") + later), page(later, entry(), "2026-10-20")]],
    ["nonconsecutive days", () => [page(entry("alfa", "2026-10-22") + later), page(later, entry("alfa", "2026-10-22"), "2026-10-22")]],
    ["a discovery date", () => [page(entry("alfa", "2026-10-20", "recorded") + later), page(later, entry(), "2026-10-20")]],
    ["a summary's effective date", () => [page(entry("alfa", "2026-10-20", "recorded") + later + "<p>effective 2026-10-20</p>"), page(later, entry(), "2026-10-20")]],
  ] as const) {
    it(`rejects a history gain with ${name}`, () => {
      assert.ok(movesWithNoDatedReason(...change() as [Surfaces, Surfaces]).includes("alfa"));
    });
  }
});

describe("a table's upcoming record takes effect", () => {
  const row = (vendor = "alfa", date = "2026-10-20", label = "effective") => `<tr><td>${label} ${date}</td><td><a href="/vendor/${vendor}">${vendor}</a></td><td>Change</td><td>Terms</td></tr>`;
  const page = (upcoming: string, history = "", day = "2026-10-19", note = UPCOMING_CHANGES_INTRO) => surfacesOf(`<title>Guide</title><h2>Recent Pricing Changes</h2><table>${history}</table>${upcoming ? `<h2>Upcoming Changes</h2><p>${note}</p><table>${upcoming}</table>` : ""}`, day);
  const older = row("alfa", "2026-09-01");

  it("reads an effective date and vendor from their own table cells", () => {
    assert.deepEqual(page(row()).timelineEntries, [{ heading: "Upcoming Changes", vendor: "alfa", date: "2026-10-20" }]);
  });

  it("explains a record leaving Upcoming while its vendor already has history", () => {
    assert.deepEqual(movesWithNoDatedReason(page(row(), older), page("", row() + older, "2026-10-20")), []);
  });

  it("explains a vendor gaining history on its record's effective date", () => {
    assert.deepEqual(movesWithNoDatedReason(page(row()), page("", row(), "2026-10-20")), []);
  });

  it("explains a history gain while another record keeps the vendor upcoming", () => {
    const later = row("alfa", "2026-11-01");
    assert.deepEqual(movesWithNoDatedReason(page(row() + later), page(later, row(), "2026-10-20")), []);
  });

  it("does not explain losing a later record along with the effective one", () => {
    assert.deepEqual(movesWithNoDatedReason(page(row() + row("alfa", "2026-11-01")), page("", row(), "2026-10-20")), ["alfa"]);
  });

  it("retains multiple records with the same vendor and effective date", () => {
    assert.deepEqual(movesWithNoDatedReason(page(row() + row()), page("", row() + row(), "2026-10-20")), []);
    assert.deepEqual(movesWithNoDatedReason(page(row() + row()), page("", row(), "2026-10-20")), ["alfa"]);
  });

  for (const [name, change] of [
    ["no explanation of upcoming", () => [page(row(), older, "2026-10-19", ""), page("", row() + older, "2026-10-20")]],
    ["the wrong crossing date", () => [page(row("alfa", "2026-10-21"), older), page("", row("alfa", "2026-10-21") + older, "2026-10-20")]],
    ["nonconsecutive days", () => [page(row("alfa", "2026-10-22"), older), page("", row("alfa", "2026-10-22") + older, "2026-10-22")]],
    ["the row absent from history", () => [page(row(), older), page("", older, "2026-10-20")]],
    ["the row already in history", () => [page(row(), row()), page("", row(), "2026-10-20")]],
    ["a discovery date", () => [page(row("alfa", "2026-10-20", "recorded"), older), page("", row("alfa", "2026-10-20", "recorded") + older, "2026-10-20")]],
    ["a summary's effective date", () => [page(row("alfa", "2026-10-20", "recorded").replace("Terms", "effective 2026-10-20"), older), page("", row() + older, "2026-10-20")]],
    ["another vendor's row", () => [page(row("bravo").replace("Terms", '<a href="/vendor/alfa">alfa</a>'), older), page("", row() + older, "2026-10-20")]],
  ] as const) {
    it(`rejects a table move with ${name}`, () => {
      assert.ok(movesWithNoDatedReason(...change() as [Surfaces, Surfaces]).includes("alfa"));
    });
  }
});

describe("what a page names changes overnight only where the page itself says why", () => {
  let served: string[] = [];
  let inventory: string[] = [];
  let today: Map<string, Surfaces>;
  let tomorrow: Map<string, Surfaces>;
  let refused: string[] = [];
  let scratch = "";

  before(async () => {
    scratch = mkdtempSync(path.join(tmpdir(), "named-subsets-"));
    const inventoryOut = path.join(scratch, "inventory.json");
    const first = await startServer(inventoryOut, CLOCK_BASE_DAYS * A_DAY_IN_MS);
    served = JSON.parse(readFileSync(inventoryOut, "utf-8"));
    const read = await readEveryPage(first.base, served, new Date(Date.now() + CLOCK_BASE_DAYS * A_DAY_IN_MS).toISOString().slice(0, 10));
    today = read.read;
    first.proc.kill();

    const ahead = await startServer(path.join(scratch, "inventory-ahead.json"), (CLOCK_BASE_DAYS + 1) * A_DAY_IN_MS);
    const readAhead = await readEveryPage(ahead.base, served, new Date(Date.now() + (CLOCK_BASE_DAYS + 1) * A_DAY_IN_MS).toISOString().slice(0, 10));
    tomorrow = readAhead.read;
    ahead.proc.kill();
    refused = [...read.refused, ...readAhead.refused];
    inventory = served.filter(pagePath => today.has(pagePath) && tomorrow.has(pagePath));
  });

  after(() => {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  });

  const bothDays = (pagePath: string): [Surfaces, Surfaces] => [today.get(pagePath)!, tomorrow.get(pagePath)!];

  it("reads every page this server publishes, not a sample of them", () => {
    const vendorPages = inventory.filter(p => p.startsWith("/vendor/"));
    assertCoversPopulation(vendorPages.length, vendorsInTheCatalogue(), "vendor pages read against a clock a day ahead");
  });

  it("still serves tomorrow every page it serves today", () => {
    assert.deepEqual(
      refused.slice(0, 8),
      [],
      `${refused.length} of ${served.length} pages are not served on both clocks, so a reader who bookmarks one today finds nothing there tomorrow`,
    );
  });

  it("reads a server whose clock really is a day ahead", () => {
    const inADifferentOrder = inventory.filter(pagePath => {
      const before = today.get(pagePath)!.vendorSequence;
      const after = tomorrow.get(pagePath)!.vendorSequence;
      return before.length > 1 && before.join("|") !== after.join("|");
    });
    assert.ok(
      inADifferentOrder.length > 0,
      "no page lists its vendors in a different order tomorrow, so the second server is not a day ahead and every comparison here passes for the wrong reason",
    );
  });

  it("finds the heading a demoted offer is named under, and the dates printed beneath it", () => {
    const bestOfPages = inventory.filter(p => p.startsWith("/best/"));
    const carryingTheHeading = bestOfPages.filter(p => today.get(p)!.demotedHeadingFound);
    assert.equal(
      carryingTheHeading.length,
      bestOfPages.length,
      `only ${carryingTheHeading.length} of ${bestOfPages.length} best-of pages carry the heading a demoted offer is named under, so nothing below can tell a demotion from a disappearance`,
    );
    const datingADemotion = inventory.filter(p =>
      Object.values(today.get(p)!.datesBehindEachDemotion).some(dates => dates.length > 0));
    assertPopulationFloor(
      datingADemotion.length,
      PAGES_DATING_A_DEMOTION_FLOOR,
      "pages printing a date beneath a demoted offer",
    );
  });

  it("names the same vendors tomorrow, whatever heading it serves them under", () => {
    const moved = inventory
      .map(pagePath => ({ pagePath, vendors: vendorsNoLongerNamed(...bothDays(pagePath)) }))
      .filter(page => page.vendors.length > 0);
    assert.deepEqual(
      moved.slice(0, 8).map(page => `${page.pagePath}: ${page.vendors.slice(0, 4).join(", ")}`),
      [],
      `the set of vendors named is different tomorrow on ${moved.length} of ${inventory.length} pages, and nothing on those pages covers a rolling window, dates a demotion, or says in the title that the day is different`,
    );
  });

  it("moves a vendor to another heading only by demoting it, and dates the reason where it says so", () => {
    const unexplained: string[] = [];
    for (const pagePath of inventory) {
      const [before, after] = bothDays(pagePath);
      for (const vendor of movesWithNoDatedReason(before, after)) {
        unexplained.push(
          `${pagePath}: ${vendor} moves from "${headingsNaming(before, vendor)}"` +
          ` to "${headingsNaming(after, vendor)}" with no dated reason under the demoted heading on either day`,
        );
      }
    }
    assert.deepEqual(
      unexplained.slice(0, 8),
      [],
      `${unexplained.length} vendor${unexplained.length === 1 ? " is" : "s are"} named under a different heading tomorrow with nothing on the page dating the move`,
    );
  });

  it("keeps every name a section promises never to drop", () => {
    const dropped: string[] = [];
    for (const pagePath of inventory) {
      const [before, after] = bothDays(pagePath);
      for (const heading of before.completeLogHeadings) {
        const lost = (before.regions[heading] ?? []).filter(vendor => !(after.regions[heading] ?? []).includes(vendor));
        if (lost.length > 0) dropped.push(`${pagePath} "${heading}": ${lost.slice(0, 4).join(", ")}`);
      }
    }
    assert.deepEqual(
      dropped.slice(0, 8),
      [],
      `${dropped.length} section${dropped.length === 1 ? "" : "s"} told the reader a record is never removed and then stopped naming a vendor tomorrow`,
    );
  });

  it("puts a record where the section that let it go says the reader will find it", () => {
    const stranded: string[] = [];
    let declaring = 0;
    for (const pagePath of inventory) {
      const [before, after] = bothDays(pagePath);
      const declared = [...new Set([...before.datedHeadings, ...before.datedCitationHeadings])];
      declaring += declared.length;
      stranded.push(...missingDateDestinations(before, after, tomorrow).map(missing => `${pagePath} ${missing}`));
    }
    assertPopulationFloor(declaring, DECLARED_DATED_HEADINGS_FLOOR, "headings covered by a stated date rule");
    assert.deepEqual(
      stranded.slice(0, 8),
      [],
      `${stranded.length} record${stranded.length === 1 ? " was" : "s were"} dropped by a section that tells the reader where to look next, and are not there`,
    );
  });

  it("states the date rule in every section that re-groups a record when a date passes", () => {
    assert.deepEqual(
      [...new Set(SECTIONS_GROUPED_BY_A_DATE.map(section => section.page))].filter(p => !inventory.includes(p)),
      [],
      "a page this reads for a stated date rule is not served on both clocks, so the rule below is read on fewer sections than it names",
    );
    const { gone, rendered, silent } = dateRulesStated(today, SECTIONS_GROUPED_BY_A_DATE);
    assert.deepEqual(
      gone,
      [],
      `${gone.length} sections this reads for a stated date rule are not on the page at all, so it reads fewer than it names`,
    );
    assert.deepEqual(
      silent,
      [],
      `${silent.length} of ${rendered.length} sections re-group a record when a date passes and state no rule that would tell a reader it was going to`,
    );
  });

  it("gives two different headings two different names, so nothing is exempted by being confused with something else", () => {
    const confused: string[] = [];
    for (const pagePath of inventory) {
      const surfaces = today.get(pagePath)!;
      const byStableName = new Map<string, string[]>();
      for (const heading of Object.keys(surfaces.regions)) {
        const stable = stableName(surfaces, heading);
        byStableName.set(stable, [...(byStableName.get(stable) ?? []), heading]);
      }
      for (const [stable, headings] of byStableName) {
        if (headings.length > 1) confused.push(`${pagePath}: ${headings.slice(0, 3).join(" and ")} all read as "${stable}"`);
      }
    }
    assert.deepEqual(
      confused.slice(0, 8),
      [],
      `${confused.length} pages let a rule about dates or counts in headings strip away enough that two different sections carry the same name`,
    );
  });

  it("exempts a move from the assertions above only where a section earned it", () => {
    const trendsPages = inventory.filter(p => p.startsWith("/trends/"));
    assertCoversPopulation(
      trendsPages.length,
      categoriesInTheCatalogue(),
      "category trends pages read against a clock a day ahead",
    );
    assert.deepEqual(
      trendsPages.filter(p => today.get(p)!.completeLogHeadings.length === 0).slice(0, 8),
      [],
      "a trends page declares no section a complete log, and declaring one is the only thing that keeps a heading out of the exemption's denominator",
    );
    const named = trendsPages.flatMap(pagePath => {
      const surfaces = today.get(pagePath)!;
      return ROLLING_VERDICT_HEADINGS.flatMap(heading =>
        (surfaces.regions[heading] ?? []).map(vendor => ({ pagePath, heading, vendor, surfaces })));
    });
    assert.ok(
      named.length > 0,
      `no trends page names a vendor under ${ROLLING_VERDICT_HEADINGS.join(" or ")}, so nothing below reads the exemption at all`,
    );
    const unexempted = named
      .filter(({ surfaces, vendor }) => !namedOnlyUnderARollingWindow(surfaces, vendor))
      .map(({ pagePath, heading, vendor }) => `${pagePath} "${heading}": ${vendor}`);
    assert.deepEqual(
      unexempted.slice(0, 8),
      [],
      `${unexempted.length} of ${named.length} vendors named under a heading whose membership rolls with the clock are not covered by a window that heading states`,
    );
  });

  it("names under a stated membership rule every vendor that rule qualifies, not the first few", t => {
    if (CLOCK_BASE_DAYS !== 0) return t.skip("the qualifying set is read on the real clock, which the shifted server does not share");
    const qualifyingIn = new Map<string, Set<string>>();
    const offersByCategory = new Map<string, ReturnType<typeof loadOffers>>();
    for (const offer of loadOffers()) {
      if (!offersByCategory.has(offer.category)) offersByCategory.set(offer.category, []);
      offersByCategory.get(offer.category)!.push(offer);
    }
    const windowOpens = new Date(Date.now() - RECENT_CHANGE_WINDOW_DAYS * A_DAY_IN_MS).toISOString().slice(0, 10);
    const filedSinceTheWindowOpened = new Set(
      changesTheVendorMade(loadDealChanges()).filter(c => c.date >= windowOpens).map(c => c.vendor.toLowerCase()),
    );
    for (const [category, list] of offersByCategory) {
      const qualifying = enrichOffers(list).filter(o => o.risk_level === "stable" && !filedSinceTheWindowOpened.has(o.vendor.toLowerCase()));
      qualifyingIn.set(toSlug(category), new Set(qualifying.map(o => toSlug(o.vendor))));
    }
    const withheld: string[] = [];
    for (const pagePath of inventory.filter(p => p.startsWith("/trends/"))) {
      const qualifying = qualifyingIn.get(pagePath.slice("/trends/".length));
      if (qualifying === undefined) continue;
      const named = new Set(today.get(pagePath)!.regions["Stable Picks"] ?? []);
      const unnamed = [...qualifying].filter(vendor => !named.has(vendor)).sort();
      if (unnamed.length > 0) withheld.push(`${pagePath}: ${unnamed.length} of ${qualifying.size} unnamed, ${unnamed.slice(0, 3).join(", ")}`);
    }
    assert.deepEqual(
      withheld.slice(0, 8),
      [],
      `${withheld.length} pages state the rule for being in a section and then name only some of the vendors that satisfy it, which is the named subset ${CRITERIA_PATH}#subsets publishes a promise against`,
    );
  });

  it("publishes the same names in its structured data tomorrow, save the ones it demotes", () => {
    const unaccounted: string[] = [];
    for (const pagePath of inventory) {
      const [before, after] = bothDays(pagePath);
      if (coversADifferentDay(before, after)) continue;
      const notMoved = itemListChangesWithoutReason(before, after);
      if (notMoved.length > 0) unaccounted.push(`${pagePath}: ${notMoved.slice(0, 4).join(", ")}`);
    }
    assert.deepEqual(
      unaccounted.slice(0, 8),
      [],
      `${unaccounted.length} of ${inventory.length} pages publish an ItemList naming someone different tomorrow who did not change heading on the page`,
    );
  });

  it("says the same words tomorrow, apart from the figures it recounts", () => {
    const moved: string[] = [];
    for (const pagePath of inventory) {
      const [before, after] = bothDays(pagePath);
      if (coversADifferentDay(before, after)) continue;
      if (vendorsThatChangeHeading(before, after).length > 0) continue;
      const rewritten = sentencesItChangedWithoutSayingWhy(before, after);
      if (rewritten.length > 0) moved.push(`${pagePath}: ${rewritten.slice(0, 2).join(" / ")}`);
    }
    assert.deepEqual(
      moved.slice(0, 8),
      [],
      `${moved.length} of ${inventory.length} pages say something different tomorrow beyond recounting a figure, without demoting anyone, covering a different day, or dating the sentence that changed`,
    );
  });

  it("adds up the figures it recounts, on both of the days it states them", () => {
    const wrong: string[] = [];
    const stating: string[] = [];
    for (const pagePath of inventory) {
      for (const [day, surfaces] of [["today", today.get(pagePath)!], ["tomorrow", tomorrow.get(pagePath)!]] as const) {
        for (const answer of surfaces.faqAnswers) {
          if (!LISTING_BASIS.test(answer)) continue;
          if (day === "today") stating.push(pagePath);
          const figure = (pattern: RegExp): number => asCount(answer.match(pattern)?.[1] ?? "0");
          const held = figure(HOLDS_IN_ALL);
          const parts = figure(CARRY_NO_DEMERIT) + figure(DEMOTED_IN_BASIS) + figure(GATED_IN_BASIS);
          if (held === parts) continue;
          wrong.push(`${pagePath} (${day}): holds ${held} and splits them into ${parts}`);
        }
      }
    }
    assertPopulationFloor(stating.length, PAGES_DATING_A_DEMOTION_FLOOR, "pages splitting the list they hold into named bands");
    assert.deepEqual(
      wrong.slice(0, 8),
      [],
      `${wrong.length} page readings split the list they hold into bands that do not add up to it`,
    );
  });

  it("counts the offers it lists, on both of the days it lists them", () => {
    const wrong: string[] = [];
    const counting: string[] = [];
    for (const pagePath of inventory) {
      for (const [day, surfaces] of [["today", today.get(pagePath)!], ["tomorrow", tomorrow.get(pagePath)!]] as const) {
        if (surfaces.statedCounts === null) continue;
        if (day === "today") counting.push(pagePath);
        const listed = {
          qualified: (surfaces.regions[QUALIFIED_HEADING] ?? []).length,
          demoted: (surfaces.regions[DEMOTED_HEADING] ?? []).length,
        };
        const held = surfaces.offersHeld.filter(n => n !== listed.qualified);
        if (surfaces.statedCounts.qualified === listed.qualified && surfaces.statedCounts.demoted === listed.demoted && held.length === 0) continue;
        wrong.push(
          `${pagePath} (${day}): says ${surfaces.statedCounts.qualified} meet the criteria and ${surfaces.statedCounts.demoted} are demoted` +
          `, and answers with ${surfaces.offersHeld.join(", ") || "no count"}, over ${listed.qualified} and ${listed.demoted} it lists`,
        );
      }
    }
    const bestOfPages = inventory.filter(p => p.startsWith("/best/"));
    assert.equal(
      counting.length,
      bestOfPages.length,
      `${bestOfPages.length - counting.length} of ${bestOfPages.length} best-of pages do not state how many offers they list, so this reads fewer pages than it claims to`,
    );
    assert.deepEqual(
      wrong.slice(0, 8),
      [],
      `${wrong.length} page readings state a count of their own offers that the headings on the same page do not bear out`,
    );
  });

  it("counts the changes it lists for the week it names, on both of the days it names one", () => {
    const wrong: string[] = [];
    const stating: string[] = [];
    for (const pagePath of inventory) {
      for (const [day, surfaces] of [["today", today.get(pagePath)!], ["tomorrow", tomorrow.get(pagePath)!]] as const) {
        if (surfaces.changesStated === null) continue;
        if (day === "today") stating.push(pagePath);
        const listedMoreThanItCounts = surfaces.changesListed > surfaces.changesStated;
        const silentAboutWhatItLists = (surfaces.changesStated === 0) !== (surfaces.changesListed === 0);
        if (!listedMoreThanItCounts && !silentAboutWhatItLists) continue;
        wrong.push(`${pagePath} (${day}): counts ${surfaces.changesStated} and lists ${surfaces.changesListed} under its own section headings`);
      }
    }
    assert.ok(stating.length > 0, "no page states how many changes it tracked for the week it names, so this reads nothing");
    assert.deepEqual(
      wrong.slice(0, 8),
      [],
      `${wrong.length} page readings state a count of changes for the week they name that their own section headings do not bear out`,
    );
  });

});

describe("weekly section counts", () => {
  it("requires a dated rule for the populated scheduled heading", () => {
    const heading = "<h2>Scheduled this week (2)</h2>";
    const sections: SectionGroupedByADate[] = [{ page: "/this-week", heading: "Scheduled this week", served: "when it holds one" }];
    const read = (body: string) => dateRulesStated(new Map([["/this-week", surfacesOf(body)]]), sections);
    assert.deepEqual(read(heading).silent, ['/this-week "Scheduled this week"']);
    const note = `<h1>This week</h1><p>${A_DATED_SECTION_MARKER} <a href="/changes">Every change</a>.</p>`;
    assert.deepEqual(read(note + heading), { gone: [], rendered: ['/this-week "Scheduled this week"'], silent: [] });
  });
  it("includes a populated scheduled section in the changes listed", () => {
    const html = '<meta name="description" content="2 developer tool pricing changes tracked this week"><h2>Scheduled this week (2)</h2><a href="/vendor/alfa">Alfa</a><a href="/vendor/bravo">Bravo</a>';
    const page = surfacesOf(html);
    assert.strictEqual(page.changesStated, 2);
    assert.strictEqual(page.changesListed, 2);
  });
});

describe("what counts as a page saying why, on pages built to test it", () => {
  const DATED = "&minus;1 stale_verification We have not confirmed this offer against the vendor's pricing page since 2026-06-15 (91 days).";
  const UNDATED = "&minus;2 time_limited_offer Tier \"Free for 12 months\" is a trial, not an ongoing free tier.";

  function aPage(page: {
    title: string;
    description?: string;
    sections: { heading: string; note?: string; vendors: string[] }[];
    demoted?: { vendor: string; reason: string }[];
  }): string {
    const link = (vendor: string): string => `<a href="/vendor/${vendor}">${vendor}</a>`;
    const sections = page.sections
      .map(section => `<h2>${section.heading}</h2>${section.note ? `<p>${section.note}</p>` : ""}${section.vendors.map(link).join("")}`)
      .join("");
    const demoted = (page.demoted ?? [])
      .map(card => `${link(card.vendor)}<ul class="demerit-list"><li>${card.reason}</li></ul>${link(card.vendor)}`)
      .join("");
    return `<html><head><title>${page.title}</title>` +
      `<meta name="description" content="${page.description ?? "A page that names some vendors."}">` +
      `</head><body>${sections}<h2>Demoted &mdash; and exactly why</h2>${demoted}</body></html>`;
  }

  const listing = (vendors: string[]) => ({ heading: "Best Free Widgets", vendors });
  const TITLE = "Best Free Widgets (2026)";
  const listedTogether = surfacesOf(aPage({ title: TITLE, sections: [listing(["alfa", "bravo"])] }));

  it("reads a demotion the page dates as the page saying why", () => {
    const demotedWithADate = surfacesOf(aPage({
      title: TITLE,
      sections: [listing(["alfa"])],
      demoted: [{ vendor: "bravo", reason: DATED }],
    }));
    assert.deepEqual(vendorsThatChangeHeading(listedTogether, demotedWithADate), ["bravo"]);
    assert.deepEqual(movesWithNoDatedReason(listedTogether, demotedWithADate), []);
  });

  it("reads a demotion the page leaves undated as the page not saying why", () => {
    const demotedWithNoDate = surfacesOf(aPage({
      title: TITLE,
      sections: [listing(["alfa"])],
      demoted: [{ vendor: "bravo", reason: UNDATED }],
    }));
    assert.deepEqual(movesWithNoDatedReason(listedTogether, demotedWithNoDate), ["bravo"]);
  });

  it("reads a vendor that changes heading without being demoted as unexplained", () => {
    const rotatedIntoAnotherSection = surfacesOf(aPage({
      title: TITLE,
      sections: [listing(["alfa"]), { heading: "Also Worth Knowing", vendors: ["bravo"] }],
    }));
    assert.deepEqual(movesWithNoDatedReason(listedTogether, rotatedIntoAnotherSection), ["bravo"]);
  });

  it("reads a vendor the page stops naming at all as unexplained", () => {
    const droppedEntirely = surfacesOf(aPage({ title: TITLE, sections: [listing(["alfa"])] }));
    assert.deepEqual(movesWithNoDatedReason(listedTogether, droppedEntirely), ["bravo"]);
    assert.deepEqual(droppedEntirely.vendors, ["alfa"]);
  });

  it("reads a vendor that stays under a heading whose count goes up as not moving", () => {
    const holdingOne = surfacesOf(aPage({ title: TITLE, sections: [{ heading: "Recent Pricing Changes (1)", vendors: ["alfa"] }] }));
    const holdingTwo = surfacesOf(aPage({ title: TITLE, sections: [{ heading: "Recent Pricing Changes (2)", vendors: ["alfa"] }] }));
    assert.deepEqual(vendorsThatChangeHeading(holdingOne, holdingTwo), ["alfa"]);
    assert.deepEqual(movesWithNoDatedReason(holdingOne, holdingTwo), []);
  });

  it("reads a vendor that moves between two differently named headings as moving, whatever their counts", () => {
    const upcoming = surfacesOf(aPage({ title: TITLE, sections: [{ heading: "Upcoming Changes (1)", vendors: ["alfa"] }] }));
    const recent = surfacesOf(aPage({ title: TITLE, sections: [{ heading: "Recent Pricing Changes (2)", vendors: ["alfa"] }] }));
    assert.deepEqual(movesWithNoDatedReason(upcoming, recent), ["alfa"]);
  });

  it("reads a vendor that leaves a counted heading and is named nowhere as unexplained", () => {
    const holdingTwo = surfacesOf(aPage({ title: TITLE, sections: [{ heading: "Recent Pricing Changes (2)", vendors: ["alfa", "bravo"] }] }));
    const holdingOne = surfacesOf(aPage({ title: TITLE, sections: [{ heading: "Recent Pricing Changes (1)", vendors: ["alfa"] }] }));
    assert.deepEqual(movesWithNoDatedReason(holdingTwo, holdingOne), ["bravo"]);
    assert.deepEqual(vendorsNoLongerNamed(holdingTwo, holdingOne), ["bravo"]);
  });

  it("reads a number as part of a heading's name unless it closes the heading in parentheses", () => {
    const namedUnder = (heading: string) => surfacesOf(aPage({ title: TITLE, sections: [{ heading, vendors: ["alfa"] }] }));
    assert.deepEqual(movesWithNoDatedReason(namedUnder("Top 3 Picks"), namedUnder("Top 4 Picks")), ["alfa"]);
    assert.deepEqual(movesWithNoDatedReason(namedUnder("Picks (3) for Widgets"), namedUnder("Picks (4) for Widgets")), ["alfa"]);
  });

  const CHANGING_SOON: SectionGroupedByADate[] = [{ page: "/", heading: "Upcoming deal changes", served: "when it holds one" }];
  const changingSoon = (note: string, vendors: string[]): Map<string, Surfaces> =>
    new Map([["/", surfacesOf(aPage({ title: TITLE, sections: [{ heading: "Upcoming deal changes", note, vendors }] }))]]);
  const A_STATED_DATE_RULE = `${A_DATED_SECTION_MARKER} A change is named here only while the date we hold for it is later than 2026-10-30. On the day its date arrives it moves to <a href="#recent-changes">Recent pricing changes, below</a>.`;

  it("reads a section served while it holds a record as owing no date rule on a day it says nothing qualifies and lists nothing", () => {
    assert.deepEqual(dateRulesStated(changingSoon(NOTHING_CHANGING_SOON_HTML, []), CHANGING_SOON), { gone: [], rendered: [], silent: [] });
  });

  it("reads a section that lists a record without a date rule as silent, even when it also says nothing qualifies", () => {
    assert.deepEqual(dateRulesStated(changingSoon("Free tiers disappearing, prices increasing.", ["alfa"]), CHANGING_SOON).silent, ['/ "Upcoming deal changes"']);
    assert.deepEqual(dateRulesStated(changingSoon(NOTHING_CHANGING_SOON_HTML, ["alfa"]), CHANGING_SOON).silent, ['/ "Upcoming deal changes"']);
  });

  it("reads a section that links no vendor as silent unless it says nothing qualifies", () => {
    assert.deepEqual(dateRulesStated(changingSoon("Free tiers disappearing, prices increasing.", []), CHANGING_SOON).silent, ['/ "Upcoming deal changes"']);
  });

  it("reads a section that lists a record under a stated date rule as stating it", () => {
    assert.deepEqual(dateRulesStated(changingSoon(A_STATED_DATE_RULE, ["alfa"]), CHANGING_SOON), { gone: [], rendered: ['/ "Upcoming deal changes"'], silent: [] });
  });

  it("reads a page whose own title covers a different day as free to name a different set", () => {
    const aDifferentDay = surfacesOf(aPage({
      title: "Best Free Widgets (2027)",
      sections: [listing(["alfa"]), { heading: "Also Worth Knowing", vendors: ["bravo"] }],
    }));
    assert.deepEqual(movesWithNoDatedReason(listedTogether, aDifferentDay), []);
  });

  it("reads a dated demotion the page lifts as explained on the day it was demoted", () => {
    const demotedWithADate = surfacesOf(aPage({
      title: TITLE,
      sections: [listing(["alfa"])],
      demoted: [{ vendor: "bravo", reason: DATED }],
    }));
    assert.deepEqual(movesWithNoDatedReason(demotedWithADate, listedTogether), []);
  });

  it("reads a section that names the window it covers as free to stop naming someone", () => {
    const windowed = (vendors: string[]) => ({
      heading: "Recently Discovered",
      note: "2 changes we found in the last 30 days whose effective date the vendor's page does not state.",
      vendors,
    });
    const inTheWindow = surfacesOf(aPage({ title: TITLE, sections: [windowed(["alfa", "bravo"])] }));
    const outOfIt = surfacesOf(aPage({ title: TITLE, sections: [windowed(["alfa"])] }));
    assert.deepEqual(vendorsNoLongerNamed(inTheWindow, outOfIt), []);
    assert.deepEqual(movesWithNoDatedReason(inTheWindow, outOfIt), []);
  });

  it("reads a dated log that never drops a record as no bar to a windowed section's exemption", () => {
    const windowed = (vendors: string[]) => ({
      heading: "At Risk",
      note: `Named here while a demotion is in force — an event in the last 180 days, or a standing condition.`,
      vendors,
    });
    const log = { heading: "Change Timeline", note: A_COMPLETE_LOG_NOTICE, vendors: ["alfa", "bravo"] };
    const inTheWindow = surfacesOf(aPage({ title: TITLE, sections: [windowed(["alfa", "bravo"]), log] }));
    const outOfIt = surfacesOf(aPage({ title: TITLE, sections: [windowed(["alfa"]), log] }));
    assert.deepEqual(movesWithNoDatedReason(inTheWindow, outOfIt), []);

    const undeclared = { ...log, note: "The changes we hold for this category, newest first." };
    const alsoNamedWithNoWindow = surfacesOf(aPage({ title: TITLE, sections: [windowed(["alfa", "bravo"]), undeclared] }));
    const droppedThere = surfacesOf(aPage({ title: TITLE, sections: [windowed(["alfa"]), undeclared] }));
    assert.deepEqual(movesWithNoDatedReason(alsoNamedWithNoWindow, droppedThere), ["bravo"]);
  });

  it("reads a name held only by a section that declares itself a log as earning no exemption", () => {
    const log = (vendors: string[]) => ({ heading: "Change Timeline", note: A_COMPLETE_LOG_NOTICE, vendors });
    const named = surfacesOf(aPage({ title: TITLE, sections: [listing(["alfa"]), log(["bravo"])] }));
    const gone = surfacesOf(aPage({ title: TITLE, sections: [listing(["alfa"])] }));
    assert.deepEqual(vendorsNoLongerNamed(named, gone), ["bravo"]);
  });

  it("reads a section that names no window as not free to stop naming someone", () => {
    const droppedEntirely = surfacesOf(aPage({ title: TITLE, sections: [listing(["alfa"])] }));
    assert.deepEqual(vendorsNoLongerNamed(listedTogether, droppedEntirely), ["bravo"]);
  });

  it("reads a vendor it demoted with a date yesterday as accounted for when it drops", () => {
    const demotedWithADate = surfacesOf(aPage({
      title: TITLE,
      sections: [listing(["alfa"])],
      demoted: [{ vendor: "bravo", reason: DATED }],
    }));
    const gone = surfacesOf(aPage({ title: TITLE, sections: [listing(["alfa"])] }));
    assert.deepEqual(vendorsNoLongerNamed(demotedWithADate, gone), []);
    assert.deepEqual(vendorsNoLongerNamed(gone, demotedWithADate), ["bravo"]);
  });

  it("compares structured names with their destinations through a year-label transition", () => {
    const page = (name: string, url: string | null, day: string) => surfacesOf(`<script type="application/ld+json">${JSON.stringify({
      "@type": "ItemList", itemListElement: [{ item: { name, ...(url === null ? {} : { url }) } }],
    })}</script>`, day);
    const before = page("Guide 2026", "/a", "2026-12-09");
    assert.deepEqual(itemListChangesWithoutReason(before, page("Guide 2026–2027", "/a", "2026-12-10")), []);
    assert.notEqual(itemListChangesWithoutReason(before, page("Guide 2026–2027", "/b", "2026-12-10")).length, 0);
    assert.notEqual(itemListChangesWithoutReason(before, page("Other 2026–2027", "/a", "2026-12-10")).length, 0);
    assert.notEqual(itemListChangesWithoutReason(before, page("Guide 2026–2027", null, "2026-12-10")).length, 0);
    assert.notEqual(itemListChangesWithoutReason(before, page("Guide 2026–2028", "/a", "2026-12-10")).length, 0);
    assert.deepEqual(itemListChangesWithoutReason(before, page("Guide 2026", "/a", "2026-12-10")), []);
    assert.deepEqual(itemListChangesWithoutReason(page("Guide 2026: Changes in 2026", "/a", "2026-12-09"), page("Guide 2026–2027: Changes in 2026", "/a", "2026-12-10")), []);
  });

  it("keeps an unrelated FAQ rewrite visible alongside a dated sentence", () => {
    const page = (description: string, answer: string, day: string) => surfacesOf(`<meta name="description" content="${description}"><script type="application/ld+json">${JSON.stringify({
      "@type": "Question", name: "Which?", acceptedAnswer: { text: answer },
    })}</script>`, day);
    const before = page("Read on 2026-12-08.", "Use alfa.", "2026-12-09");
    const after = page("Read on 2026-12-09.", "Use bravo.", "2026-12-10");
    assert.deepEqual(sentencesItChangedWithoutSayingWhy(before, after), [":: Use alfa.", ":: Use bravo."]);
    assert.deepEqual(sentencesItChangedWithoutSayingWhy(page("History 2026.", "Use alfa.", "2026-12-09"), page("History 2026.", "Use alfa.", "2026-12-10")), []);
  });

  it("detects FAQ sentences exchanged between questions", () => {
    const page = (first: string, second: string) => surfacesOf(`<script type="application/ld+json">${JSON.stringify([
      { "@type": "Question", name: "First?", acceptedAnswer: { text: `Intro. ${first}` } },
      { "@type": "Question", name: "Second?", acceptedAnswer: { text: `Intro. ${second}` } },
    ])}</script>`);
    assert.notEqual(sentencesItChangedWithoutSayingWhy(page("Use alfa.", "Use bravo."), page("Use bravo.", "Use alfa.")).length, 0);
  });

  it("accepts only the complete observed FAQ transitions on their observed days", () => {
    for (const transition of OBSERVED_FAQ_TRANSITIONS) {
      const page = (answer: string, day: string) => {
        const [name, text] = answer.split(" :: ");
        return surfacesOf(`<script type="application/ld+json">${JSON.stringify({ "@type": "Question", name, acceptedAnswer: { text } })}</script>`, day);
      };
      const before = page(transition.before, "2026-12-09");
      assert.deepEqual(sentencesItChangedWithoutSayingWhy(before, page(transition.after, "2026-12-10")), []);
      assert.notEqual(sentencesItChangedWithoutSayingWhy(before, page(`${transition.after} Unrelated rewrite.`, "2026-12-10")).length, 0);
      assert.notEqual(sentencesItChangedWithoutSayingWhy(page(`${transition.before} Unrelated rewrite.`, "2026-12-09"), page(transition.after, "2026-12-10")).length, 0);
      assert.notEqual(sentencesItChangedWithoutSayingWhy(page(transition.before, "2026-12-10"), page(transition.after, "2026-12-11")).length, 0);
    }
  });

  it("reads a sentence that changes with a date in it as the page dating the change", () => {
    const said = surfacesOf(aPage({ title: TITLE, description: "We hold 2 offers here.", sections: [listing(["alfa", "bravo"])] }));
    const dated = surfacesOf(aPage({
      title: TITLE,
      description: "We hold 2 offers here. We could not read the page we cite for bravo when we last looked, on 2026-09-09.",
      sections: [listing(["alfa", "bravo"])],
    }));
    assert.deepEqual(sentencesItChangedWithoutSayingWhy(said, dated), []);
  });

  it("reads a sentence that only recounts a figure as the page recounting, not renaming", () => {
    const said = surfacesOf(aPage({ title: TITLE, description: "We hold 2 offers here.", sections: [listing(["alfa", "bravo"])] }));
    const recounted = surfacesOf(aPage({ title: TITLE, description: "We hold 3 offers here.", sections: [listing(["alfa", "bravo"])] }));
    assert.deepEqual(sentencesItChangedWithoutSayingWhy(said, recounted), []);
  });

  it("reads a sentence that says something else tomorrow as the page not saying why", () => {
    const said = surfacesOf(aPage({ title: TITLE, description: "We hold 2 offers here.", sections: [listing(["alfa", "bravo"])] }));
    const rewritten = surfacesOf(aPage({
      title: TITLE,
      description: "We hold 2 offers here. 1 of them dropped off the ranked list.",
      sections: [listing(["alfa", "bravo"])],
    }));
    assert.deepEqual(sentencesItChangedWithoutSayingWhy(said, rewritten), ["# of them dropped off the ranked list."]);
  });

  it("reads a sentence that names the days it covers as the page dating the change", () => {
    for (const days of ["October 19\u201325, 2026", "October 26 \u2013 November 1, 2026"]) {
      const before = surfacesOf(aPage({ title: TITLE, description: `2 pricing changes scheduled for developer tools during ${days}.`, sections: [listing(["alfa", "bravo"])] }));
      const after = surfacesOf(aPage({ title: TITLE, description: `2 pricing changes tracked for developer tools during ${days}.`, sections: [listing(["alfa", "bravo"])] }));
      assert.deepEqual(sentencesItChangedWithoutSayingWhy(before, after), [], days);
    }
  });

  it("reads a sentence naming a month and a year but no range of days as the page not saying why", () => {
    const before = surfacesOf(aPage({ title: TITLE, description: "2 pricing changes scheduled for developer tools during October 2026.", sections: [listing(["alfa", "bravo"])] }));
    const after = surfacesOf(aPage({ title: TITLE, description: "2 pricing changes tracked for developer tools during October 2026.", sections: [listing(["alfa", "bravo"])] }));
    assert.deepEqual(sentencesItChangedWithoutSayingWhy(before, after).length, 2);
  });
});

describe("the rule that decides it is published where a reader can find it", () => {
  it("states the rule and the reason no field replaces it on /criteria", async () => {
    const scratch = mkdtempSync(path.join(tmpdir(), "named-subsets-criteria-"));
    const { proc, base } = await startServer(path.join(scratch, "inventory.json"), 0);
    try {
      const body = await (await fetch(`${base}/criteria`)).text();
      const text = stripTags(body);
      assert.ok(text.includes(NAMED_SUBSET_RULE), "/criteria does not state the rule the pages follow");
      assert.ok(text.includes(NAMED_SUBSET_FIELD_RULE), "/criteria does not say why no field picks the members instead");
      assert.ok(body.includes('id="subsets"'), "nothing on a page can link to the rule it says it follows");
    } finally {
      proc.kill();
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it("prints on the home page as many changes as the length it states, or every one it holds", async () => {
    const scratch = mkdtempSync(path.join(tmpdir(), "named-subsets-home-"));
    const { proc, base } = await startServer(path.join(scratch, "inventory.json"), 0);
    try {
      const body = await (await fetch(`${base}/`)).text();
      const onThisDay = new Date().toISOString().slice(0, 10);
      const held = loadDealChanges();
      const futureRecords = changesTheVendorMade(held).filter(change => change.date > onThisDay);
      const stated = statedDeadlines(
        deadlineTextsOf(loadOffers(), changesTheVendorMade(recordsStillInForce(held)).filter(change => change.date <= onThisDay)),
        futureRecords,
        onThisDay,
      );
      const sections = [
        {
          id: "changing-soon",
          entry: "cs-entry",
          states: atMostShownHere(UPCOMING_DEADLINES_ON_THE_HOME_PAGE),
          whenNoneQualify: stripTags(NOTHING_CHANGING_SOON_HTML),
          cap: UPCOMING_DEADLINES_ON_THE_HOME_PAGE,
          qualifying: futureRecords.filter(changeTouchesTheListing).length + stated.filter(deadline => !deadline.record || changeTouchesTheListing(deadline.record)).length,
        },
        {
          id: "recent-changes",
          entry: "rc-entry",
          states: onlyTheMostRecentShown(RECENT_CHANGES_ON_THE_HOME_PAGE),
          whenNoneQualify: null,
          cap: RECENT_CHANGES_ON_THE_HOME_PAGE,
          qualifying: held.filter(change => change.date <= onThisDay && changeTouchesTheListing(change)).length,
        },
      ];
      for (const section of sections) {
        const at = body.indexOf(`id="${section.id}"`);
        assert.ok(at !== -1, `the home page serves no section with id="${section.id}", so nothing below reads its stated length`);
        const ends = body.indexOf('<div class="divider">', at);
        const region = body.slice(at, ends === -1 ? undefined : ends);
        const expected = section.qualifying === 0 && section.whenNoneQualify ? section.whenNoneQualify : section.states;
        assert.ok(
          stripTags(region).includes(expected),
          `"${section.id}" holds ${section.qualifying} that qualify and does not print "${expected}"`,
        );
        const printed = [...region.matchAll(new RegExp(`class="${section.entry}"`, "g"))].length;
        assert.equal(
          printed,
          Math.min(section.cap, section.qualifying),
          `"${section.id}" states a length of ${section.cap} and holds ${section.qualifying} that qualify, and prints ${printed}`,
        );
      }
    } finally {
      proc.kill();
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it("publishes, in the sentence a section prints, the window that section's own filter reads", () => {
    assert.ok(
      NO_DEMOTION_IN_FORCE_RULE.includes(`in the last ${RECENT_CHANGE_WINDOW_DAYS} days`),
      "Stable Picks prints a window its own recent-change filter does not use",
    );
    assert.ok(
      A_DEMOTION_IN_FORCE_RULE.includes(`in the last ${VERDICT_WINDOW_DAYS} days`),
      "At-Risk Vendors prints a window the verdict engine does not use",
    );

    const dated = (daysAgo: number) =>
      new Date(Date.now() - daysAgo * A_DAY_IN_MS).toISOString().slice(0, 10);
    const newestChangeFor = new Map<string, string>();
    for (const change of changesTheVendorMade(loadDealChanges())) {
      const key = change.vendor.toLowerCase();
      if (change.date > (newestChangeFor.get(key) ?? "")) newestChangeFor.set(key, change.date);
    }
    const inside = dated(RECENT_CHANGE_WINDOW_DAYS - 1);
    const outside = dated(RECENT_CHANGE_WINDOW_DAYS + 1);
    const offers = loadOffers();
    const keptByTheFilter = new Set(
      stablePicksAmong(offers.map(offer => ({ vendor: offer.vendor, risk_level: "stable" as const }))).map(offer => offer.vendor),
    );
    const disagreeing = offers.filter(offer => {
      const newest = newestChangeFor.get(offer.vendor.toLowerCase());
      if (newest === undefined || (newest > outside && newest < inside)) return false;
      return (newest >= inside) !== !keptByTheFilter.has(offer.vendor);
    });
    assert.deepEqual(
      disagreeing.slice(0, 4).map(offer => `${offer.vendor}: newest ${newestChangeFor.get(offer.vendor.toLowerCase())}`),
      [],
      `${disagreeing.length} vendors are kept out of Stable Picks, or let in, on a window the published ${RECENT_CHANGE_WINDOW_DAYS}-day sentence does not account for, so a section states one window and filters on another`,
    );
  });
});

const ABOVE_ANY_CAP = ["cloudflare-d1", "cloudflare-workers"];
const BELOW_EVERY_CAP = ["qdrant", "kaggle"];

interface TieBreakBlock { tie_count: number; ranked_total: number }
interface ApiDetails { offer: { vendor: string }; relatedVendors: string[]; alternatives: { vendor: string }[]; tie_break: TieBreakBlock }
interface ApiVendorRisk { alternatives: { vendor: string }[]; tie_break: TieBreakBlock }
interface ApiStack { stack: { role: string; reason: string; candidates: unknown[]; tie_break: TieBreakBlock }[] }

async function mcpSession(base: string): Promise<{ endpoint: string; headers: Record<string, string> }> {
  const endpoint = `${base}/mcp`;
  const accept = "application/json, text/event-stream";
  const init = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: accept },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "named-subsets", version: "1.0.0" } } }),
  });
  const headers = { "Content-Type": "application/json", Accept: accept, "Mcp-Session-Id": init.headers.get("mcp-session-id") ?? "" };
  await fetch(endpoint, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) });
  return { endpoint, headers };
}

function jsonRpcResult(body: string): { result?: { contents?: { text?: string }[]; content?: { text?: string }[] } } {
  const line = body.split("\n").find((l) => l.startsWith("data: ")) ?? body;
  return JSON.parse(line.replace(/^data: /, ""));
}

async function callMcpTool(base: string, name: string, args: Record<string, unknown>): Promise<unknown> {
  const { endpoint, headers } = await mcpSession(base);
  const res = await fetch(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } }),
  });
  return JSON.parse(jsonRpcResult(await res.text()).result?.content?.[0]?.text ?? "{}");
}

async function readMcpResources(base: string, uris: string[]): Promise<Map<string, string>> {
  const { endpoint, headers } = await mcpSession(base);
  const read = new Map<string, string>();
  for (const uri of uris) {
    const res = await fetch(endpoint, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "resources/read", params: { uri } }) });
    read.set(uri, jsonRpcResult(await res.text()).result?.contents?.[0]?.text ?? "");
  }
  return read;
}

describe("every door that names alternatives names the whole ranked order", () => {
  const namesFrom = (list: { vendor: string }[]): string[] => list.map((a) => a.vendor).sort();

  it("names every alternative it ranked, at both JSON doors, for every vendor the catalogue holds", () => {
    const offers = loadOffers();
    const vendors = [...new Map(offers.map((o) => [o.vendor.trim().toLowerCase(), o.vendor])).values()];
    const short: string[] = [];
    const disagreeing: string[] = [];
    const undercounted: string[] = [];
    let read = 0;

    for (const vendor of vendors) {
      const details = getOfferDetails(vendor, true);
      if ("error" in details) continue;
      read++;
      const ranked = details.offer.tie_break.ranked_total;
      const candidates = substitutesFor(offers, offers.find((o) => o.vendor === vendor)!).length;
      const alternatives = details.offer.alternatives ?? [];

      if (ranked !== candidates) undercounted.push(`${vendor} ranked ${ranked} of ${candidates} substitutes`);
      if (ranked < details.offer.tie_break.tie_count) undercounted.push(`${vendor} ranked ${ranked} under a tie of ${details.offer.tie_break.tie_count}`);
      if (alternatives.length !== ranked) short.push(`/api/details ${vendor} names ${alternatives.length} of ${ranked}`);
      if (details.offer.relatedVendors.length !== ranked) short.push(`relatedVendors ${vendor} names ${details.offer.relatedVendors.length} of ${ranked}`);

      const risk = checkVendorRisk(vendor);
      if ("error" in risk) continue;
      const riskRanked = risk.result.tie_break.ranked_total;
      if (risk.result.alternatives.length !== riskRanked) short.push(`/api/vendor-risk ${vendor} names ${risk.result.alternatives.length} of ${riskRanked}`);
      if (namesFrom(alternatives).join("|") !== namesFrom(risk.result.alternatives).join("|")) {
        disagreeing.push(`${vendor}: details names ${alternatives.length}, vendor-risk names ${risk.result.alternatives.length}`);
      }
    }

    assertCoversPopulation(read, vendorsInTheCatalogue(), "vendors read through both JSON doors");
    assert.deepEqual(undercounted.slice(0, 5), [], `a door ranked fewer entries than the catalogue holds substitutes for (${undercounted.length} vendors)`);
    assert.deepEqual(short.slice(0, 5), [], `a door named a prefix of the order it ranked (${short.length} doors)`);
    assert.deepEqual(disagreeing.slice(0, 5), [], `the two JSON doors named different alternatives for the same vendor (${disagreeing.length} vendors)`);
  });

  it("answers a vendor with more alternatives than any cap the same way at all three doors", async () => {
    const scratch = mkdtempSync(path.join(tmpdir(), "named-subsets-doors-"));
    const { proc, base } = await startServer(path.join(scratch, "inventory.json"), 0);
    try {
      for (const slug of ABOVE_ANY_CAP) {
        const details = await (await fetch(`${base}/api/details/${slug}?alternatives=true`)).json() as ApiDetails;
        const named = details.alternatives.length;
        assert.ok(named > 5, `${slug} must hold more alternatives than the largest cap for this to be a control, got ${named}`);
        assert.equal(named, details.tie_break.ranked_total, `/api/details/${slug} names ${named} of the ${details.tie_break.ranked_total} it ranked`);
        assert.deepEqual(details.alternatives.map((a) => a.vendor), details.relatedVendors, `/api/details/${slug} disagrees with its own relatedVendors`);

        const risk = await (await fetch(`${base}/api/vendor-risk/${encodeURIComponent(details.offer.vendor)}`)).json() as ApiVendorRisk;
        assert.equal(risk.alternatives.length, risk.tie_break.ranked_total, `/api/vendor-risk/${details.offer.vendor} names ${risk.alternatives.length} of the ${risk.tie_break.ranked_total} it ranked`);
        assert.deepEqual(namesFrom(risk.alternatives), namesFrom(details.alternatives), `the two JSON doors name different alternatives for ${slug}`);

        const page = await (await fetch(`${base}/vendor/${slug}`)).text();
        const section = page.slice(page.indexOf('<h2 id="alternatives">'));
        const claim = section.match(/The list above is every one of the (\d+) entries in that order, not a prefix of it\./);
        assert.ok(claim, `/vendor/${slug} publishes no claim about how much of the order it shows`);
        assert.equal(Number(claim[1]), named, `/vendor/${slug} shows ${claim[1]} alternatives where its own JSON names ${named}`);
        const onThePage = [...section.matchAll(/<td><a href="\/vendor\/([a-z0-9.-]+)">/g)].map((m) => m[1]).sort();
        assert.deepEqual(namesFrom(details.alternatives).map(toSlug).sort(), onThePage, `/api/details/${slug} and /vendor/${slug} name different alternatives`);
      }
    } finally {
      proc.kill();
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it("answers a vendor holding fewer alternatives than any cap the same way at all three doors", async () => {
    const scratch = mkdtempSync(path.join(tmpdir(), "named-subsets-under-"));
    const { proc, base } = await startServer(path.join(scratch, "inventory.json"), 0);
    try {
      for (const slug of BELOW_EVERY_CAP) {
        const details = await (await fetch(`${base}/api/details/${slug}?alternatives=true`)).json() as ApiDetails;
        const named = details.alternatives.length;
        assert.ok(named > 0 && named <= 3, `${slug} must hold at most the smallest cap for this to be a control, got ${named}`);
        assert.equal(named, details.tie_break.ranked_total, `/api/details/${slug} names ${named} of the ${details.tie_break.ranked_total} it ranked`);
        const risk = await (await fetch(`${base}/api/vendor-risk/${encodeURIComponent(details.offer.vendor)}`)).json() as ApiVendorRisk;
        assert.deepEqual(namesFrom(risk.alternatives), namesFrom(details.alternatives), `the two JSON doors name different alternatives for ${slug}`);
      }
    } finally {
      proc.kill();
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it("publishes on every stack role the same total its own reason states", async () => {
    const scratch = mkdtempSync(path.join(tmpdir(), "named-subsets-stack-"));
    const { proc, base } = await startServer(path.join(scratch, "inventory.json"), 0);
    try {
      const stack = await (await fetch(`${base}/api/stack?use_case=saas`)).json() as ApiStack;
      assert.ok(stack.stack.length > 0, "/api/stack names no role, so it states no total");
      for (const role of stack.stack) {
        const stated = role.reason.match(/(\d+) of (\d+) .* carry no recorded demerit/);
        assert.ok(stated, `the ${role.role} role states no total for the order it picked from`);
        assert.equal(role.tie_break.tie_count, Number(stated[1]), `the ${role.role} role publishes a tie of ${role.tie_break.tie_count} and says ${stated[1]}`);
        assert.equal(role.tie_break.ranked_total, Number(stated[2]), `the ${role.role} role publishes a total of ${role.tie_break.ranked_total} and says ${stated[2]}`);
        assert.ok(role.tie_break.ranked_total >= role.candidates.length, `the ${role.role} role names ${role.candidates.length} out of a published total of ${role.tie_break.ranked_total}`);
      }
    } finally {
      proc.kill();
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it("names on the MCP search tool every alternative its own JSON door names", async () => {
    const scratch = mkdtempSync(path.join(tmpdir(), "named-subsets-tool-"));
    const { proc, base } = await startServer(path.join(scratch, "inventory.json"), 0);
    try {
      for (const slug of [...ABOVE_ANY_CAP, ...BELOW_EVERY_CAP]) {
        const details = await (await fetch(`${base}/api/details/${slug}?alternatives=true`)).json() as ApiDetails;
        const answered = await callMcpTool(base, "search_deals", { vendor: details.offer.vendor }) as { alternatives?: { vendor: string }[]; tie_break: TieBreakBlock };
        const named = answered.alternatives ?? [];
        assert.equal(named.length, answered.tie_break.ranked_total, `search_deals names ${named.length} of the ${answered.tie_break.ranked_total} it ranked for ${slug}`);
        assert.deepEqual(namesFrom(named), namesFrom(details.alternatives), `search_deals and /api/details name different alternatives for ${slug}`);
      }
    } finally {
      proc.kill();
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it("names the whole order on the MCP vendor resource and says that is what it is", async () => {
    const offers = loadOffers();
    const slugs = [...ABOVE_ANY_CAP, ...BELOW_EVERY_CAP];
    const scratch = mkdtempSync(path.join(tmpdir(), "named-subsets-mcp-"));
    const { proc, base } = await startServer(path.join(scratch, "inventory.json"), 0);
    try {
      const read = await readMcpResources(base, slugs.map((s) => `agentdeals://vendor/${s}`));
      for (const slug of slugs) {
        const match = offers.find((o) => toSlug(o.vendor) === slug)!;
        const text = read.get(`agentdeals://vendor/${slug}`) ?? "";
        const details = getOfferDetails(match.vendor, true);
        assert.ok(!("error" in details), `${slug} is not answered by /api/details`);
        const alternatives = ("offer" in details ? details.offer.alternatives : []) ?? [];
        assert.ok(alternatives.length > 0, `${slug} names no alternatives, so the MCP resource has nothing to be read against`);
        assert.ok(text.includes(wholeRankedOrderList(alternatives.length)), `the MCP vendor resource for ${slug} does not say how much of the order it names`);
        for (const a of alternatives) {
          assert.ok(text.includes(`- **${a.vendor}**`), `the MCP vendor resource for ${slug} does not name ${a.vendor}, which its own JSON door does`);
        }
      }
    } finally {
      proc.kill();
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
