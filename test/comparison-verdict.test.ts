import { describe, it, before, after } from "node:test";
import assert from "node:assert";
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  comparisonVerdictText,
  freeTierFaqAnswer,
  freeTierVerdictSentence,
  moreStableSide,
  ratingIsWithheld,
  recordedChangesPhrase,
  stabilityFaqAnswer,
  stabilitySentences,
  stabilityVerdictClause,
  type ComparisonSide,
  type FreeTierSide,
} from "../dist/comparison-verdict.js";
import { buildComparisonMap } from "../dist/comparison-pairs.js";
import { changesTheVendorMade, enrichOffers, loadDealChanges, loadOffers } from "../dist/data.js";
import { levelWithheldReason, levelWithheldSince, type LevelWithheldReason } from "../dist/source-check.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.join(__dirname, "..");

const NAMES_A_WINNER = / has a more stable pricing history \((\d+) recorded changes? vs (\d+)\)\.$/;

function side(over: Partial<ComparisonSide> = {}): ComparisonSide {
  return {
    vendor: "Vendor A",
    recordedChanges: 0,
    rating: "stable",
    ratingWithheldBecause: null,
    unconfirmableSince: "",
    ...over,
  };
}

const offering = (vendor: string, tier: string): FreeTierSide => ({ vendor, free: { states: "offered", tier } });
const ended = (vendor: string): FreeTierSide => ({ vendor, free: { states: "ended" } });
const unconfirmed = (vendor: string, why: string): FreeTierSide => ({ vendor, free: { states: "unconfirmed", why } });
const runningOut = (vendor: string, tier: string, note: string): FreeTierSide => ({ vendor, free: { states: "time_limited", tier, note } });

const CREDIT = "a credit grant that runs out";
const TRIAL = "a trial that expires";

describe("comparison verdict — the free-tier claim carries its own reservation", () => {
  it("states both free tiers only when both sides are rated", () => {
    assert.strictEqual(
      freeTierVerdictSentence(offering("Neon", "Free"), offering("Supabase", "Free")),
      `Both Neon and Supabase offer free tiers. Neon provides "Free" while Supabase offers "Free".`,
    );
    assert.strictEqual(
      freeTierFaqAnswer(offering("Neon", "Free"), offering("Supabase", "Free")),
      `Both offer free tiers. Neon provides "Free" and Supabase offers "Free". Compare the specific limits above to determine which fits your usage.`,
    );
  });

  it("names the one rated side when the other has ended", () => {
    assert.strictEqual(
      freeTierVerdictSentence(offering("Neon", "Free"), ended("Hypertune")),
      `Neon offers a free tier ("Free") while Hypertune does not currently have a free tier.`,
    );
    assert.strictEqual(
      freeTierVerdictSentence(ended("Hypertune"), offering("Neon", "Free")),
      `Neon offers a free tier ("Free") while Hypertune does not currently have a free tier.`,
    );
    assert.strictEqual(
      freeTierVerdictSentence(ended("Hypertune"), ended("ETLR")),
      `Neither Hypertune nor ETLR currently offers a free tier.`,
    );
  });

  it("never says a side offers a free tier when the site publishes no verdict for it", () => {
    const why = "The page we cite for BrowserStack states no amount, tier or rate we can read.";
    const one = freeTierVerdictSentence(offering("Applitools Eyes", "Free"), unconfirmed("BrowserStack", why));
    assert.ok(!one.includes("BrowserStack offers a free tier"), one);
    assert.ok(one.includes("We are not publishing a free-tier verdict for BrowserStack."), one);
    assert.ok(one.endsWith(why), one);

    const both = freeTierVerdictSentence(
      unconfirmed("Claude Code", `Tier "Paid" is no free offer at all.`),
      unconfirmed("OpenAI Codex", `Tier "Freemium" is a paid product.`),
    );
    assert.ok(!both.includes("offers a free tier"), both);
    assert.strictEqual(
      both,
      `We are not publishing a free-tier verdict for either Claude Code or OpenAI Codex. Tier "Paid" is no free offer at all. Tier "Freemium" is a paid product.`,
    );
  });

  it("states a withheld reason once when the free-tier claim and the stability clause share it", () => {
    const why = "The page we cite for BrowserStack states no amount, tier or rate we can read.";
    const stableSide = side({ vendor: "Applitools Eyes", recordedChanges: 1, rating: "stable" });
    const withheldSide = side({
      vendor: "BrowserStack",
      recordedChanges: 0,
      rating: null,
      ratingWithheldBecause: "states_no_terms",
    });
    const text = comparisonVerdictText(
      ended("Applitools Eyes"),
      unconfirmed("BrowserStack", why),
      stableSide,
      withheldSide,
    );
    assert.strictEqual(text.split(why).length - 1, 1, text);
    assert.ok(text.endsWith("We are not comparing the two pricing histories."), text);
  });

  it("keeps the stability clause when nothing in the free-tier claim repeats it", () => {
    const a = side({ vendor: "Neon", recordedChanges: 1, rating: "stable" });
    const b = side({ vendor: "Supabase", recordedChanges: 2, rating: "caution" });
    assert.strictEqual(
      comparisonVerdictText(offering("Neon", "Free"), offering("Supabase", "Free"), a, b),
      `Both Neon and Supabase offer free tiers. Neon provides "Free" while Supabase offers "Free". ${stabilityVerdictClause(a, b)}`,
    );
  });
});

describe("comparison verdict — a side that only runs out has no ongoing free tier", () => {
  it("says so after the side that offers a free tier, whichever side it sits on", () => {
    const expected = `Google Compute Engine offers a free tier ("Always Free"). DigitalOcean has no ongoing free tier; what it offers is ${CREDIT} ("Credits").`;
    const credits = runningOut("DigitalOcean", "Credits", CREDIT);
    const free = offering("Google Compute Engine", "Always Free");
    assert.strictEqual(freeTierVerdictSentence(credits, free), expected);
    assert.strictEqual(freeTierVerdictSentence(free, credits), expected);
    assert.strictEqual(freeTierFaqAnswer(credits, free), expected);
  });

  it("says neither has one when both sides only run out, and what each offers", () => {
    const a = runningOut("Steel", "Free Credits", CREDIT);
    const b = runningOut("Cerebras", "Trial", TRIAL);
    const offers = `Steel offers ${CREDIT} ("Free Credits"); Cerebras offers ${TRIAL} ("Trial").`;
    assert.strictEqual(freeTierVerdictSentence(a, b), `Neither Steel nor Cerebras has an ongoing free tier. ${offers}`);
    assert.strictEqual(freeTierFaqAnswer(a, b), `Neither has an ongoing free tier. ${offers}`);
  });

  it("says neither has one beside a side that has ended, and what the other offers", () => {
    const credits = runningOut("DigitalOcean", "Credits", CREDIT);
    const offers = `What DigitalOcean offers is ${CREDIT} ("Credits").`;
    assert.strictEqual(
      freeTierVerdictSentence(credits, ended("Hypertune")),
      `Neither DigitalOcean nor Hypertune has an ongoing free tier. ${offers}`,
    );
    assert.strictEqual(
      freeTierVerdictSentence(ended("Hypertune"), credits),
      `Neither Hypertune nor DigitalOcean has an ongoing free tier. ${offers}`,
    );
    assert.strictEqual(freeTierFaqAnswer(credits, ended("Hypertune")), `Neither has an ongoing free tier. ${offers}`);
  });

  it("opens with the side that runs out, then withholds as before for a side with no verdict", () => {
    const why = "The page we cite for Puppeteer states no amount, tier or rate we can read.";
    const expected = `Steel has no ongoing free tier; what it offers is ${CREDIT} ("Free Credits"). We are not publishing a free-tier verdict for Puppeteer. ${why}`;
    const credits = runningOut("Steel", "Free Credits", CREDIT);
    assert.strictEqual(freeTierVerdictSentence(unconfirmed("Puppeteer", why), credits), expected);
    assert.strictEqual(freeTierFaqAnswer(unconfirmed("Puppeteer", why), credits), expected);
  });

  it("never says a side that only runs out offers a free tier, and adds no advice to compare limits", () => {
    const credits = runningOut("Steel", "Free Credits", CREDIT);
    const others = [
      offering("Browserbase", "Free"),
      runningOut("Cerebras", "Trial", TRIAL),
      ended("Hypertune"),
      unconfirmed("Puppeteer", "The page we cite for Puppeteer states no amount, tier or rate we can read."),
    ];
    for (const other of others) {
      for (const text of [
        freeTierVerdictSentence(credits, other),
        freeTierVerdictSentence(other, credits),
        freeTierFaqAnswer(credits, other),
        freeTierFaqAnswer(other, credits),
      ]) {
        assert.ok(!text.includes("Steel offers a free tier"), text);
        assert.ok(!text.includes("offer free tiers"), text);
        assert.ok(!text.includes("Compare the specific limits"), text);
      }
    }
  });
});

describe("comparison verdict — the stability clause is derived from the counts the page prints", () => {
  it("names no winner when both sides have the same recorded-change count", () => {
    const a = side({ vendor: "Alpha", recordedChanges: 0, rating: "stable" });
    const b = side({ vendor: "Beta", recordedChanges: 0, rating: "caution" });
    assert.strictEqual(stabilityVerdictClause(a, b), "");
    assert.strictEqual(moreStableSide(a, b), null);
  });

  it("names no winner when both sides have the same non-zero count", () => {
    const a = side({ vendor: "Alpha", recordedChanges: 3, rating: "stable" });
    const b = side({ vendor: "Beta", recordedChanges: 3, rating: "risky" });
    assert.strictEqual(stabilityVerdictClause(a, b), "");
  });

  it("names no winner when the better-rated side has more recorded changes", () => {
    const a = side({ vendor: "DigitalOcean", recordedChanges: 4, rating: "stable" });
    const b = side({ vendor: "Sentry", recordedChanges: 1, rating: "caution" });
    assert.strictEqual(stabilityVerdictClause(a, b), "");
    assert.strictEqual(stabilityVerdictClause(b, a), "");
  });

  it("names the better-rated side only when it also has fewer recorded changes, and states both counts", () => {
    const a = side({ vendor: "Cloudflare Pages", recordedChanges: 0, rating: "stable" });
    const b = side({ vendor: "Netlify", recordedChanges: 4, rating: "caution" });
    assert.strictEqual(
      stabilityVerdictClause(a, b),
      "Cloudflare Pages has a more stable pricing history (0 recorded changes vs 4).",
    );
    assert.strictEqual(stabilityVerdictClause(b, a), stabilityVerdictClause(a, b));
  });

  it("writes a single recorded change in the singular", () => {
    assert.strictEqual(recordedChangesPhrase(1), "1 recorded change");
    assert.strictEqual(recordedChangesPhrase(0), "0 recorded changes");
    assert.strictEqual(recordedChangesPhrase(4), "4 recorded changes");
    const clause = stabilityVerdictClause(
      side({ vendor: "Alpha", recordedChanges: 1, rating: "stable" }),
      side({ vendor: "Beta", recordedChanges: 5, rating: "risky" }),
    );
    assert.strictEqual(clause, "Alpha has a more stable pricing history (1 recorded change vs 5).");
  });

  it("names no winner between two sides carrying the same rating", () => {
    const a = side({ vendor: "Alpha", recordedChanges: 1, rating: "caution" });
    const b = side({ vendor: "Beta", recordedChanges: 4, rating: "caution" });
    assert.strictEqual(stabilityVerdictClause(a, b), "");
  });

  it("ranks neither of two sides we both rate stable", () => {
    const a = side({ vendor: "Alpha", recordedChanges: 0, rating: "stable" });
    const b = side({ vendor: "Beta", recordedChanges: 4, rating: "stable" });
    assert.strictEqual(stabilityVerdictClause(a, b), "");
    assert.strictEqual(moreStableSide(a, b), null);
  });
});

describe("comparison verdict — a withheld rating is stated, never resolved", () => {
  const withheld = (vendor: string, because: LevelWithheldReason, since = "", recordedChanges = 0) =>
    side({ vendor, recordedChanges, rating: null, ratingWithheldBecause: because, unconfirmableSince: since });

  it("treats a withheld rating as withheld, not as a rank", () => {
    assert.strictEqual(ratingIsWithheld(withheld("Duolingo", "unreadable")), true);
    assert.strictEqual(ratingIsWithheld(side({ rating: "risky" })), false);
  });

  it("names no winner when a side's rating is withheld, even where that side has fewer changes", () => {
    const evernote = withheld("Evernote", "link_unreachable", " since 2026-04-23");
    const notion = side({ vendor: "Notion", recordedChanges: 1, rating: "stable" });
    const clause = stabilityVerdictClause(evernote, notion);
    assert.match(clause, /^Evernote's pricing page has not resolved for us since 2026-04-23\./);
    assert.doesNotMatch(clause, NAMES_A_WINNER);
    assert.strictEqual(moreStableSide(evernote, notion), null);
  });

  it("names no winner when the side with the withheld rating carries the higher count", () => {
    const rated = side({ vendor: "Alpha", recordedChanges: 0, rating: "stable" });
    const unrated = withheld("Beta", "states_no_terms", "", 3);
    assert.strictEqual(moreStableSide(rated, unrated), null);
    assert.strictEqual(moreStableSide(unrated, rated), null);
    assert.doesNotMatch(stabilityVerdictClause(rated, unrated), NAMES_A_WINNER);
  });

  it("says which page it could not read and that it is not comparing", () => {
    const clause = stabilityVerdictClause(
      side({ vendor: "Cloudflare Workers", recordedChanges: 0, rating: "stable" }),
      withheld("Duolingo", "unreadable"),
    );
    assert.strictEqual(
      clause,
      "We could not read the page we cite for Duolingo. We are not comparing the two pricing histories.",
    );
  });

  it("states a reason for each side when both ratings are withheld", () => {
    const clause = stabilityVerdictClause(
      withheld("Cline", "states_no_terms"),
      withheld("Aider", "does_not_name_vendor"),
    );
    assert.match(clause, /The page we cite for Cline states no amount, tier or rate we can read\./);
    assert.match(clause, /The page we cite for Aider does not name it\./);
    assert.match(clause, /We are not comparing the two pricing histories\.$/);
  });

  it("still declines to compare when no reason for the withholding is available", () => {
    const clause = stabilityVerdictClause(
      side({ vendor: "Alpha", recordedChanges: 4, rating: "stable" }),
      side({ vendor: "Beta", recordedChanges: 0, rating: null, ratingWithheldBecause: null }),
    );
    assert.match(clause, /We are not publishing a stability rating for Beta\./);
    assert.doesNotMatch(clause, NAMES_A_WINNER);
  });
});

describe("comparison verdict — the prose and the structured data carry the same claim", () => {
  it("ends the structured answer with the clause the prose prints", () => {
    const a = side({ vendor: "Bugsnag", recordedChanges: 0, rating: "stable" });
    const b = side({ vendor: "Sentry", recordedChanges: 1, rating: "caution" });
    const clause = stabilityVerdictClause(a, b);
    assert.ok(clause.length > 0);
    assert.ok(stabilityFaqAnswer(a, b).endsWith(clause));
  });

  it("carries no claim in the structured answer when the prose drops the clause", () => {
    const a = side({ vendor: "DigitalOcean", recordedChanges: 4, rating: "stable" });
    const b = side({ vendor: "Sentry", recordedChanges: 1, rating: "caution" });
    assert.strictEqual(stabilityVerdictClause(a, b), "");
    const answer = stabilityFaqAnswer(a, b);
    assert.doesNotMatch(answer, NAMES_A_WINNER);
    assert.strictEqual(
      answer,
      "DigitalOcean has 4 recorded changes and is rated stable. Sentry has 1 recorded change and is rated caution.",
    );
  });

  it("publishes no rating for a side whose rating is withheld", () => {
    const answer = stabilityFaqAnswer(
      side({ vendor: "Cloudflare Workers", recordedChanges: 0, rating: "stable" }),
      side({ vendor: "Duolingo", recordedChanges: 0, rating: null, ratingWithheldBecause: "unreadable" }),
    );
    assert.match(answer, /Duolingo has 0 recorded changes\./);
    assert.doesNotMatch(answer, /Duolingo[^.]*is rated/);
  });
});

const offers = loadOffers();
const changesTheVendorsMade = changesTheVendorMade(loadDealChanges());
const enriched = new Map<string, ReturnType<typeof enrichOffers>[number]>();
for (const e of enrichOffers(offers)) if (!enriched.has(e.vendor)) enriched.set(e.vendor, e);

function countFor(vendor: string): number {
  return changesTheVendorsMade.filter(c => c.vendor.toLowerCase() === vendor.toLowerCase()).length;
}

function sideFor(vendor: string): ComparisonSide | null {
  const e = enriched.get(vendor);
  if (!e) return null;
  return {
    vendor,
    recordedChanges: countFor(vendor),
    rating: (e.risk_cause || e.risk_level === "stable" ? e.risk_level : null) as ComparisonSide["rating"],
    ratingWithheldBecause: levelWithheldReason(e, e.link_unreachable),
    refusedRead: e.refused_read,
    unconfirmableSince: levelWithheldSince(e, e.link_unreachable),
  };
}

function sidesFor(pair: [string, string]): [ComparisonSide, ComparisonSide] | null {
  const a = sideFor(pair[0]);
  const b = sideFor(pair[1]);
  return a && b ? [a, b] : null;
}

describe("comparison verdict — census over every linked comparison", () => {
  it("asserts no stability winner that the recorded-change counts do not support", () => {
    const unsupported: string[] = [];
    let named = 0;
    for (const [slug, [va, vb]] of buildComparisonMap()) {
      const a = sideFor(va);
      const b = sideFor(vb);
      assert.ok(a && b, `${slug}: both vendors resolve to an offer`);
      const clause = stabilityVerdictClause(a, b);
      const match = clause.match(NAMES_A_WINNER);
      if (!match) continue;
      named++;
      const claim = (s: ComparisonSide) => `${s.vendor} has a more stable pricing history (`;
      const winner = clause.startsWith(claim(a)) ? a : clause.startsWith(claim(b)) ? b : null;
      if (!winner) {
        unsupported.push(`${slug}: winner is not one of the two vendors — ${clause}`);
        continue;
      }
      const loser = winner === a ? b : a;
      if (winner.recordedChanges >= loser.recordedChanges) {
        unsupported.push(`${slug}: ${winner.vendor} has ${winner.recordedChanges} recorded, ${loser.vendor} has ${loser.recordedChanges}`);
      }
      if (Number(match[1]) !== winner.recordedChanges || Number(match[2]) !== loser.recordedChanges) {
        unsupported.push(`${slug}: clause states ${match[1]} vs ${match[2]}, records hold ${winner.recordedChanges} vs ${loser.recordedChanges}`);
      }
      if (ratingIsWithheld(winner) || ratingIsWithheld(loser)) {
        unsupported.push(`${slug}: named a winner while a rating is withheld`);
      }
    }
    assert.deepStrictEqual(unsupported, []);
    assert.ok(named > 0, "at least one comparison still names a supported winner");
  });

  it("declines to compare on every pair with a withheld rating", () => {
    const resolved: string[] = [];
    for (const [slug, [va, vb]] of buildComparisonMap()) {
      const a = sideFor(va);
      const b = sideFor(vb);
      if (!a || !b) continue;
      if (!ratingIsWithheld(a) && !ratingIsWithheld(b)) continue;
      const clause = stabilityVerdictClause(a, b);
      if (!/We are not comparing the two pricing histories\.$/.test(clause)) resolved.push(`${slug}: ${clause}`);
    }
    assert.deepStrictEqual(resolved, []);
  });
});

describe("comparison verdict — as rendered", () => {
  let proc: ChildProcess | null = null;
  let port = 0;

  before(async () => {
    const started = await new Promise<{ child: ChildProcess; port: number }>((resolve, reject) => {
      const child = spawn("node", [path.join(REPO, "dist", "serve.js")], {
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, PORT: "0", BASE_URL: "http://localhost" },
      });
      const timeout = setTimeout(() => { child.kill(); reject(new Error("Server startup timeout")); }, 30000);
      child.stderr!.on("data", (data: Buffer) => {
        const m = data.toString().match(/running on http:\/\/localhost:(\d+)/);
        if (m) { clearTimeout(timeout); resolve({ child, port: parseInt(m[1], 10) }); }
      });
      child.on("error", (err) => { clearTimeout(timeout); reject(err); });
    });
    proc = started.child;
    port = started.port;
  });

  after(() => { proc?.kill(); });

  const get = async (route: string) => {
    const res = await fetch(`http://localhost:${port}${route}`, {
      headers: { "user-agent": "agentdeals-internal/1.0 (comparison-verdict-test)" },
    });
    assert.strictEqual(res.status, 200, `${route} responded ${res.status}`);
    return res.text();
  };

  const escaped = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  const firstSlugWhere = (predicate: (sides: [ComparisonSide, ComparisonSide]) => boolean) => {
    for (const [slug, pair] of buildComparisonMap()) {
      const sides = sidesFor(pair);
      if (sides && predicate(sides)) return { slug, sides };
    }
    return null;
  };

  const renderedVerdict = (html: string) => {
    const m = html.match(/<div class="verdict-section">\s*<h2>Verdict<\/h2>\s*<p>([\s\S]*?)<\/p>/);
    assert.ok(m, "the page renders a verdict paragraph");
    return m[1];
  };

  const renderedStabilityAnswer = (html: string, sides: [ComparisonSide, ComparisonSide]) => {
    const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
      .map(m => JSON.parse(m[1]) as Record<string, unknown>);
    const faq = blocks.find(b => b["@type"] === "FAQPage") as
      { mainEntity: Array<{ name: string; acceptedAnswer: { text: string } }> } | undefined;
    assert.ok(faq, "the page emits FAQ structured data");
    const question = faq.mainEntity.find(q => q.name === `Is ${sides[0].vendor} or ${sides[1].vendor} more stable?`);
    assert.ok(question, "the structured data answers which of the two is more stable");
    return question.acceptedAnswer.text;
  };

  const assertRendersItsClause = async (slug: string, sides: [ComparisonSide, ComparisonSide]) => {
    const html = await get(`/compare/${slug}`);
    const clause = stabilityVerdictClause(sides[0], sides[1]);
    const verdict = renderedVerdict(html);
    const answer = renderedStabilityAnswer(html, sides);
    if (clause) {
      for (const sentence of stabilitySentences(sides[0], sides[1])) {
        assert.ok(verdict.includes(escaped(sentence)), `${slug} verdict does not render "${sentence}"`);
      }
      assert.ok(answer.includes(clause), `${slug} structured data does not carry "${clause}"`);
    } else {
      assert.doesNotMatch(verdict, /has a more stable pricing history/, `${slug} verdict names a winner the rule does not`);
      assert.doesNotMatch(answer, /has a more stable pricing history/, `${slug} structured data names a winner the rule does not`);
    }
    return html;
  };

  it("renders on every linked comparison exactly the clause its own counts support", async () => {
    const wrong: string[] = [];
    for (const [slug, pair] of buildComparisonMap()) {
      const sides = sidesFor(pair);
      if (!sides) continue;
      const html = await get(`/compare/${slug}`);
      const clause = stabilityVerdictClause(sides[0], sides[1]);
      const verdict = renderedVerdict(html);
      const answer = renderedStabilityAnswer(html, sides);
      for (const sentence of stabilitySentences(sides[0], sides[1])) {
        if (!verdict.includes(escaped(sentence))) wrong.push(`${slug}: the verdict does not render "${sentence}"`);
      }
      if (clause && !answer.includes(clause)) wrong.push(`${slug}: the structured data does not carry "${clause}"`);
      if (!clause && /has a more stable pricing history/.test(verdict)) wrong.push(`${slug}: the verdict names a winner the counts do not support`);
      if (!clause && /has a more stable pricing history/.test(answer)) wrong.push(`${slug}: the structured data names a winner the counts do not support`);
      for (const s of sides) {
        if (s.recordedChanges > 5 && !html.includes(`Showing the 5 most recent of ${s.recordedChanges} recorded changes for ${escaped(s.vendor)}.`)) {
          wrong.push(`${slug}: lists 5 of ${s.recordedChanges} for ${s.vendor} without saying so`);
        }
      }
    }
    assert.deepStrictEqual(wrong, []);
  });

  it("no longer calls the vendor with more recorded changes the more stable of the two", async () => {
    const found = firstSlugWhere(([a, b]) => a.recordedChanges !== b.recordedChanges && !NAMES_A_WINNER.test(stabilityVerdictClause(a, b)));
    assert.ok(found, "at least one linked comparison holds a change-count difference it refuses to call a winner");
    const sides = found.sides;
    const html = await assertRendersItsClause(found.slug, sides);
    const worse = sides[0].recordedChanges > sides[1].recordedChanges ? sides[0] : sides[1];
    assert.ok(!html.includes(`${worse.vendor} has a more stable pricing history`), `${worse.vendor} has the higher count`);
  });

  it("says why it is not comparing when a rating is withheld", async () => {
    const found = firstSlugWhere(([a, b]) => ratingIsWithheld(a) || ratingIsWithheld(b));
    assert.ok(found, "at least one linked comparison has a withheld rating");
    const html = await assertRendersItsClause(found.slug, found.sides);
    assert.match(html, /We are not comparing the two pricing histories/);
    assert.doesNotMatch(html, /We are not publishing a stability rating for/);
  });

  it("keeps a supported claim and prints the counts behind it", async () => {
    const found = firstSlugWhere(sides => NAMES_A_WINNER.test(stabilityVerdictClause(sides[0], sides[1])));
    assert.ok(found, "at least one linked comparison still names a supported winner");
    const html = await assertRendersItsClause(found.slug, found.sides);
    assert.match(html, /has a more stable pricing history \(\d+ recorded changes? vs \d+\)/);
  });

  it("states how many recorded changes a truncated list is drawn from", async () => {
    const found = firstSlugWhere(([a, b]) => a.recordedChanges > 5 || b.recordedChanges > 5);
    assert.ok(found, "at least one linked comparison lists more changes than it can show");
    const html = await get(`/compare/${found.slug}`);
    for (const s of found.sides) {
      if (s.recordedChanges > 5) {
        assert.ok(
          html.includes(`Showing the 5 most recent of ${s.recordedChanges} recorded changes for ${escaped(s.vendor)}.`),
          `${found.slug} does not say how many changes ${s.vendor} has`,
        );
      }
    }
  });
});


it("uses a stated window in the stability FAQ", () => {
  const a = side({ vendor: "Example", recordedChanges: 1, rating: "caution", ratedOnClause: "effective early 2027 (no day is given)" });
  const b = side({ vendor: "Other", recordedChanges: 1, rating: "stable", ratedOn: "2026-11-01" });
  const answer = stabilityFaqAnswer(a, b);
  assert.match(answer, /on a record effective early 2027 \(no day is given\)/);
  assert.match(answer, /on a record dated 2026-11-01/);
});
