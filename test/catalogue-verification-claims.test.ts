import { describe, it, before, after } from "node:test";
import assert from "node:assert";
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { confirmationCoverage, confirmationCoverageSentence, loadDealChanges, loadOffers, CONFIRMATION_WINDOW_DAYS } from "../dist/data.js";
import { confirmationDate, CONFIRMED_DATE_LABEL } from "../dist/read-date.js";
import { toSlug } from "../dist/slug.js";
import { freePlanExcerptHtml } from "../dist/source-citation.js";
import { assertCoversPopulation, assertPopulationFloor, categoriesInTheCatalogue } from "./population-floor.ts";
import { everyRouteTheSitemapPublishes } from "./sitemap-routes.ts";
import { bundleExclusions, everyFileThisRepositoryPublishes, excludedFromTheBundle } from "./published-files.ts";
import { readdirSync } from "node:fs";

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const A_DAY_IN_MS = 86400000;

const A_VERIFICATION_ADJECTIVE = /\b(?:verified|human-verified|fact-checked|fact checked)\b/i;
const A_SENTENCE = /(?:[^.!?\n]|(?<=\d)\.(?=\d))+[.!?]*/g;
const A_CATALOGUE_SCALE_FIGURE = /\b\d{1,3},?\d{3}\+?\b/;
const A_LISTING_SET = /\b(?:each|every|all)\b/i;
const A_CONFIRMED_OF_A_LISTING_SET =
  /Of the ([\d,]+) (.+?) entr(?:y|ies) we hold, ([\d,]+) (?:carry|carries) terms a read confirmed in the last (\d+) days\./;

const A_THING_WE_PUBLISH = /\b(?:deal|deals|data|pricing|listing|listings|results|entries|entry|record|records|offer|offers|catalogue|catalog|index)\b/i;
const ADDRESSED_TO_THE_READER = /\byou(?:r|rs|rself)?\b/i;
const BY_HAND = /human-verified|fact-checked|fact checked|verified by hand|read by hand/i;
const A_DATE_THE_CATALOGUE_CARRIES =
  /\b(?:data|catalogue|catalog|index)\b[^.\n]{0,60}\b(?:verified|checked|confirmed)\b[^.\n]{0,20}(?:as of|on)\s+\d{4}-\d{2}-\d{2}/i;

const FILES_EVERY_CHANNEL_LIST_MUST_REACH = [
  "README.md",
  "SKILL.md",
  "manifest.json",
  ".claude-plugin/plugin.json",
  "server.json",
  "package.json",
];

interface Served {
  path: string;
  prose: string;
}

function unescapeHtml(text: string): string {
  return text
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&mdash;/g, "—")
    .replace(/&ndash;/g, "–").replace(/&rsaquo;/g, "›").replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">");
}

function faqAnswers(html: string): string[] {
  const answers: string[] = [];
  for (const block of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    let parsed: any;
    try { parsed = JSON.parse(block[1]); } catch { continue; }
    if (parsed?.["@type"] !== "FAQPage") continue;
    for (const entry of parsed.mainEntity ?? []) {
      const text = entry?.acceptedAnswer?.text;
      if (typeof text === "string") answers.push(text);
    }
  }
  return answers;
}

function metaDescriptionOf(html: string): string {
  return unescapeHtml(html.match(/<meta name="description" content="([^"]*)"/)?.[1] ?? "");
}

function categoryRoutes(): string[] {
  return [...new Set(loadOffers().map((offer: { category: string }) => offer.category))]
    .map((name) => `/category/${toSlug(name)}`);
}

async function everyListingSetClaim(base: string): Promise<Served[]> {
  const served: Served[] = [];
  for (const route of categoryRoutes()) {
    const html = await (await fetch(`${base}${route}`)).text();
    const prose = [metaDescriptionOf(html), ...faqAnswers(html)].join("\n");
    assert.ok(prose.trim().length > 0, `${route} served no meta description or FAQ answer for this assertion to read`);
    served.push({ path: route, prose });
  }
  const ai = await (await fetch(`${base}/ai-free-tiers`)).text();
  served.push({ path: "/ai-free-tiers", prose: unescapeHtml(ai.replace(/<[^>]+>/g, " ")) });
  return served;
}

async function toolDescriptions(base: string): Promise<Served[]> {
  const opened = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Accept": "application/json, text/event-stream" },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1.0" } },
    }),
  });
  const session = opened.headers.get("mcp-session-id") ?? "";
  await opened.text();
  assert.ok(session, "the MCP door opened no session for tools/list to be asked on");
  const headers = {
    "Content-Type": "application/json",
    "Accept": "application/json, text/event-stream",
    "Mcp-Session-Id": session,
  };
  await fetch(`${base}/mcp`, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) });
  const listed = await fetch(`${base}/mcp`, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) });
  const tools = sseResponses(await listed.text()).find((r) => r.id === 2)?.result?.tools ?? [];
  assert.ok(tools.length > 0, "tools/list answered no tool for this assertion to read");
  const card = JSON.parse(await (await fetch(`${base}/.well-known/agent-card.json`)).text());
  const onTheCard = card.tools ?? [];
  assert.ok(onTheCard.length > 0, "the agent card publishes no tools[] for this assertion to read");
  return [
    ...tools.map((tool: any) => ({ path: `tools/list ${tool.name}`, prose: describedIn(tool).join("\n") })),
    ...onTheCard.map((tool: any) => ({ path: `agent card tools[] ${tool.name}`, prose: describedIn(tool).join("\n") })),
  ];
}

function startServer(clockShiftMs: number): Promise<{ proc: ChildProcess; base: string }> {
  return new Promise((resolve, reject) => {
    const args = clockShiftMs ? ["--import", path.join(REPO, "scripts", "shifted-clock.mjs")] : [];
    const proc = spawn("node", [...args, path.join(REPO, "dist", "serve.js")], {
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        TZ: "UTC",
        PORT: "0",
        BASE_URL: "http://localhost",
        AGENTDEALS_CLOCK_SHIFT_MS: String(clockShiftMs),
      },
    });
    const timeout = setTimeout(() => { proc.kill(); reject(new Error("Server startup timeout")); }, 60000);
    proc.stderr!.on("data", (data: Buffer) => {
      const match = data.toString().match(/running on http:\/\/localhost:(\d+)/);
      if (match) { clearTimeout(timeout); resolve({ proc, base: `http://localhost:${match[1]}` }); }
    });
    proc.on("error", (err) => { clearTimeout(timeout); reject(err); });
  });
}

function sseResponses(text: string): any[] {
  const results: any[] = [];
  for (const line of text.split("\n")) {
    if (line.startsWith("data: ")) {
      try { results.push(JSON.parse(line.slice(6))); } catch { /* not a JSON frame */ }
    }
  }
  return results;
}

async function initialize(base: string): Promise<{ serverInfo: any; instructions: string }> {
  const res = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Accept": "application/json, text/event-stream" },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1.0" } },
    }),
  });
  const initResp = sseResponses(await res.text()).find((r) => r.id === 1);
  assert.ok(initResp?.result, "the MCP door answered no initialize result for this assertion to read");
  return { serverInfo: initResp.result.serverInfo ?? {}, instructions: initResp.result.instructions ?? "" };
}

async function everySelfDescription(base: string): Promise<Served[]> {
  const card = JSON.parse(await (await fetch(`${base}/.well-known/agent-card.json`)).text());
  const { serverInfo, instructions } = await initialize(base);
  const documents: Served[] = [
    { path: "/.well-known/agent-card.json", prose: [card.description, JSON.stringify(card.catalogue)].join(" ") },
    { path: "MCP serverInfo.description", prose: String(serverInfo.description ?? "") },
    { path: "MCP instructions", prose: instructions },
    { path: "/llms.txt", prose: await (await fetch(`${base}/llms.txt`)).text() },
    { path: "/llms-full.txt", prose: await (await fetch(`${base}/llms-full.txt`)).text() },
    { path: "/AGENTS.md", prose: await (await fetch(`${base}/AGENTS.md`)).text() },
  ];
  for (const document of documents) {
    assert.ok(document.prose.length > 0, `${document.path} served nothing for this assertion to read`);
  }
  return documents;
}

function censusOn(shiftMs: number): number {
  return confirmationCoverage(loadOffers(), new Date(Date.now() + shiftMs)).confirmed_within_90_days;
}

function aCategoryWhoseCensusMovesBy(days: number): { route: string; held: any[] } | null {
  const offers = loadOffers();
  const later = new Date(Date.now() + days * A_DAY_IN_MS);
  const moving = categoryRoutes()
    .map((route) => ({ route, held: offers.filter((offer: { category: string }) => `/category/${toSlug(offer.category)}` === route) }))
    .filter(({ held }) => confirmationCoverage(held).confirmed_within_90_days !== confirmationCoverage(held, later).confirmed_within_90_days)
    .sort((a, b) => b.held.length - a.held.length);
  return moving[0] ?? null;
}

function theFirstDayTheCensusMoves(): number {
  const today = censusOn(0);
  for (let day = 1; day <= 120; day++) {
    if (censusOn(day * A_DAY_IN_MS) !== today) return day;
  }
  return 0;
}

describe("what the self-description documents claim about confirmation", () => {
  let today: Served[] = [];
  let proc: ChildProcess | null = null;
  let servedFrom = "";

  before(async () => {
    const started = await startServer(0);
    proc = started.proc;
    servedFrom = started.base;
    today = await everySelfDescription(started.base);
  });

  after(() => { if (proc) proc.kill(); });

  it("names no catalogue-scale figure as verified, on any of them", () => {
    const claiming: string[] = [];
    for (const document of today) {
      for (const sentence of document.prose.match(A_SENTENCE) ?? []) {
        if (!A_CATALOGUE_SCALE_FIGURE.test(sentence)) continue;
        if (!A_VERIFICATION_ADJECTIVE.test(sentence)) continue;
        claiming.push(`${document.path}: ${sentence.trim()}`);
      }
    }
    assert.deepEqual(claiming, [], `${claiming.length} self-description sentences call a catalogue-scale figure verified`);
  });

  it("claims no hand-checking of the catalogue on any of them", () => {
    const claiming = today
      .filter((document) => /human-verified|fact-checked|fact checked|verified by hand|read by hand/i.test(document.prose))
      .map((document) => document.path);
    assert.deepEqual(claiming, [], `${claiming.length} self-description documents claim the catalogue is checked by hand`);
  });

  it("states the confirmation figure on every one of them", () => {
    const stated = confirmationCoverageSentence(confirmationCoverage());
    const silent = today.filter((document) => !document.prose.includes(stated)).map((document) => document.path);
    assert.deepEqual(silent, [], `${silent.length} self-description documents state a catalogue size and not how much of it a read confirmed`);
  });

  it("says which end of the range the catalogue dates run to", async () => {
    const card = today.find((document) => document.path === "/.well-known/agent-card.json")!;
    const catalogue = JSON.parse(card.prose.slice(card.prose.indexOf("{")));
    assert.ok(catalogue.catalogue_dated_between.oldest < catalogue.catalogue_dated_between.newest,
      "the card publishes one catalogue date where the entries span a range");
    const dates = loadOffers().map((o: { verifiedDate: string }) => o.verifiedDate).filter(Boolean).sort();
    assert.equal(catalogue.catalogue_dated_between.oldest, dates[0]);
    assert.equal(catalogue.catalogue_dated_between.newest, dates[dates.length - 1]);
  });

  it("reconciles the card with the endpoint that publishes the same measure", async () => {
    const card = today.find((document) => document.path === "/.well-known/agent-card.json")!;
    const catalogue = JSON.parse(card.prose.slice(card.prose.indexOf("{")));
    assert.ok(catalogue.confirmation_url.endsWith("/api/freshness"),
      "the card states a coverage figure and does not say where the same measure is published in full");
    const freshness = await (await fetch(`${servedFrom}/api/freshness`)).json() as any;
    assert.equal(catalogue.confirmed_within_90_days, freshness.confirmed_within_90_days);
    assert.equal(catalogue.freshness_score, freshness.freshness_score);
    assert.equal(catalogue.offers, freshness.total_offers);
    assert.ok(freshness.stamped_within_90_days > freshness.confirmed_within_90_days,
      "the card is publishing the count that flatters, not the one the endpoint calls a confirmation");
  });

  it("states how each change record was read rather than claiming they all were read by hand", async () => {
    const tracker = await (await fetch(`${servedFrom}/free-tier-tracker`)).text();
    assert.ok(!/Each change was read by hand/i.test(tracker), "the tracker still claims every record was read by hand");
    const stated = tracker.match(/(\d[\d,]*) of them were written by the scheduled re-read/);
    assert.ok(stated, "the tracker states no split between the scheduled re-read and a hand reading");
    const scheduled = loadDealChanges().filter((change: { detected_by?: string }) => change.detected_by).length;
    assert.ok(parseInt(stated[1].replace(/,/g, ""), 10) <= scheduled,
      `the tracker counts more scheduled readings than the ${scheduled} records carrying one`);
  });

  it("agrees with itself about one entry and about many", () => {
    assert.equal(
      confirmationCoverageSentence({ offers: 1, confirmed_within_90_days: 1, freshness_score: 100 }),
      `Of the 1 entry we hold, 1 carries terms a read confirmed in the last ${CONFIRMATION_WINDOW_DAYS} days.`,
    );
    assert.equal(
      confirmationCoverageSentence({ offers: 2000, confirmed_within_90_days: 2, freshness_score: 0 }),
      `Of the 2,000 entries we hold, 2 carry terms a read confirmed in the last ${CONFIRMATION_WINDOW_DAYS} days.`,
    );
  });

  it("counts the entries a read confirmed rather than the entries carrying a date", () => {
    const offers = loadOffers();
    const stamped = offers.filter((o: { verifiedDate: string }) => o.verifiedDate).length;
    const coverage = confirmationCoverage();
    assert.ok(coverage.confirmed_within_90_days < stamped,
      `the confirmed count ${coverage.confirmed_within_90_days} is not separating itself from the ${stamped} entries carrying a catalogue date`);
    const holdingNone = offers.filter((o: any) => confirmationDate(o) === null).length;
    assert.ok(holdingNone > 0, "every entry holds a confirmation, so this measure cannot show a shortfall");
  });
});

describe("what the files this repository publishes claim about confirmation", () => {
  const published = everyFileThisRepositoryPublishes();

  function claimsOver(prose: string): string[] {
    return (prose.match(A_SENTENCE) ?? [])
      .filter((sentence) => A_VERIFICATION_ADJECTIVE.test(sentence) && A_THING_WE_PUBLISH.test(sentence))
      .filter((sentence) => !ADDRESSED_TO_THE_READER.test(sentence))
      .map((sentence) => sentence.trim());
  }

  it("reads every file we ship, on every channel we ship it through", () => {
    for (const named of FILES_EVERY_CHANNEL_LIST_MUST_REACH) {
      const found = published.find((file) => file.path === named);
      assert.ok(found, `${named} is published and this population does not reach it`);
      assert.ok(found.channels.length > 0 && found.prose.length > 0, `${named} was reached with no channel or no prose to read`);
    }
    const channels = new Set(published.flatMap((file) => file.channels));
    assert.deepEqual([...channels].sort(), ["npm", "the MCP registry", "the extension bundle"],
      "a distribution channel dropped out of the derivation, so the files it carries are no longer read");

    const reached = new Set(published.map((file) => file.path));
    const missed = readdirSync(REPO)
      .filter((entry) => /\.(?:md|json)$/.test(entry) && entry !== "package-lock.json")
      .filter((entry) => !excludedFromTheBundle(entry) && !reached.has(entry));
    assert.deepEqual(missed, [], `${missed.length} root files the bundle carries were never read as published prose`);
  });

  it("leaves out only what no channel carries, and says so by excluding it", () => {
    const reached = new Set(published.map((file) => file.path));
    for (const named of bundleExclusions().filter((pattern) => /^[A-Za-z][\w.-]*\.(?:md|json)$/.test(pattern))) {
      if (named === "server.json") continue;
      assert.ok(!reached.has(named), `${named} is named as excluded from the bundle and still reached this population`);
    }
    assert.ok(!reached.has("CONTRIBUTING.md") && !reached.has("AGENT_README.md"),
      "a file no distribution carries is being read as published prose");
    assert.ok(reached.has("server.json"),
      "server.json is excluded from the bundle and filed with the registry, and only the registry channel can reach it");
  });

  it("calls nothing we publish verified, in any file we publish", () => {
    const claiming = published.flatMap((file) => claimsOver(file.prose).map((sentence) => `${file.path}: ${sentence}`));
    assert.deepEqual(claiming, [], `${claiming.length} sentences in the files we publish call what we hold verified`);
  });

  it("claims no hand-checking of the catalogue, in any file we publish", () => {
    const claiming = published.filter((file) => BY_HAND.test(file.prose)).map((file) => file.path);
    assert.deepEqual(claiming, [], `${claiming.length} published files claim the catalogue is checked by hand`);
  });

  it("states no date as the day the catalogue was verified", () => {
    const dated = published
      .map((file) => ({ path: file.path, found: file.prose.match(A_DATE_THE_CATALOGUE_CARRIES) }))
      .filter((read) => read.found)
      .map((read) => `${read.path}: ${read.found![0]}`);
    assert.deepEqual(dated, [], `${dated.length} published files state one date on which the whole catalogue was verified`);
  });

  it("reads the claim as one we make, not as one a contributor is asked to make", () => {
    const refused = [
      "AgentDeals indexes real, verified pricing data from 1,600+ developer infrastructure vendors across 67 categories.",
      "AgentDeals indexes real, verified pricing data from 1,500+ developer infrastructure vendors across 60 categories.",
      "Only return deals verified/added after this date.",
      "- Data verified as of 2026-03-14",
      "Returns verified deal details including specific limits, eligibility requirements, and verification dates.",
    ];
    for (const sentence of refused) {
      assert.deepEqual(claimsOver(sentence), [sentence], `this rule no longer refuses a sentence it was written for: ${sentence}`);
    }
    const kept = [
      "| `verifiedDate` | string | ISO date (YYYY-MM-DD) when you personally verified the deal on the vendor's site |",
      "Use this to verify that a recommended service still has its free tier.",
      "Every entry carries the day we last read the vendor's own page.",
    ];
    for (const sentence of kept) {
      assert.deepEqual(claimsOver(sentence), [], `this rule refuses a sentence that is true and addressed to its reader: ${sentence}`);
    }
  });

  it("reads a claim of hand-checking in the forms a published file would carry it in", () => {
    for (const stated of ["Every listing is human-verified.", "Each price is fact-checked.", "Each price is fact checked.", "The catalogue is verified by hand.", "Every entry is read by hand."]) {
      assert.ok(BY_HAND.test(stated), `this rule no longer refuses a claim that the catalogue is checked by hand: ${stated}`);
    }
    for (const stated of ["We read the vendor's own page and record the terms it states.", "A scheduled re-read wrote this entry."]) {
      assert.ok(!BY_HAND.test(stated), `this rule refuses a description of how a reading is actually made: ${stated}`);
    }
  });

  it("reads one date over the catalogue apart from a date over one record", () => {
    for (const stated of ["- Data verified as of 2026-03-14", "Catalogue checked on 2026-03-14", "This index was confirmed on 2026-03-14."]) {
      assert.ok(A_DATE_THE_CATALOGUE_CARRIES.test(stated), `this rule no longer refuses a date stated over the whole catalogue: ${stated}`);
    }
    for (const stated of ["Railway's terms were confirmed on 2026-09-14.", "We last read this page on 2026-09-14."]) {
      assert.ok(!A_DATE_THE_CATALOGUE_CARRIES.test(stated), `this rule refuses a date stated over one record: ${stated}`);
    }
  });
});

describe("the date a page prints beside its count", () => {
  let proc: ChildProcess | null = null;
  let base = "";

  before(async () => {
    const started = await startServer(0);
    proc = started.proc;
    base = started.base;
  });

  after(() => { if (proc) proc.kill(); });

  it("names the newest catalogue date as the newest, wherever it prints one", async () => {
    const offers = loadOffers();
    const carrying: string[] = [];
    for (const pagePath of ["/category/databases", "/category/design", "/compare/neon-vs-supabase"]) {
      const html = await (await fetch(`${base}${pagePath}`)).text();
      const meta = html.match(/<p class="(?:cat|page)-meta">([^<]*)<\/p>/)?.[1] ?? "";
      assert.ok(meta.length > 0, `${pagePath} carries no meta line for this assertion to read`);
      const dated = meta.match(/Catalogue dates here run to (\d{4}-\d{2}-\d{2})\./);
      if (!dated) continue;
      carrying.push(pagePath);
      assert.ok(!/\bverified\b/i.test(meta), `${pagePath} prints a date under the word verified: ${meta}`);
      const newest = offers.map((o: { verifiedDate: string }) => o.verifiedDate).filter(Boolean).sort().at(-1)!;
      assert.ok(dated[1] <= newest, `${pagePath} dates itself past the newest catalogue date we hold`);
    }
    assert.ok(carrying.length >= 2, `only ${carrying.length} of the pages checked print a catalogue date`);
  });
});

describe("what a listing page claims about the set it lists", () => {
  let proc: ChildProcess | null = null;
  let listings: Served[] = [];
  let tools: Served[] = [];

  before(async () => {
    const started = await startServer(0);
    proc = started.proc;
    listings = await everyListingSetClaim(started.base);
    tools = await toolDescriptions(started.base);
  });

  after(() => { if (proc) proc.kill(); });

  it("reads every category the catalogue holds", () => {
    const categories = listings.filter((listing) => listing.path.startsWith("/category/")).length;
    assertCoversPopulation(categories, categoriesInTheCatalogue(), "category pages read for a claim over their listings");
  });

  it("calls no set of listings verified, on any of them", () => {
    const claiming: string[] = [];
    for (const listing of listings) {
      for (const sentence of listing.prose.match(A_SENTENCE) ?? []) {
        if (!A_VERIFICATION_ADJECTIVE.test(sentence) || !A_LISTING_SET.test(sentence)) continue;
        claiming.push(`${listing.path}: ${sentence.trim()}`);
      }
    }
    assert.deepEqual(claiming.slice(0, 10), [], `${claiming.length} listing-page sentences call a whole set of listings verified`);
  });

  it("states how many of what it lists a read confirmed instead", () => {
    const silent = listings.filter((listing) => !A_CONFIRMED_OF_A_LISTING_SET.test(listing.prose)).map((listing) => listing.path);
    assert.deepEqual(silent.slice(0, 10), [], `${silent.length} listing pages state no confirmed count over the set they list`);
  });

  it("states the count the census takes over that category, not another one", () => {
    const offers = loadOffers();
    const wrong: string[] = [];
    for (const listing of listings.filter((l) => l.path.startsWith("/category/"))) {
      const stated = listing.prose.match(A_CONFIRMED_OF_A_LISTING_SET)!;
      const held = offers.filter((offer: { category: string }) => `/category/${toSlug(offer.category)}` === listing.path);
      const census = confirmationCoverage(held);
      const says = { held: Number(stated[1].replace(/,/g, "")), confirmed: Number(stated[3].replace(/,/g, "")) };
      if (says.held !== census.offers || says.confirmed !== census.confirmed_within_90_days) {
        wrong.push(`${listing.path} says ${says.confirmed} of ${says.held}, the census says ${census.confirmed_within_90_days} of ${census.offers}`);
      }
    }
    assert.deepEqual(wrong.slice(0, 10), [], `${wrong.length} category pages state a confirmed count the census does not`);
    const confirmed = listings
      .filter((l) => l.path.startsWith("/category/"))
      .reduce((total, l) => total + Number(l.prose.match(A_CONFIRMED_OF_A_LISTING_SET)![3].replace(/,/g, "")), 0);
    assert.equal(confirmed, confirmationCoverage().confirmed_within_90_days,
      "the categories do not add up to the catalogue the self-description documents state");
  });

  it("promises no verification in a tool description every client is charged for", () => {
    const claiming = tools.filter((tool) => A_VERIFICATION_ADJECTIVE.test(tool.prose)).map((tool) => tool.path);
    assert.deepEqual(claiming, [], `${claiming.length} tool descriptions promise a verified result`);
    assert.ok(tools.some((tool) => tool.path.startsWith("tools/list ")) && tools.some((tool) => tool.path.startsWith("agent card ")),
      "only one of the two surfaces publishing a tool description was read");
  });
});

describe("the figure moves with the store rather than with an edit", () => {
  it("restates it on a day the census says something different", async () => {
    const moves = theFirstDayTheCensusMoves();
    assert.ok(moves > 0, `the census does not move within ${CONFIRMATION_WINDOW_DAYS + 30} days, so this assertion has no second day to read`);
    const listing = aCategoryWhoseCensusMovesBy(moves);
    assert.ok(listing, `no category's census moves within ${moves} days, so a page-level figure has no second day to read`);

    for (const day of [0, moves]) {
      const shift = day * A_DAY_IN_MS;
      const { proc, base } = await startServer(shift);
      try {
        const documents = await everySelfDescription(base);
        const expected = confirmationCoverage(loadOffers(), new Date(Date.now() + shift));
        const wrong = documents
          .filter((document) => !document.prose.includes(confirmationCoverageSentence(expected)))
          .map((document) => document.path);
        assert.deepEqual(wrong, [], `on +${day} days, ${wrong.length} documents do not state ${expected.confirmed_within_90_days} of ${expected.offers}`);

        const html = await (await fetch(`${base}${listing.route}`)).text();
        const onThePage = [metaDescriptionOf(html), ...faqAnswers(html)].join("\n").match(A_CONFIRMED_OF_A_LISTING_SET);
        const overTheCategory = confirmationCoverage(listing.held, new Date(Date.now() + shift));
        assert.ok(onThePage, `on +${day} days, ${listing.route} states no confirmed count over the set it lists`);
        assert.equal(Number(onThePage[3].replace(/,/g, "")), overTheCategory.confirmed_within_90_days,
          `on +${day} days, ${listing.route} states ${onThePage[3]} where its own census counts ${overTheCategory.confirmed_within_90_days}`);
      } finally {
        proc.kill();
      }
    }

    assert.notEqual(censusOn(0), censusOn(moves * A_DAY_IN_MS),
      "both days were asserted against the same census, so a hard-coded figure would pass");
    assert.notEqual(
      confirmationCoverage(listing.held).confirmed_within_90_days,
      confirmationCoverage(listing.held, new Date(Date.now() + moves * A_DAY_IN_MS)).confirmed_within_90_days,
      `${listing.route} counts the same on both days, so a figure hard-coded into the page would pass`,
    );
  });
});

interface AnExemption {
  why: string;
  sentence?: RegExp;
  route?: RegExp;
  storedVerbatim?: boolean;
}

function everyStringIn(node: unknown, found: string[] = []): string[] {
  if (typeof node === "string") found.push(node);
  else if (Array.isArray(node)) {
    for (const entry of node) everyStringIn(entry, found);
    if (node.every((entry) => typeof entry === "string")) found.push(node.join("; "));
  } else if (node && typeof node === "object") for (const value of Object.values(node)) everyStringIn(value, found);
  return found;
}

function asOneRun(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function proseWeStoreAsTheVendorStatedIt(): string[] {
  return everyStringIn([loadOffers(), loadDealChanges()])
    .filter((held) => A_VERIFICATION_ADJECTIVE.test(held))
    .map(asOneRun);
}

const A_SHARED_RUN = 20;

function theWordInContext(said: string): string[] {
  const run = asOneRun(said);
  const at = run.search(/verified|humanverified|factchecked/);
  if (at < 0) return [];
  const probes = [28, 24, 20, 16].map((before) => run.slice(Math.max(0, at - before), at + 8))
    .concat([28, 24, 20].map((after) => run.slice(Math.max(0, at - 4), at + after)));
  return probes.filter((probe) => probe.length >= A_SHARED_RUN);
}

const A_MONTH = "January|February|March|April|May|June|July|August|September|October|November|December";
const A_PER_RECORD_STAMP = new RegExp(
  `\\b${CONFIRMED_DATE_LABEL} (?:\\d{4}-\\d{2}-\\d{2}|(?:${A_MONTH})(?: \\d{1,2}| \\d{4}))\\b`,
  "i",
);

const THE_WORD_IS_NOT_A_CLAIM_OVER_OUR_LISTINGS: AnExemption[] = [
  { why: "a withholding names the word in order to refuse the claim", sentence: /\b(?:cannot(?: yet)? be|could not be|was not|is not|were not|not)\s+(?:[a-z]+ly\s+)?(?:re-)?verified\b/i },
  { why: `the word names one record on one date, the form this repo labels ${CONFIRMED_DATE_LABEL}`, sentence: A_PER_RECORD_STAMP },
  { why: "the sentence is a record we store as the vendor stated it", storedVerbatim: true },
  { why: "the word qualifies whom a vendor checks, not what we list", sentence: /\bverified (?:students|teachers|recipients|paid signups?|compute spend|partners|domains?|accounts?)\b/i },
  { why: "Microsoft for Startups checks the applicant eligibility and progress", route: /^\/azure-free-tier-2026$/, sentence: /\b(?:Microsoft for Startups requires an application on its website and gives up to \$200 in credits immediately while eligibility is verified|Startups get up to \$150K in credits over time as they demonstrate verified progress, service adoption and Azure usage)\b/i },
  { why: "Microsoft for Startups checks progress", route: /^\/state-of-free-tiers$/, sentence: /^Eligible software startups; credits grow with verified progress and Azure usage\.$/ },
  { why: "Google One verifies student eligibility through SheerID", route: /^\/google-developer-program-2026$/, sentence: /^Eligible college students aged 18\+ in countries where the plan is offered, except Hong Kong, Macau and Tunisia, get a Google AI plan free for 12 months \(which plan depends on the school's country; redeem by December 31, 2026; student status is verified through SheerID, a payment method is required, and the plan then renews at its standard monthly price\)\.$/ },
  { why: "a bare column label is not a sentence about a set of listings", sentence: /^verified\s*\.?$/i },
  { why: "#1058 owns what a per-record stamp means on /best", route: /^\/best\// },
  { why: "#1081 AC-2 owns the freshness claim on the vs-pair pages", route: /^\/[a-z0-9-]+-vs-[a-z0-9-]+$/ },
  { why: "/criteria publishes what the word means", route: /^\/criteria$/ },
];

function familyOf(route: string): string {
  const parts = route.split("/").filter(Boolean);
  return parts.length > 1 ? `/${parts[0]}/*` : route;
}

function everyPageOfEveryFamily(routes: string[]): { family: string; route: string }[] {
  return [...routes].sort().map((route) => ({ family: familyOf(route), route }));
}

async function inBatches<T, R>(items: T[], size: number, each: (item: T) => Promise<R>): Promise<R[]> {
  const done: R[] = [];
  for (let at = 0; at < items.length; at += size) {
    done.push(...await Promise.all(items.slice(at, at + size).map(each)));
  }
  return done;
}

const A_PROSE_FIELD = new Set(["description", "text", "summary", "note", "disclaimer"]);

function describedIn(node: unknown, found: string[] = []): string[] {
  if (Array.isArray(node)) for (const entry of node) describedIn(entry, found);
  else if (node && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      if (A_PROSE_FIELD.has(key) && typeof value === "string") found.push(value);
      else describedIn(value, found);
    }
  }
  return found;
}

async function everyDoorTheOpenApiPublishes(base: string): Promise<string[]> {
  const spec = await (await fetch(`${base}/openapi.json`)).json() as { paths?: Record<string, unknown> };
  const doors = Object.keys(spec.paths ?? {}).filter((door) => !door.includes("{") && !door.includes(":"));
  assert.ok(doors.length > 0, "/openapi.json publishes no path for this population to be read from");
  return ["/openapi.json", ...doors];
}

interface ProseSurface {
  where: string;
  text: string;
  vendorQuotation?: boolean;
}

function proseSurfacesOf(html: string): ProseSurface[] {
  const surfaces: ProseSurface[] = [];
  const meta = html.match(/<meta name="description" content="([^"]*)"/);
  if (meta) surfaces.push({ where: "meta description", text: unescapeHtml(meta[1]!) });
  const og = html.match(/<meta property="og:description" content="([^"]*)"/);
  if (og) surfaces.push({ where: "og:description", text: unescapeHtml(og[1]!) });
  for (const block of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    let parsed: unknown;
    try { parsed = JSON.parse(block[1]!); } catch { continue; }
    for (const described of describedIn(parsed)) surfaces.push({ where: "JSON-LD description", text: described });
  }
  const stripped = html.replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<style[\s\S]*?<\/style>/g, " ")
    .replace(/<figure\b[^>]*\bclass="free-plan-excerpt"[^>]*>([\s\S]*?)<\/figure>/g, (figure) =>
      figure.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/g, (_quote: string, text: string) => {
        surfaces.push({ where: "quoted vendor excerpt", text: unescapeHtml(text.replace(/<[^>]+>/g, " ")), vendorQuotation: true });
        return ".\n";
      }));
  const broken = stripped.replace(/<\/(?:p|div|td|th|tr|li|h[1-6]|section|article|figcaption|blockquote)>/g, ".\n");
  surfaces.push({ where: "body", text: unescapeHtml(broken.replace(/<[^>]+>/g, " ")).replace(/[^\S\n]+/g, " ") });
  return surfaces;
}

function proseAnswersOf(served: string): ProseSurface[] {
  if (!served.trimStart().startsWith("{") && !served.trimStart().startsWith("[")) return proseSurfacesOf(served);
  try {
    return describedIn(JSON.parse(served)).map((text) => ({ where: "JSON description", text }));
  } catch {
    return proseSurfacesOf(served);
  }
}

function reasonForVerificationWord(route: string, surface: ProseSurface, said: string, vendorProse: string[]): string | undefined {
  if (surface.vendorQuotation) return "the word is inside an attributed vendor excerpt";
  return THE_WORD_IS_NOT_A_CLAIM_OVER_OUR_LISTINGS.find((one) => {
    if (one.sentence) return (one.route ? one.route.test(route) : true) && one.sentence.test(said);
    if (one.storedVerbatim !== true) return false;
    return theWordInContext(said).some((probe) => vendorProse.some((held) => held.includes(probe)));
  })?.why;
}

describe("verification words in withholding statements", () => {
  it("recognizes refusals with qualifying adverbs without excusing affirmative claims", () => {
    for (const said of ["The offer cannot be fully verified.", "The offer could not be independently verified.", "The offer cannot yet be verified."]) {
      assert.strictEqual(reasonForVerificationWord("/vendor/example", { where: "body", text: said }, said, []),
        "a withholding names the word in order to refuse the claim");
    }
    for (const said of ["Every listing is fully verified.", "All offers are independently verified."]) {
      assert.strictEqual(reasonForVerificationWord("/vendor/example", { where: "body", text: said }, said, []), undefined);
    }
  });
});

describe("Microsoft startup progress checks in the report", () => {
  it("recognizes only the complete eligibility cell on the report", () => {
    const route = "/state-of-free-tiers";
    const said = "Eligible software startups; credits grow with verified progress and Azure usage.";
    const surface = { where: "body", text: said };
    assert.strictEqual(reasonForVerificationWord(route, surface, said, []), "Microsoft for Startups checks progress");
    assert.strictEqual(reasonForVerificationWord("/vendor/example", surface, said, []), undefined);
    assert.strictEqual(reasonForVerificationWord(route, surface, `${said} All listings are verified.`, []), undefined);
    assert.strictEqual(reasonForVerificationWord(route, surface, said.replace("progress", "listings"), []), undefined);
  });
});

describe("student eligibility checks in the Google plan guide", () => {
  const route = "/google-developer-program-2026";
  const student = "Eligible college students aged 18+ in countries where the plan is offered, except Hong Kong, Macau and Tunisia, get a Google AI plan free for 12 months (which plan depends on the school's country; redeem by December 31, 2026; student status is verified through SheerID, a payment method is required, and the plan then renews at its standard monthly price).";
  const surface = { where: "body", text: student };

  it("recognizes only the complete student eligibility sentence on its guide", () => {
    assert.strictEqual(reasonForVerificationWord(route, surface, student, []), "Google One verifies student eligibility through SheerID");
    assert.strictEqual(reasonForVerificationWord("/vendor/example", surface, student, []), undefined);
    for (const said of ["All listings are verified.", `${student} All listings are verified.`, student.replace("student status", "all our listings"), student.replace("verified through SheerID", "verified through SheerID and all listings are verified")]) {
      assert.strictEqual(reasonForVerificationWord(route, surface, said, []), undefined, said);
    }
  });
});

describe("verification words inside attributed vendor excerpts", () => {
  const quote = freePlanExcerptHtml({
    text: "Email found · 1 credit Email verified · 0.5 credit. Credits reset monthly.",
    url: "https://example.test/pricing", read_on: "2026-10-31",
  }, (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"));
  const claim = "We verified Hunter.io's free tier.";

  function unexplainedIn(html: string): string[] {
    return proseAnswersOf(html).flatMap((surface) => (surface.text.match(A_SENTENCE) ?? [])
      .filter((said) => A_VERIFICATION_ADJECTIVE.test(said) && !reasonForVerificationWord("/vendor/example", surface, said.trim(), [])));
  }

  it("names the quotation reason and keeps the complete decimal quantity", () => {
    const surfaces = proseAnswersOf(quote);
    const excerpt = surfaces.find((surface) => surface.vendorQuotation)!;
    assert.ok(excerpt);
    const sentence = excerpt.text.match(A_SENTENCE)![0];
    assert.equal(sentence, "Email found · 1 credit Email verified · 0.5 credit.");
    assert.equal(reasonForVerificationWord("/vendor/example", excerpt, sentence, []), "the word is inside an attributed vendor excerpt");
    assert.deepEqual(unexplainedIn(quote), []);
  });

  it("still rejects our own sentence on either side of the quote", () => {
    for (const html of [`<p>${claim}</p>${quote}`, `${quote}<p>${claim}</p>`, `<p>${claim}</p>${quote}<p>${claim}</p>`,
      quote.replace("</figure>", `<p>${claim}</p></figure>`)]) {
      const found = unexplainedIn(html);
      assert.ok(found.length > 0, html);
      assert.ok(found.every((said) => said.includes("We verified Hunter")), found.join("\n"));
    }
  });

  it("keeps the attribution caption and other blockquotes inside the claim guard", () => {
    for (const html of [quote.replace("From example.test/pricing", claim), `<blockquote>${claim}</blockquote>`, quote.replace("free-plan-excerpt", "other-quote")]) {
      assert.ok(unexplainedIn(html).length > 0, html);
    }
  });

  it("does not excuse the same words in metadata or structured answers", () => {
    for (const html of [`<meta name="description" content="${claim}">${quote}`, `<meta property="og:description" content="${claim}">${quote}`,
      `<script type="application/ld+json">${JSON.stringify({ description: claim })}</script>${quote}`, JSON.stringify({ description: claim })]) {
      assert.ok(unexplainedIn(html).length > 0, html);
    }
  });

  it("separates adjacent sentences while retaining multiple decimal values", () => {
    assert.deepEqual("Verified at 0.5 credit and 1.25 credits. We verified all listings!".match(A_SENTENCE),
      ["Verified at 0.5 credit and 1.25 credits.", " We verified all listings!"]);
  });
});

describe("the word verified, over every page family the sitemap publishes", () => {
  let proc: ChildProcess | null = null;
  let published: string[] = [];
  let doors: string[] = [];
  let vendorProse: string[] = [];
  let read: { family: string; route: string }[] = [];
  let unexplained: string[] = [];
  const explainedBy = new Set<string>();
  let surfacesRead = 0;
  let carryingTheWord = 0;

  before(async () => {
    const started = await startServer(0);
    proc = started.proc;
    vendorProse = proseWeStoreAsTheVendorStatedIt();
    published = await everyRouteTheSitemapPublishes(started.base);
    doors = await everyDoorTheOpenApiPublishes(started.base);
    read = [...everyPageOfEveryFamily(published), ...doors.map((route) => ({ family: route, route }))];
    const served = await inBatches(read, 12, async ({ route }) => {
      const exemptRoute = THE_WORD_IS_NOT_A_CLAIM_OVER_OUR_LISTINGS.find((one) => one.route && !one.sentence && one.route.test(route));
      if (exemptRoute) { explainedBy.add(exemptRoute.why); return { route, html: null }; }
      return { route, html: await (await fetch(`${started.base}${route}`)).text() };
    });
    for (const { route, html } of served) {
      if (html === null) continue;
      for (const surface of proseAnswersOf(html)) {
        surfacesRead += 1;
        for (const sentence of surface.text.match(A_SENTENCE) ?? []) {
          if (!A_VERIFICATION_ADJECTIVE.test(sentence)) continue;
          carryingTheWord += 1;
          const said = sentence.trim();
          const reason = reasonForVerificationWord(route, surface, said, vendorProse);
          if (reason) explainedBy.add(reason);
          else unexplained.push(`${route} (${surface.where}): ${sentence.trim().slice(0, 200)}`);
        }
      }
    }
  });

  after(() => { if (proc) proc.kill(); });

  it("reads every door the OpenAPI document publishes, which no sitemap lists", () => {
    assert.ok(doors.length >= 10, `only ${doors.length} doors were derived from /openapi.json, so the API surface is not in the population`);
    for (const door of doors) {
      assert.ok(read.some((one) => one.route === door), `${door} is published and was not read`);
    }
  });

  it("reads a page from every family the sitemap publishes, rather than a list written by hand", () => {
    const families = new Set(published.map(familyOf));
    assert.deepEqual([...families].filter((family) => !read.some((one) => one.family === family)), [],
      "a family the sitemap publishes was not read");
    assert.ok(published.length >= loadOffers().length,
      `the sitemap published ${published.length} routes over ${loadOffers().length} offers we hold, so the population is not the site`);
    for (const family of ["/vendor/*", "/alternative-to/*", "/category/*", "/compare/*", "/best/*"]) {
      assert.ok(families.has(family), `${family} is published and is not in the population this sweep derives`);
    }
    assertPopulationFloor(families.size, 100, "page families derived from the sitemap");
  });

  it("applies no verification adjective to a set of listings we publish", () => {
    assert.deepEqual(unexplained.slice(0, 10), [],
      `${unexplained.length} served sentences call something of ours verified without a reason this test names`);
  });

  it("needs every reason it names, so a stale exemption cannot hide a family", () => {
    const unused = THE_WORD_IS_NOT_A_CLAIM_OVER_OUR_LISTINGS.filter((one) => !explainedBy.has(one.why)).map((one) => one.why);
    assert.deepEqual(unused, [], `${unused.length} exemptions matched nothing served, so they are covering for a page nobody reads`);
  });

  it("explains the word in fewer reasons than there are pages to explain", () => {
    assert.ok(THE_WORD_IS_NOT_A_CLAIM_OVER_OUR_LISTINGS.length <= 20,
      `${THE_WORD_IS_NOT_A_CLAIM_OVER_OUR_LISTINGS.length} exemptions is a census, not a reason list`);
  });

  it("reads enough prose carrying the word for the sweep to be able to fail", () => {
    assertPopulationFloor(surfacesRead, 2000, "prose surfaces read for a verification claim");
    assert.ok(carryingTheWord >= 30, `only ${carryingTheWord} served sentences carry the word at all, so the extractor is reading nothing`);
    assert.ok(vendorProse.length >= 10, `only ${vendorProse.length} stored records carry the word, so the store-derived exemption reads nothing`);
  });
});
