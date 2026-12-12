import { createHash } from "node:crypto";
import { changeSummaryText } from "./change-citation.js";
import { recordsStillInForce } from "./change-resolution.js";
import { gateCensusSentence, VERIFICATION_LAPSED_DAYS } from "./gate-disclosure.js";
import { LINK_GRACE_DAYS, unreachableNoticeForUrl } from "./link-health.js";
import { discontinuedClause, discontinuedOnOrBefore, endsAFreeTier } from "./product-deprecation.js";
import { lastReadingWeHoldFor, type LastReading, type ReadingLookup } from "./read-date.js";
import { listEndedTiers, offerEnded, recordedTierSentence, THE_PAGE_STAYS_UP_UNRANKED } from "./retirement.js";
import { LAST_RESOLVED, withheldLevelSentence } from "./source-check.js";
import { statedShutdownWindowOf } from "./shutdown-date.js";
import type { ChangeDateSource, DealChange, LinkUnreachable, Offer } from "./types.js";

export const CRITERIA_PATH = "/criteria";

export const DEMOTE_ONLY_POLICY =
  "Rankings start every offer at zero and can only demote. There is no signal a vendor can acquire, lobby for, or buy — there is nothing to add.";

export const NOT_MODELLED_NOTICE =
  "We rank on offer terms, verification recency and recorded adverse changes. We do NOT model technical fit between a product and a role — the caller must apply that.";

export const NAMED_SUBSET_RULE =
  "A surface with room for every member of a tied set may rotate their order. A surface with room for only some of them names none of them, because which ones it named would be the claim, and a claim seeded on the date is not the one we serve tomorrow.";

export const NAMED_SUBSET_FIELD_RULE =
  "No field picks a few members out of a tied set, because being tied is the absence of one. verifiedDate is the nearest candidate, and every date we hold is like it — the day we last confirmed a record's terms, or the day we last read its page — so each of them records what our own re-read queue has done rather than anything about the vendor, and ordering a list by one publishes that queue as though it were a recommendation. It would also still move — that queue confirms about a hundred records a day, so the three names would be different ones next week for a reason no reader of the claim can see. A record's name, slug, id and position in our file are inputs the tie-break promises never to use, and we hold no date for when we first indexed one.";

const DAY_MS = 24 * 60 * 60 * 1000;
const STALE_VERIFICATION_DAYS = 90;
const EXPIRING_SOON_DAYS = 90;
const ADVERSE_CHANGE_WINDOW_DAYS = 365;

export type TierClass = "free" | "time_limited" | "not_free" | "retired";

export const RETIRED_TIER_NOTE = "an offer the vendor has ended";

export const NOT_FREE_TIER_RULES: { pattern: RegExp; note: string }[] = [
  { pattern: /^paid$/i, note: "no free offer at all" },
  { pattern: /^freemium$/i, note: "a paid product with a trial-shaped entry point, not a stated free tier" },
  { pattern: /^pay[-\s]?as[-\s]?you[-\s]?go$/i, note: "usage-billed from the first request" },
  { pattern: /^pay[-\s]?per[-\s]?use\b/i, note: "usage-billed from the first request" },
  { pattern: /^legacy free$/i, note: "a free tier closed to new accounts" },
  { pattern: /^conditional$/i, note: "an offer whose availability is not stated in terms we can check" },
  { pattern: /^exempt\s*\/\s*paid$/i, note: "free only by case-by-case exemption" },
  { pattern: /^startup discount$/i, note: "a discount on a paid plan for qualifying startups, not a free tier" },
];

export type TimeLimitedKind = "credit" | "trial" | "scholarship" | "preview";

export interface TimeLimitedTierRule {
  kind: TimeLimitedKind;
  pattern: RegExp;
  note: string;
  badgeLabel: string;
}

export const TIME_LIMITED_TIER_RULES: TimeLimitedTierRule[] = [
  { kind: "credit", pattern: /credit/i, note: "a credit grant that runs out", badgeLabel: "credits only" },
  { kind: "trial", pattern: /\btrial\b/i, note: "a trial that expires", badgeLabel: "trial only" },
  { kind: "scholarship", pattern: /scholarship/i, note: "a scholarship award, not an ongoing tier", badgeLabel: "award only" },
  { kind: "preview", pattern: /\bbeta\b|preview|sandbox/i, note: "a beta/preview/sandbox allowance that may end without notice", badgeLabel: "preview only" },
];

export function timeLimitedTierRule(tier: string): TimeLimitedTierRule | null {
  if (offerEnded({ tier })) return null;
  return TIME_LIMITED_TIER_RULES.find(rule => rule.pattern.test(tier)) ?? null;
}

export const NO_FREE_TIER_IN_DESCRIPTION = /no free tier/i;

export function descriptionDeniesFreeTier(description: string | undefined): boolean {
  return description !== undefined && NO_FREE_TIER_IN_DESCRIPTION.test(description);
}

export function classifyTier(tier: string): { class: TierClass; note: string } {
  if (offerEnded({ tier })) return { class: "retired", note: RETIRED_TIER_NOTE };
  const timeLimited = timeLimitedTierRule(tier);
  if (timeLimited) return { class: "time_limited", note: timeLimited.note };
  for (const rule of NOT_FREE_TIER_RULES) {
    if (rule.pattern.test(tier)) return { class: "not_free", note: rule.note };
  }
  return { class: "free", note: "an ongoing free tier" };
}

export type GateCode =
  | "eligibility_restricted"
  | "not_a_free_offer"
  | "offer_expired"
  | "offer_retired"
  | "product_discontinued"
  | "verification_lapsed";

export const GATES_LEAVING_NO_FREE_TIER: readonly GateCode[] = ["not_a_free_offer", "offer_expired", "product_discontinued"];

export const GATES_LEAVING_NOTHING_TO_RUN_IN_PRODUCTION: readonly GateCode[] = [...GATES_LEAVING_NO_FREE_TIER, "offer_retired"];

export type VendorChangeLookup = (vendor: string) => readonly DealChange[];

export interface Gate {
  code: GateCode;
  reason: string;
}

export interface GateTableRow {
  code: GateCode;
  rule: string;
  census?: (offers: Offer[], date: string, changesFor: VendorChangeLookup) => string;
}

export const GATE_TABLE: GateTableRow[] = [
  {
    code: "eligibility_restricted",
    rule:
      "The offer is not generally available — it requires accelerator, student, open-source, startup or similar qualification. Such offers appear on the category page, not on a ranked recommendation surface.",
  },
  {
    code: "not_a_free_offer",
    rule:
      "The stated tier is not a free offer (see the tier classification below).",
  },
  {
    code: "offer_expired",
    rule: "The offer's own stated expiry date has already passed.",
  },
  {
    code: "offer_retired",
    rule:
      `The tier we hold records the offer as ended: ${listEndedTiers()}. ${THE_PAGE_STAYS_UP_UNRANKED}`,
  },
  {
    code: "product_discontinued",
    rule:
      `A deprecation we have recorded against this vendor names the day the product we list stops, and that day has passed. ${THE_PAGE_STAYS_UP_UNRANKED}`,
  },
  {
    code: "verification_lapsed",
    rule:
      `We have not been able to confirm the offer for more than ${VERIFICATION_LAPSED_DAYS} days. This is a floor, not a filter.`,
    census: (offers, date, changesFor) =>
      gateCensusSentence("verification_lapsed", offers.map(offer => gateFor(offer, date, changesFor(offer.vendor))), date),
  },
];

export function gateTableRowText(
  row: GateTableRow,
  offers: Offer[],
  date: string,
  changesFor: VendorChangeLookup,
): string {
  return row.census ? `${row.rule} ${row.census(offers, date, changesFor)}` : row.rule;
}

export function demeritTableRowText(
  row: DemeritTableRow,
  offers: Offer[],
  date: string,
  ledger?: VerificationLedger,
  lastReading?: ReadingLookup,
): string {
  return row.census ? `${row.trigger} ${row.census(offers, date, ledger, lastReading)}` : row.trigger;
}

export type DemeritCode =
  | "free_tier_withdrawn"
  | "link_gone"
  | "link_unreachable"
  | "time_limited_offer"
  | "stale_verification"
  | "expiring_soon";

export interface Demerit {
  code: DemeritCode;
  points: number;
  reason: string;
  date?: string;
  about_us?: boolean;
}

export type DemeritCensus = (
  offers: Offer[],
  date: string,
  ledger?: VerificationLedger,
  lastReading?: ReadingLookup,
) => string;

export interface DemeritTableRow {
  code: DemeritCode;
  points: number;
  trigger: string;
  census?: DemeritCensus;
}

export const DEMERIT_TABLE: DemeritTableRow[] = [
  {
    code: "free_tier_withdrawn",
    points: 3,
    trigger:
      `A removal, licence change, or deprecation that ends the listed product, still in force, within the last ${ADVERSE_CHANGE_WINDOW_DAYS} days.`,
  },
  {
    code: "link_gone",
    points: 3,
    trigger:
      "The vendor's own server answers 410 for the pricing page we cite, stating the page is permanently gone. Recorded on the first such check, with no grace period.",
  },
  {
    code: "time_limited_offer",
    points: 2,
    trigger:
      "The stated tier is a credit grant, trial, scholarship, beta, preview or sandbox allowance — the free part runs out.",
  },
  {
    code: "link_unreachable",
    points: 2,
    trigger:
      `The pricing page we cite did not resolve on our check — a 404 answered by a full request, or a hostname with no address — and has still not resolved ${LINK_GRACE_DAYS} days after the last date it was reachable. Being refused (403, 429, 5xx, timeout) is evidence about our checker and never produces this.`,
  },
  {
    code: "stale_verification",
    points: 1,
    trigger:
      `Our most recent reading of the vendor's own pricing page did not confirm the offer, or there has been no reading of it for more than ${STALE_VERIFICATION_DAYS} days. This measures our confidence, not the vendor.`,
    census: (offers, date, ledger, lastReading) =>
      staleVerificationCensusSentence(
        offers.map(offer => verificationDoubt(offer, date, ledger, (lastReading ?? lastReadingWeHoldFor)(offer))),
        date,
      ),
  },
  {
    code: "expiring_soon",
    points: 1,
    trigger: `The offer's own stated expiry date falls within ${EXPIRING_SOON_DAYS} days.`,
  },
];

const WITHDRAWAL_CHANGE_TYPES: Partial<Record<DealChange["change_type"], string>> = {
  free_tier_removed: "free tier removal",
  open_source_killed: "open-source licence change",
  product_deprecated: "product deprecation",
};

export type DisclosureCode = "limits_reduced" | "pricing_restructured" | "restriction";

export interface Disclosure {
  code: DisclosureCode;
  vendor: string;
  date: string;
  date_source?: ChangeDateSource;
  recorded_date?: string;
  shutdown_window?: DealChange["shutdown_window"];
  summary: string;
  source_url: string | null;
}

const DISCLOSURE_CHANGE_TYPES = new Set<string>([
  "limits_reduced",
  "pricing_restructured",
  "restriction",
]);

export const DISCLOSURE_RATIONALE =
  "A recorded limit reduction, pricing restructure or new restriction is shown on every surface where the offer appears, with its date and summary — but it does not move rank. We have change records for only 16% of vendors, and disproportionately for well-known ones, so ranking on them would demote the vendors we happen to watch most closely.";

export interface VerificationFailure {
  vendor: string;
  url: string;
  consecutive_failures: number;
  last_success: string | null;
  last_attempt: string;
  last_error: string;
}

export type VerificationLedger = Map<string, VerificationFailure>;

export interface RankedEntry<T> {
  offer: T;
  demerits: Demerit[];
  demerit_total: number;
  disclosures: Disclosure[];
}

export interface ExcludedEntry<T> {
  offer: T;
  gate: Gate;
}

export interface TieBreak {
  date: string;
  query_key: string;
  seed: string;
  tie_count: number;
  ranked_total: number;
  algorithm: string;
}

export interface RankingResult<T> {
  ranked: RankedEntry<T>[];
  qualified: RankedEntry<T>[];
  demoted: RankedEntry<T>[];
  excluded: ExcludedEntry<T>[];
  tie_break: TieBreak;
  criteria_path: string;
}

export const TIE_BREAK_ALGORITHM =
  "seed = sha256(utc_date + '|' + query_key + '|p' + demerit_total); order = Fisher-Yates over the tied set driven by mulberry32(first 4 bytes of seed). No vendor name, slug, id, index or offer field is an input.";

export function wholeRankedOrderClause(total: number): string {
  return `every one of the ${total} entries in that order, not a prefix of it`;
}

export function wholeRankedOrderList(total: number): string {
  return `This list is ${wholeRankedOrderClause(total)}. Tied entries are ordered by a seed published at ${CRITERIA_PATH}, so the order rotates daily and the membership does not.`;
}

export function tieBreakSeed(date: string, queryKey: string, band: number): string {
  return createHash("sha256").update(`${date}|${queryKey}|p${band}`).digest("hex");
}

function mulberry32(a: number): () => number {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seededShuffle<T>(items: T[], seedHex: string): T[] {
  const out = items.slice();
  const rng = mulberry32(parseInt(seedHex.slice(0, 8), 16) >>> 0);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

export function utcDate(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export type LinkHealthLookup = (url: string, nowMs?: number) => LinkUnreachable | null;

export interface RankOptions {
  queryKey: string;
  changes: DealChange[];
  date?: string;
  verificationLedger?: VerificationLedger;
  linkHealth?: LinkHealthLookup;
  lastReading?: ReadingLookup;
}

function daysBetween(fromIso: string, toIso: string): number {
  const from = Date.parse(fromIso);
  const to = Date.parse(toIso);
  if (Number.isNaN(from) || Number.isNaN(to)) return 0;
  return Math.floor((to - from) / DAY_MS);
}

function shiftDays(dateIso: string, days: number): string {
  return new Date(Date.parse(dateIso) + days * DAY_MS).toISOString().slice(0, 10);
}

export function eligibilityGateFor(offer: Pick<Offer, "eligibility">): Gate | null {
  if (!offer.eligibility) return null;
  const program = offer.eligibility.program ? ` (${offer.eligibility.program})` : "";
  return {
    code: "eligibility_restricted",
    reason: `Restricted to ${offer.eligibility.type}${program} applicants — not generally available.`,
  };
}

export function retiredGateFor(offer: Pick<Offer, "tier" | "vendor">): Gate | null {
  if (!offerEnded(offer)) return null;
  return {
    code: "offer_retired",
    reason: recordedTierSentence(offer.vendor, offer.tier),
  };
}

export function notAFreeOfferGateFor(offer: Pick<Offer, "tier">): Gate | null {
  const tierClass = classifyTier(offer.tier);
  if (tierClass.class !== "not_free") return null;
  return {
    code: "not_a_free_offer",
    reason: `Tier "${offer.tier}" is ${tierClass.note}.`,
  };
}

export function discontinuedGateFor(
  offer: Pick<Offer, "vendor">,
  vendorChanges: readonly DealChange[],
  date: string,
): Gate | null {
  const discontinuedOn = discontinuedOnOrBefore(vendorChanges, date);
  if (!discontinuedOn) return null;
  return {
    code: "product_discontinued",
    reason: `${discontinuedClause(offer.vendor, discontinuedOn)}.`,
  };
}

export function gateFor(offer: Offer, date: string, vendorChanges: readonly DealChange[]): Gate | null {
  const retired = retiredGateFor(offer);
  if (retired) return retired;
  const discontinued = discontinuedGateFor(offer, vendorChanges, date);
  if (discontinued) return discontinued;
  const restricted = eligibilityGateFor(offer);
  if (restricted) return restricted;
  const notAFreeOffer = notAFreeOfferGateFor(offer);
  if (notAFreeOffer) return notAFreeOffer;
  if (offer.expires_date && offer.expires_date < date) {
    return { code: "offer_expired", reason: `Offer expired on ${offer.expires_date}.` };
  }
  if (offer.verifiedDate && daysBetween(offer.verifiedDate, date) > VERIFICATION_LAPSED_DAYS) {
    return {
      code: "verification_lapsed",
      reason: `We have not been able to confirm this offer since ${offer.verifiedDate} — more than ${VERIFICATION_LAPSED_DAYS} days.`,
    };
  }
  return null;
}

const OUR_CONFIDENCE_NOT_THE_VENDOR = "This is our confidence in the record, not a change by the vendor.";

export interface AttemptsThatFailed {
  consecutive_failures: number;
  last_attempt: string;
  last_error: string;
  last_success: string | null;
}

function attemptsOf(reading: LastReading): AttemptsThatFailed | null {
  if (reading.consecutive_failures < 1) return null;
  return {
    consecutive_failures: reading.consecutive_failures,
    last_attempt: reading.date,
    last_error: reading.last_error ?? "no reason recorded",
    last_success: reading.last_success,
  };
}

function attemptsOfLedgerEntry(failure: VerificationFailure | undefined): AttemptsThatFailed | null {
  if (!failure || failure.consecutive_failures < 1) return null;
  return {
    consecutive_failures: failure.consecutive_failures,
    last_attempt: failure.last_attempt,
    last_error: failure.last_error,
    last_success: failure.last_success,
  };
}

function attemptsThatFailedDemerit(attempts: AttemptsThatFailed): Demerit {
  const counted = attempts.consecutive_failures === 1 ? "attempt has" : "attempts have";
  const since = attempts.last_success
    ? `last confirmed ${attempts.last_success}`
    : "never confirmed since it was indexed";
  return {
    code: "stale_verification",
    points: 1,
    about_us: true,
    date: attempts.last_attempt,
    reason:
      `We cannot confirm this offer: ${attempts.consecutive_failures} consecutive re-check ${counted} failed ` +
      `(most recently ${attempts.last_attempt} — ${attempts.last_error}), ${since}. ` +
      `This is our inability to verify, not a change by the vendor.`,
  };
}

export const A_READING_THAT_DID_NOT_CONFIRM = "did not confirm the terms we hold";

function whatTheReadingFoundDemerit(reading: LastReading): Demerit {
  return {
    code: "stale_verification",
    points: 1,
    about_us: true,
    date: reading.date,
    reason:
      `Our last read of the vendor's pricing page, on ${reading.date}, ${reading.found ?? A_READING_THAT_DID_NOT_CONFIRM}. ` +
      OUR_CONFIDENCE_NOT_THE_VENDOR,
  };
}

function noReadingSinceDemerit(verifiedDate: string, age: number): Demerit {
  return {
    code: "stale_verification",
    points: 1,
    about_us: true,
    date: verifiedDate,
    reason:
      `We have not confirmed this offer against the vendor's pricing page since ${verifiedDate} (${age} days). ` +
      OUR_CONFIDENCE_NOT_THE_VENDOR,
  };
}

export function insideTheStalenessWindow(day: string | null | undefined, date: string): boolean {
  if (!day) return false;
  const age = daysBetween(day, date);
  return age >= 0 && age <= STALE_VERIFICATION_DAYS;
}

export function readingInsideTheStalenessWindow(
  reading: LastReading | null,
  date: string,
): LastReading | null {
  return reading && insideTheStalenessWindow(reading.date, date) ? reading : null;
}

export type VerificationDoubt =
  | { basis: "could_not_read"; attempts: AttemptsThatFailed }
  | { basis: "could_not_confirm"; reading: LastReading }
  | { basis: "unsettled"; reading: LastReading }
  | { basis: "no_reading"; verifiedDate: string; age: number };

export function verificationDoubt(
  offer: Pick<Offer, "vendor" | "url" | "verifiedDate">,
  date: string,
  ledger: VerificationLedger | undefined,
  lastReading: LastReading | null,
): VerificationDoubt | null {
  const reading = readingInsideTheStalenessWindow(lastReading, date);

  if (reading?.confirmed) return null;
  if (reading && !reading.read_the_page && insideTheStalenessWindow(reading.last_success, date)) return null;
  if (reading && !reading.settles) {
    const attempts = attemptsOf(reading);
    if (attempts) return { basis: "could_not_read", attempts };
    return { basis: "could_not_confirm", reading };
  }

  if (!offer.verifiedDate) return null;
  const age = daysBetween(offer.verifiedDate, date);
  if (age <= STALE_VERIFICATION_DAYS) return null;

  const fromTheLedger = attemptsOfLedgerEntry(ledger?.get(`${offer.vendor}|${offer.url}`));
  if (fromTheLedger) return { basis: "could_not_read", attempts: fromTheLedger };
  if (reading) return { basis: "unsettled", reading };
  return { basis: "no_reading", verifiedDate: offer.verifiedDate, age };
}

const DOUBT_CLAUSES: { basis: VerificationDoubt["basis"]; clause: (n: string) => string }[] = [
  {
    basis: "could_not_confirm",
    clause: (n) => `${n} where the page we read states nothing that could confirm the record`,
  },
  {
    basis: "could_not_read",
    clause: (n) => `${n} where our re-checks have not been able to read the page at all`,
  },
  {
    basis: "unsettled",
    clause: (n) => `${n} where a reading did not settle the record and the catalogue date has passed the window`,
  },
  {
    basis: "no_reading",
    clause: (n) => `${n} where we have read nothing inside that window`,
  },
];

export const WHAT_MOVES_STALE_VERIFICATION =
  `A reading that confirms the record clears it. Where the page we read could not confirm it, and where our re-checks could not read the page at all, the demerit is dated to that reading and does not grow with the calendar — only a later reading moves those counts. The other two still start at the ${STALE_VERIFICATION_DAYS}-day mark, so the clock alone can move them.`;

export function staleVerificationCensusSentence(
  doubts: (VerificationDoubt | null)[],
  date: string,
): string {
  const scope = `On ${date}, of the ${doubts.length.toLocaleString("en-US")} records we hold`;
  const held = doubts.filter((d): d is VerificationDoubt => d !== null);
  if (held.length === 0) return `${scope}, none meets it.`;
  const clauses = DOUBT_CLAUSES.map(({ basis, clause }) =>
    clause(held.filter((d) => d.basis === basis).length.toLocaleString("en-US")),
  );
  return `${scope}, ${held.length.toLocaleString("en-US")} meet it — ${clauses.join(", ")}. ${WHAT_MOVES_STALE_VERIFICATION}`;
}

function staleVerificationDemerit(
  offer: Offer,
  date: string,
  ledger: VerificationLedger | undefined,
  lastReading: LastReading | null,
): Demerit | null {
  const doubt = verificationDoubt(offer, date, ledger, lastReading);
  if (!doubt) return null;
  if (doubt.basis === "could_not_read") return attemptsThatFailedDemerit(doubt.attempts);
  if (doubt.basis === "no_reading") return noReadingSinceDemerit(doubt.verifiedDate, doubt.age);
  return whatTheReadingFoundDemerit(doubt.reading);
}

export function unreachableLinkDemerit(
  offer: Offer,
  unreachable: LinkUnreachable | null,
): Demerit | null {
  if (!unreachable) return null;
  const since = unreachable.last_reachable ? LAST_RESOLVED(unreachable.last_reachable) : "";
  return {
    code: unreachable.terminal ? "link_gone" : "link_unreachable",
    points: unreachable.terminal ? 3 : 2,
    date: unreachable.checked,
    reason: withheldLevelSentence("link_unreachable", offer.vendor, since),
  };
}

export function evaluate<T extends Offer>(
  offer: T,
  opts: {
    date: string;
    changesForVendor: DealChange[];
    verificationLedger?: VerificationLedger;
    linkHealth?: LinkHealthLookup;
    lastReading?: ReadingLookup;
  },
): RankedEntry<T> {
  const { date, changesForVendor, verificationLedger } = opts;
  const lookUpLink = opts.linkHealth ?? unreachableNoticeForUrl;
  const lookUpReading = opts.lastReading ?? lastReadingWeHoldFor;
  const demerits: Demerit[] = [];
  const disclosures: Disclosure[] = [];

  const adverseCutoff = shiftDays(date, -ADVERSE_CHANGE_WINDOW_DAYS);

  let withdrawal: { change: DealChange; label: string } | null = null;
  for (const change of recordsStillInForce(changesForVendor)) {
    const window = statedShutdownWindowOf(change);
    if (!window && change.date < adverseCutoff) continue;
    const label = WITHDRAWAL_CHANGE_TYPES[change.change_type];
    if (label) {
      if (!window && endsAFreeTier(change) && (!withdrawal || change.date > withdrawal.change.date)) withdrawal = { change, label };
      continue;
    }
    if (DISCLOSURE_CHANGE_TYPES.has(change.change_type)) {
      disclosures.push({
        code: change.change_type as DisclosureCode,
        vendor: change.vendor,
        date: change.date,
        date_source: change.date_source,
        recorded_date: change.recorded_date,
        ...(window ? { shutdown_window: window } : {}),
        summary: change.summary,
        source_url: change.source_url?.trim() ? change.source_url.trim() : null,
      });
    }
  }
  disclosures.sort((a, b) => b.date.localeCompare(a.date));

  if (withdrawal) {
    demerits.push({
      code: "free_tier_withdrawn",
      points: 3,
      date: withdrawal.change.date,
      reason: `Recorded ${withdrawal.label} on ${withdrawal.change.date}: ${changeSummaryText(withdrawal.change)}`,
    });
  }

  const linkDemerit = unreachableLinkDemerit(offer, lookUpLink(offer.url, Date.parse(date)));
  if (linkDemerit) demerits.push(linkDemerit);

  const tierClass = classifyTier(offer.tier);
  if (tierClass.class === "time_limited") {
    demerits.push({
      code: "time_limited_offer",
      points: 2,
      reason: `Tier "${offer.tier}" is ${tierClass.note}, not an ongoing free tier.`,
    });
  }

  const stale = linkDemerit
    ? null
    : staleVerificationDemerit(offer, date, verificationLedger, lookUpReading(offer));
  if (stale) demerits.push(stale);

  if (offer.expires_date && offer.expires_date >= date) {
    const daysLeft = daysBetween(date, offer.expires_date);
    if (daysLeft <= EXPIRING_SOON_DAYS) {
      demerits.push({
        code: "expiring_soon",
        points: 1,
        date: offer.expires_date,
        reason: `The vendor states this offer expires on ${offer.expires_date} (${daysLeft} days).`,
      });
    }
  }

  const demerit_total = demerits.reduce((sum, d) => sum + d.points, 0);
  return { offer, demerits, demerit_total, disclosures };
}

export function changesByVendor(changes: DealChange[]): Map<string, DealChange[]> {
  const map = new Map<string, DealChange[]>();
  for (const change of changes) {
    const key = change.vendor.toLowerCase();
    const list = map.get(key);
    if (list) list.push(change);
    else map.set(key, [change]);
  }
  return map;
}

export function rankOffers<T extends Offer>(candidates: T[], opts: RankOptions): RankingResult<T> {
  const date = opts.date ?? utcDate();
  const byVendor = changesByVendor(opts.changes);

  const excluded: ExcludedEntry<T>[] = [];
  const entries: RankedEntry<T>[] = [];
  for (const offer of candidates) {
    const gate = gateFor(offer, date, byVendor.get(offer.vendor.toLowerCase()) ?? []);
    if (gate) {
      excluded.push({ offer, gate });
      continue;
    }
    entries.push(
      evaluate(offer, {
        date,
        changesForVendor: byVendor.get(offer.vendor.toLowerCase()) ?? [],
        verificationLedger: opts.verificationLedger,
        linkHealth: opts.linkHealth,
        lastReading: opts.lastReading,
      }),
    );
  }

  const bands = new Map<number, RankedEntry<T>[]>();
  for (const entry of entries) {
    const list = bands.get(entry.demerit_total);
    if (list) list.push(entry);
    else bands.set(entry.demerit_total, [entry]);
  }

  const ranked: RankedEntry<T>[] = [];
  for (const band of [...bands.keys()].sort((a, b) => a - b)) {
    const seed = tieBreakSeed(date, opts.queryKey, band);
    ranked.push(...seededShuffle(bands.get(band)!, seed));
  }

  const qualified = ranked.filter((e) => e.demerit_total === 0);
  const demoted = ranked.filter((e) => e.demerit_total > 0);

  return {
    ranked,
    qualified,
    demoted,
    excluded,
    tie_break: {
      date,
      query_key: opts.queryKey,
      seed: tieBreakSeed(date, opts.queryKey, 0),
      tie_count: qualified.length,
      ranked_total: ranked.length,
      algorithm: TIE_BREAK_ALGORITHM,
    },
    criteria_path: CRITERIA_PATH,
  };
}

export function rotateListing<T>(items: T[], queryKey: string, date?: string): T[] {
  return seededShuffle(items, tieBreakSeed(date ?? "", queryKey, 0));
}

export interface ListedEntry<T> extends RankedEntry<T> {
  gate?: Gate;
}

export interface ListingResult<T> {
  entries: ListedEntry<T>[];
  qualified_count: number;
  demoted_count: number;
  gated_count: number;
  tie_break: TieBreak;
}

export function rankForListing<T extends Offer>(candidates: T[], opts: RankOptions): ListingResult<T> {
  const date = opts.date ?? utcDate();
  const result = rankOffers(candidates, { ...opts, date });
  const gatedBand = result.ranked.reduce((max, e) => Math.max(max, e.demerit_total), 0) + 1;
  const gatedTail: ListedEntry<T>[] = seededShuffle(
    result.excluded,
    tieBreakSeed(date, opts.queryKey, gatedBand),
  ).map((e) => ({ offer: e.offer, demerits: [], demerit_total: gatedBand, disclosures: [], gate: e.gate }));

  const entries = [...result.ranked, ...gatedTail];
  return {
    entries,
    qualified_count: result.qualified.length,
    demoted_count: result.demoted.length,
    gated_count: result.excluded.length,
    tie_break: { ...result.tie_break, ranked_total: entries.length },
  };
}
