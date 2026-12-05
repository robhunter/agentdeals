import { announcementsInWeek, weeklyAnnouncementNote, weeklyAnnouncementHeading, announcementDateLabel, WEEKLY_ANNOUNCEMENTS_INTRO } from "./weekly-announcements.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Offer, EnrichedOffer, OfferIndex, DealChange, DateMeaning, PublishedDealChange, DealChangesIndex, ChangeDateSource, StabilityClass, Referral, RiskCause, RatingWithheld, RatingWithheldReason, LinkUnreachable, SourceCheck, FreePlanExcerpt, FreePlanExcerptHold, ListingCondition } from "./types.js";
import { officialMcpProblems, withCheckedOfficialMcp } from "./official-mcp.js";
import { readOfficialMcpStore } from "./official-mcp-store.js";
import { conditionsField } from "./conditions-field.js";
import { isUrlSuspended } from "./referral-health.js";
import { CHANGE_DIRECTION, NEGATIVE_CHANGE_TYPES, POSITIVE_CHANGE_TYPES } from "./change-direction.js";
import { changeRatesTheListedTier } from "./change-tier.js";
import { applyReviewedDirections } from "./change-direction-review.js";
import { rankForListing, gateFor, utcDate, type TieBreak, type Gate, type GateCode } from "./ranking.js";
import { unreachableNoticeForUrl, resetLinkHealthCache } from "./link-health.js";
import { quarantineSummary, resetVerificationStateCache, type QuarantineSummary } from "./verification-state.js";
import { resetRefusalStoreCache } from "./refusal-store.js";
import { confirmationDate, daysSince, lastAttemptDate, lastReadDate, readingOnTheLastReadDate, restatedReadingDate } from "./read-date.js";
import {
  amountUnstatedSentence,
  cannotVouchForLevel,
  LAST_RESOLVED,
  levelWithheldReason,
  levelWithheldSince,
  sourceStatesNoAmount,
  withheldLevelSentence,
} from "./source-check.js";
import { substitutesFor } from "./product-role.js";
import { withPaymentCostsTheirSourcesState } from "./payment-protocols.js";
import { supersededTermsMeasure, supersededTermsRecordFor, type SupersededTermsMeasure, type SupersededTermsRecord } from "./superseded-description.js";
import { restatementCensus, restatementRulings, withheldTermsMeasure, type RestatementCensus, type WithheldTermsMeasure } from "./restatement.js";
import { isSubSlug, toSlug } from "./slug.js";
import { vendorPhraseOfAnAlternativesQuery } from "./alternatives-query.js";
import { substitutesListedFor } from "./vendor-substitutes.js";
export { sanitizeQuery } from "./search-query.js";
import { matchingSubject } from "./gate-disclosure.js";
import { DATE_SOURCES, isEventDated, withDateMeaningDeclared, type DatedChange, changeDateClause, changeEntryDateLabel, isoWeekWindow, weekRangeLabel, changesInWindow, discoveryBatchNote, coveringBracketedChanges, firstReadHeading, hasNotTakenEffect, newestChangeInEffect, type DateWindow } from "./change-dates.js";
import { PRODUCT_DEPRECATED, deprecationCall, withListingEffectDeclared } from "./product-deprecation.js";
import { statedShutdownWindowOf } from "./shutdown-date.js";
import { DEMOTION_FOR_A_DEPRECATION, RISK_DEMOTION } from "./change-demotion.js";
import { sinceFilterDay } from "./since-parameter.js";
import { DEFAULT_CHANGE_WINDOW_DAYS, defaultChangeWindow, servedWindowOpens, windowFromSinceParameter, wholeChangeLog, type ChangeWindow } from "./change-window.js";
import { nameMatchDisclosure, type AskedByName, type NameMatch } from "./name-match.js";
export { RISK_DEMOTION, SEVERE_TYPES_WITHOUT_FLAT_DEMOTION, changeTypeCanDemote } from "./change-demotion.js";
import { vendorHistorySentence } from "./vendor-history.js";
import { isACorrectionToOurOwnRecord, isNoLongerInForce, recordsStillInForce, recordsWeStandBehind, reversedOn, theEventNeverHappened, withResolutionInSummary, withStandingDeclaredOnEach } from "./change-resolution.js";
import { statesAFreePlan } from "./page-free-plan.js";
import { DENIES_A_FREE_TIER } from "./free-tier-record.js";
import { sentencesOf } from "./superseding-reading.js";
import { trackedChanges, recordsOtherThanOurOwnIndexHousekeeping } from "./change-census.js";
import { changeIsConfirmed, changeIsUnconfirmed, type ConfirmableChange } from "./change-confirmation.js";
import type { WithheldRecordCounts } from "./change-citation.js";
import { changeCitesASource, changeIsUncited, changeSummaryHtml, changeSummaryMarkdown, changeSummaryText, ratingWithheldSentence, type CitableChange } from "./change-citation.js";
import { endedVerdictSentence } from "./retirement.js";
import { resolveCategoryName } from "./category-scope.js";
import { survivingVendorName } from "./vendor-merges.js";
import { STABILITY_CLASS_WITHHOLDING_RULE } from "./durability-verdict.js";
import {
  refusedReadSentence,
  refusedReadTheConfirmationSupersedes,
  refusedReadWithholdingStability,
  supersededRefusalSentence,
  refusalsByVendor as groupRefusalsByVendor,
  type ChangeRefusal,
  type ChangeRefusalIndex,
  type RefusedRead,
  type RefusedReadWeHold,
} from "./change-refusal.js";

export function gateForOffer(offer: Offer, date: string = utcDate()): Gate | null {
  return gateFor(offer, date, changesForVendor(offer.vendor));
}

export function gateRiskSummary(gate: Gate): string {
  if (gate.code === "offer_retired") return endedVerdictSentence();
  return `${gate.reason} We do not rate an offer we do not list.`;
}

const GATES_WITHOUT_A_LONGEVITY_REFERENT = new Set<GateCode>(["offer_retired", "product_discontinued", "not_a_free_offer"]);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INDEX_PATH =
  process.env.AGENTDEALS_INDEX_PATH || path.join(__dirname, "..", "data", "index.json");
const CHANGES_PATH =
  process.env.AGENTDEALS_CHANGES_PATH || path.join(__dirname, "..", "data", "deal_changes.json");
const REFUSALS_PATH =
  process.env.AGENTDEALS_REFUSALS_PATH || path.join(__dirname, "..", "data", "change_refusals.json");

let cachedOffers: Offer[] | null = null;
let cachedLiveVendorNames: Set<string> | null = null;
let cachedChanges: DealChange[] | null = null;
let cachedRefusals: ChangeRefusal[] | null = null;

export function loadOffers(): Offer[] {
  if (cachedOffers) return cachedOffers;

  if (!fs.existsSync(INDEX_PATH)) {
    console.error(`Data index not found at ${INDEX_PATH}, using empty offer list`);
    cachedOffers = [];
    return cachedOffers;
  }

  let raw: string;
  try {
    raw = fs.readFileSync(INDEX_PATH, "utf-8");
  } catch (err) {
    console.error(`Failed to read data index: ${err}`);
    cachedOffers = [];
    return cachedOffers;
  }

  let data: OfferIndex;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    console.error(`Data index contains malformed JSON: ${err}`);
    cachedOffers = [];
    return cachedOffers;
  }

  if (!data || !Array.isArray(data.offers)) {
    console.error("Data index is missing 'offers' array, using empty offer list");
    cachedOffers = [];
    return cachedOffers;
  }

  const { checks } = readOfficialMcpStore();
  cachedOffers = data.offers.map(offer => {
    const problems = officialMcpProblems(offer.official_mcp_servers);
    if (problems.length) throw new Error(`${offer.vendor}: ${problems.join("; ")}`);
    return withCheckedOfficialMcp(offer, checks);
  }).map(withoutGateInput).map(withFreePlanExcerptHeldAside).map(withPaymentCostsTheirSourcesState);
  return cachedOffers;
}

export function withoutGateInput(offer: Offer): Offer {
  if (!("free_grounds" in offer)) return offer;
  const { free_grounds: _decidesWhatThePipelineMayRecord, ...rest } = offer;
  return rest;
}

const freePlanExcerptsHeldAside = new Map<string, FreePlanExcerpt>();
const freePlanExcerptHolds = new Map<string, FreePlanExcerptHold>();

function heldExcerptKey(offer: Pick<Offer, "vendor" | "url" | "tier">): string {
  return `${offer.vendor}|${offer.url}|${offer.tier}`;
}

function withFreePlanExcerptHeldAside(offer: Offer): Offer {
  if (!("free_plan_excerpt" in offer) && !("free_plan_excerpt_hold" in offer)) return offer;
  const { free_plan_excerpt: excerpt, free_plan_excerpt_hold: hold, ...rest } = offer;
  if (excerpt) freePlanExcerptsHeldAside.set(heldExcerptKey(rest), excerpt);
  if (hold) freePlanExcerptHolds.set(heldExcerptKey(rest), hold);
  return rest;
}

export function freePlanExcerptHeldFor(offer: Pick<Offer, "vendor" | "url" | "tier">): FreePlanExcerpt | null {
  loadOffers();
  return freePlanExcerptsHeldAside.get(heldExcerptKey(offer)) ?? null;
}

export function freePlanExcerptHoldOn(offer: Pick<Offer, "vendor" | "url" | "tier">): FreePlanExcerptHold | null {
  loadOffers();
  return freePlanExcerptHolds.get(heldExcerptKey(offer)) ?? null;
}

export function resetCache(): void {
  freePlanExcerptsHeldAside.clear();
  freePlanExcerptHolds.clear();
  cachedOffers = null;
  cachedLiveVendorNames = null;
  cachedChanges = null;
  cachedRefusals = null;
  refusalIndex = null;
  publishedChangesByVendor = null;
  resetLinkHealthCache();
  resetVerificationStateCache();
  resetRefusalStoreCache();
}

export function oldestVerifiedDateForSlug(slug: string): string | null {
  let oldest: string | null = null;
  for (const offer of loadOffers()) {
    if (toSlug(offer.vendor) !== slug) continue;
    if (!offer.verifiedDate) continue;
    if (oldest === null || offer.verifiedDate < oldest) oldest = offer.verifiedDate;
  }
  return oldest;
}

export function getCategories(): { name: string; count: number }[] {
  const offers = loadOffers();
  const categoryMap = new Map<string, number>();

  for (const offer of offers) {
    categoryMap.set(offer.category, (categoryMap.get(offer.category) ?? 0) + 1);
  }

  return Array.from(categoryMap.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export type OfferWithLinkHealth = Offer & { link_unreachable: LinkUnreachable | null };

export function withLinkHealth<T extends Offer>(offer: T): T & { link_unreachable: LinkUnreachable | null } {
  return { ...offer, link_unreachable: unreachableNoticeForUrl(offer.url) };
}

export function getOfferDetails(
  vendorName: string,
  includeAlternatives: boolean = false
): { offer: EnrichedOffer & { relatedVendors: string[]; alternatives?: EnrichedOffer[]; tie_break: TieBreak } } | { error: string; suggestions: string[] } {
  const offers = loadOffers();
  const lowerName = vendorName.toLowerCase();
  const match = offers.find((o) => o.vendor.toLowerCase() === lowerName);

  if (match) {
    const relatedRanking = rankForListing(
      substitutesFor(offers, match),
      { queryKey: `related:${match.category}:${match.vendor}`, changes: loadDealChanges() },
    );
    const sameCategoryOffers = relatedRanking.entries.map((e) => e.offer);
    const relatedVendors = sameCategoryOffers.map((o) => o.vendor);
    const result: EnrichedOffer & { relatedVendors: string[]; alternatives?: EnrichedOffer[]; tie_break: TieBreak } = {
      ...enrichOffers([match])[0],
      relatedVendors,
      tie_break: relatedRanking.tie_break,
    };
    if (includeAlternatives) {
      result.alternatives = enrichOffers(sameCategoryOffers).map(o => stripReferrerValue(o));
    }
    return { offer: stripReferrerValue(result) };
  }

  const suggestions = offers
    .filter((o) => o.vendor.toLowerCase().includes(lowerName) || lowerName.includes(o.vendor.toLowerCase()))
    .slice(0, 5)
    .map((o) => o.vendor);

  return {
    error: `Vendor "${vendorName}" not found.`,
    suggestions: suggestions.length > 0 ? suggestions : [],
  };
}

function scoreOffer(offer: Offer, terms: string[]): number {
  let score = 0;
  const vendorLower = offer.vendor.toLowerCase();
  const categoryLower = offer.category.toLowerCase();
  const tagsLower = offer.tags.map((t) => t.toLowerCase());
  const descLower = offer.description.toLowerCase();

  for (const term of terms) {
    if (vendorLower === term) {
      score += 100;
    } else if (vendorLower.includes(term)) {
      score += 50;
    }

    if (categoryLower === term) {
      score += 80;
    } else if (categoryLower.includes(term)) {
      score += 40;
    }

    if (tagsLower.some((tag) => tag === term)) {
      score += 30;
    } else if (tagsLower.some((tag) => tag.includes(term))) {
      score += 15;
    }

    if (descLower.includes(term)) {
      score += 5;
    }
  }

  return score;
}

export function vendorWhoseAlternativesAQueryAsksFor(query: string): string | null {
  const phrase = vendorPhraseOfAnAlternativesQuery(query);
  if (!phrase) return null;
  const slug = toSlug(phrase);
  return loadOffers().find((offer) => toSlug(offer.vendor) === slug)?.vendor ?? null;
}

export function searchOffers(
  query?: string,
  category?: string,
  eligibilityType?: string,
  sort?: string,
  stability?: StabilityClass,
  paymentProtocol?: string
): Offer[] {
  let results = loadOffers();

  if (category) {
    const lowerCategory = resolveCategoryName(category).toLowerCase();
    results = results.filter(
      (o) => o.category.toLowerCase() === lowerCategory
    );
  }

  if (eligibilityType) {
    const lowerType = eligibilityType.toLowerCase();
    results = results.filter(
      (o) => o.eligibility?.type.toLowerCase() === lowerType
    );
  }

  if (stability) {
    const vendorChanges = changesByVendor();
    results = results.filter(
      (o) => publishedRisk(o, vendorChanges.get(o.vendor.toLowerCase()) ?? []).stability === stability,
    );
  }

  if (paymentProtocol) {
    const lowerProto = paymentProtocol.toLowerCase();
    results = results.filter(
      (o) => o.payment_protocols?.some(p => p.protocol.toLowerCase() === lowerProto) ?? false
    );
  }

  if (query) {
    const filtered = results;
    const terms = query.toLowerCase().split(/\s+/);
    results = results.filter((offer) => {
      const searchable = [
        offer.vendor,
        offer.description,
        offer.category,
        ...offer.tags,
      ]
        .join(" ")
        .toLowerCase();
      return terms.every((term) => searchable.includes(term));
    });

    if (!sort) {
      const scores = new Map<Offer, number>();
      for (const offer of results) {
        scores.set(offer, scoreOffer(offer, terms));
      }
      results = [...results].sort((a, b) => scores.get(b)! - scores.get(a)!);
    }

    const askedAbout = vendorWhoseAlternativesAQueryAsksFor(query);
    if (askedAbout) {
      const listed = new Set(substitutesListedFor(askedAbout, loadDealChanges(), loadOffers()));
      results = [...filtered.filter((offer) => listed.has(offer)), ...results.filter((offer) => !listed.has(offer))];
    }
  }

  if (sort === "vendor") {
    results = [...results].sort((a, b) => a.vendor.localeCompare(b.vendor));
  } else if (sort === "category") {
    results = [...results].sort((a, b) =>
      a.category.localeCompare(b.category) || a.vendor.localeCompare(b.vendor)
    );
  } else if (sort === "newest") {
    results = [...results].sort((a, b) =>
      b.verifiedDate.localeCompare(a.verifiedDate)
    );
  }

  return results;
}

export { CHANGE_DIRECTION, narrowsTheStoredTerms } from "./change-direction.js";

export { CORRECTION_TO_OUR_OWN_RECORD, isACorrectionToOurOwnRecord } from "./change-resolution.js";

type BookkeepingFields = Pick<DealChange, "change_type"> & { resolution?: DealChange["resolution"] };

export function isOurOwnBookkeeping(change: BookkeepingFields): boolean {
  return isACorrectionToOurOwnRecord(change) || theEventNeverHappened(change);
}

export function changesTheVendorMade<T extends BookkeepingFields>(changes: readonly T[]): T[] {
  return changes.filter(change => !isOurOwnBookkeeping(change));
}

export function freeTierLongevityStart(
  changes: readonly Pick<DealChange, "change_type" | "date" | "resolution">[],
  verifiedDate: Date,
  asOf: string,
): Date {
  const lastNarrowing = changesTheVendorMade(changes)
    .filter(change => NEGATIVE_CHANGE_TYPES.has(change.change_type) && !hasNotTakenEffect(change, asOf))
    .reduce((latest, change) => Math.max(latest, new Date(change.date).getTime()), Number.NEGATIVE_INFINITY);
  return new Date(Math.max(lastNarrowing, verifiedDate.getTime()));
}

export { NEGATIVE_CHANGE_TYPES, POSITIVE_CHANGE_TYPES, NEUTRAL_CHANGE_TYPES } from "./change-direction.js";

export const VOLATILE_TYPES = new Set([
  "free_tier_removed",
  "open_source_killed",
  "product_deprecated",
]);

function demotionTheRecordCarries(
  change: Pick<DealChange, "change_type" | "vendor" | "summary" | "listing_effect"> & { resolution?: DealChange["resolution"] },
): "risky" | "caution" | null {
  if (isNoLongerInForce(change)) return null;
  const flat = RISK_DEMOTION[change.change_type];
  if (flat) return flat;
  if (change.change_type === PRODUCT_DEPRECATED) return DEMOTION_FOR_A_DEPRECATION[deprecationCall(change)];
  return null;
}

type RateableChange = Pick<DealChange, "change_type" | "vendor" | "summary" | "listing_effect">
  & CitableChange
  & ConfirmableChange
  & { resolution?: DealChange["resolution"] };

export function demotionForChange(change: RateableChange): "risky" | "caution" | null {
  return changeCitesASource(change) && changeIsConfirmed(change) ? demotionTheRecordCarries(change) : null;
}

export function demotionWithheldForNoSource(change: RateableChange): "risky" | "caution" | null {
  return changeCitesASource(change) ? null : demotionTheRecordCarries(change);
}

export function demotionWithheldUnconfirmed(change: RateableChange): "risky" | "caution" | null {
  return changeCitesASource(change) && changeIsUnconfirmed(change) ? demotionTheRecordCarries(change) : null;
}

export function demotionWithheld(
  change: RateableChange,
): { reason: RatingWithheldReason; level: "risky" | "caution" } | null {
  const unsourced = demotionWithheldForNoSource(change);
  if (unsourced) return { reason: "no_source", level: unsourced };
  const unconfirmed = demotionWithheldUnconfirmed(change);
  return unconfirmed ? { reason: "unconfirmed", level: unconfirmed } : null;
}

export function isSevereChange(
  change: Pick<DealChange, "change_type" | "vendor" | "summary" | "listing_effect"> & { resolution?: DealChange["resolution"] },
): boolean {
  return VOLATILE_TYPES.has(change.change_type) && demotionForChange(change) === "risky";
}

export const SEVERE_CHANGE_TYPES = new Set(["free_tier_removed", "open_source_killed"]);

export const FREE_TIER_ENDING_TYPES = new Set(["free_tier_removed"]);

type EndingCandidate = Pick<DealChange, "change_type" | "date"> & {
  resolution?: DealChange["resolution"];
  current_state?: string | null;
  shutdown_window?: DealChange["shutdown_window"];
};

function statesAFreePlanItDoesNotDeny(text: string | null | undefined): boolean {
  return sentencesOf(text ?? "").some(s => statesAFreePlan(s.text) && !DENIES_A_FREE_TIER.test(s.text));
}

export function recordRestoringTheFreeTier<T extends EndingCandidate>(
  removal: Pick<DealChange, "date">,
  vendorChanges: readonly T[],
): T | null {
  return changesTheVendorMade(recordsStillInForce(vendorChanges))
    .filter(c => c.date > removal.date && !statedShutdownWindowOf(c) && !FREE_TIER_ENDING_TYPES.has(c.change_type))
    .filter(c => c.change_type === "new_free_tier" || statesAFreePlanItDoesNotDeny(c.current_state))
    .sort((a, b) => a.date.localeCompare(b.date))[0] ?? null;
}

export function freeTierRestoredOn(
  removal: { change_type: string; date: string; resolution?: DealChange["resolution"]; shutdown_window?: DealChange["shutdown_window"] },
  vendorChanges: readonly EndingCandidate[],
): string | null {
  if (!FREE_TIER_ENDING_TYPES.has(removal.change_type)) return null;
  if (isNoLongerInForce(removal)) return reversedOn(removal);
  if (statedShutdownWindowOf(removal)) return null;
  return recordRestoringTheFreeTier(removal, vendorChanges)?.date ?? null;
}

export const A_RESTORED_REMOVAL_DEMOTES_TO = "caution" as const;

function restoredRemovalStillCounts(removal: Pick<DealChange, "date">, nowMs: number): boolean {
  return insideTheVerdictWindow(removal.date, nowMs);
}

export function restoredRemovalDemotionInForce(
  removal: RateableChange & Pick<DealChange, "date">,
  nowMs: number = Date.now(),
): typeof A_RESTORED_REMOVAL_DEMOTES_TO | null {
  if (!restoredRemovalStillCounts(removal, nowMs)) return null;
  return changeCitesASource(removal) && changeIsConfirmed(removal) ? A_RESTORED_REMOVAL_DEMOTES_TO : null;
}

function restoredRemovalDemotionWithheld(
  removal: RateableChange & Pick<DealChange, "date">,
  nowMs: number,
): { reason: RatingWithheldReason; level: typeof A_RESTORED_REMOVAL_DEMOTES_TO } | null {
  if (!restoredRemovalStillCounts(removal, nowMs)) return null;
  if (!changeCitesASource(removal)) return { reason: "no_source", level: A_RESTORED_REMOVAL_DEMOTES_TO };
  return changeIsUnconfirmed(removal) ? { reason: "unconfirmed", level: A_RESTORED_REMOVAL_DEMOTES_TO } : null;
}

export function demotionWithheldAmong<T extends RateableChange & EndingCandidate>(
  change: T,
  vendorChanges: readonly T[],
  nowMs: number = Date.now(),
): { reason: RatingWithheldReason; level: "risky" | "caution" } | null {
  return freeTierRestoredOn(change, vendorChanges) !== null
    ? restoredRemovalDemotionWithheld(change, nowMs)
    : demotionWithheld(change);
}

export function demotionInForceAmong<T extends RateableChange & EndingCandidate>(
  change: T,
  vendorChanges: readonly T[],
  nowMs: number = Date.now(),
): "risky" | "caution" | null {
  return freeTierRestoredOn(change, vendorChanges) !== null
    ? restoredRemovalDemotionInForce(change, nowMs)
    : demotionInForce(change, nowMs);
}

export function freeTierEndingRecord<T extends EndingCandidate>(vendorChanges: readonly T[]): T | null {
  const inForce = vendorChanges.filter(c => !isNoLongerInForce(c));
  const ending = inForce
    .filter(c => FREE_TIER_ENDING_TYPES.has(c.change_type) && !statedShutdownWindowOf(c))
    .sort((a, b) => b.date.localeCompare(a.date))[0];
  if (!ending) return null;
  return recordRestoringTheFreeTier(ending, vendorChanges) ? null : ending;
}

const NEGATIVE_STABILITY_TYPES = NEGATIVE_CHANGE_TYPES;
const POSITIVE_STABILITY_TYPES = POSITIVE_CHANGE_TYPES;

function countsTowardStability(change: DealChange, vendorChanges: readonly DealChange[]): boolean {
  return !isNoLongerInForce(change) || freeTierRestoredOn(change, vendorChanges) !== null;
}

export function stabilityDeciders(vendorChanges: readonly DealChange[]): DealChange[] {
  return vendorChanges.filter(
    (c) =>
      countsTowardStability(c, vendorChanges) &&
      changeCitesASource(c) &&
      (NEGATIVE_STABILITY_TYPES.has(c.change_type) || POSITIVE_STABILITY_TYPES.has(c.change_type)),
  );
}

export function classifyStability(vendorChanges: DealChange[], nowMs: number = Date.now()): StabilityClass {
  if (vendorChanges.length === 0) return "stable";

  const counted = vendorChanges.filter((c) => countsTowardStability(c, vendorChanges) && changeCitesASource(c) && changeIsConfirmed(c));
  const restored = new Set(counted.filter(c => freeTierRestoredOn(c, vendorChanges) !== null));
  const hasVolatile = counted.some(c => !restored.has(c) && isSevereChange(c));
  const negativeCount = counted.filter(c => NEGATIVE_STABILITY_TYPES.has(c.change_type)).length;
  const positiveCount = counted.filter(c => POSITIVE_STABILITY_TYPES.has(c.change_type)).length;
  const riskScaleActs = counted.some(c => demotionInForceAmong(c, vendorChanges, nowMs) !== null);

  if (hasVolatile || (negativeCount >= 2 && riskScaleActs)) return "volatile";

  if (positiveCount > 0 && negativeCount === 0) return "improving";

  if (negativeCount >= 1) return "watch";

  return "stable";
}

const FAVOURABLE_STABILITY_CLASSES = new Set<StabilityClass>(["stable", "improving"]);

export function standingNarrowingsCitingNoSource(vendorChanges: readonly DealChange[]): DealChange[] {
  return vendorChanges.filter(
    (c) => changeIsUncited(c) && !isNoLongerInForce(c) && NEGATIVE_STABILITY_TYPES.has(c.change_type),
  );
}

export function standingNarrowingsUnconfirmed(vendorChanges: readonly DealChange[]): DealChange[] {
  return vendorChanges.filter(
    (c) =>
      changeCitesASource(c) &&
      changeIsUnconfirmed(c) &&
      !isNoLongerInForce(c) &&
      NEGATIVE_STABILITY_TYPES.has(c.change_type),
  );
}

export function narrowingsWithholdingStability(vendorChanges: readonly DealChange[]): RatingWithheld | null {
  const uncited = standingNarrowingsCitingNoSource(vendorChanges).length;
  const unconfirmed = standingNarrowingsUnconfirmed(vendorChanges).length;
  if (unconfirmed > 0) return { reason: "unconfirmed", records: uncited + unconfirmed };
  return uncited > 0 ? { reason: "no_source", records: uncited } : null;
}

export interface StabilityWithholding {
  link_unreachable: LinkUnreachable | null;
  refused_read: RefusedReadWeHold | null;
  rating_withheld: RatingWithheld | null;
  source_check: SourceCheck | null;
  gate: Gate | null;
}

export function stabilityWithholdingReason(
  withholding: StabilityWithholding,
  vendorChanges: readonly DealChange[] = [],
): string | null {
  if (withholding.link_unreachable) return "link_unreachable";
  if (withholding.refused_read) return "refused_read";
  const sourceCheck = levelWithheldReason({ source_check: withholding.source_check ?? undefined }, null);
  if (sourceCheck) return sourceCheck;
  if (withholding.rating_withheld) return withholding.rating_withheld.reason;
  const narrowings = narrowingsWithholdingStability(vendorChanges);
  if (narrowings) return narrowings.reason;
  if (withholding.gate) return withholding.gate.code;
  return null;
}

export function withheldStability(
  withholding: StabilityWithholding,
  stability: StabilityClass,
  vendorChanges: readonly DealChange[] = [],
): StabilityClass | null {
  if (stabilityWithholdingReason(withholding, vendorChanges) === null) return stability;
  return FAVOURABLE_STABILITY_CLASSES.has(stability) ? null : stability;
}

export function publishedStabilityFor(vendorName: string): StabilityClass | null {
  const key = vendorName.toLowerCase();
  const vendorChanges = loadDealChanges().filter((c) => c.vendor.toLowerCase() === key);
  const offer = loadOffers().find((o) => o.vendor.toLowerCase() === key);
  if (!offer) return classifyStability(vendorChanges);
  return publishedRisk(offer, vendorChanges).stability;
}

export function stabilityWithheldSentence(vendorName: string): string {
  const offer = loadOffers().find((o) => o.vendor.toLowerCase() === vendorName.toLowerCase());
  if (!offer) return vendorNotIndexedSentence(vendorName);
  const vendorChanges = loadDealChanges().filter((c) => c.vendor.toLowerCase() === vendorName.toLowerCase());
  const risk = publishedRisk(offer, vendorChanges);
  if (risk.refused_read) return refusedReadSentence(vendorName, risk.refused_read);
  if (risk.link_unreachable) return withheldLevelSentence("link_unreachable", vendorName, risk.link_unreachable.last_reachable ? LAST_RESOLVED(risk.link_unreachable.last_reachable) : "");
  return ratingWithheldSentence(vendorName, risk.withheld_records);
}

export const UNRATED_STABILITY = "unrated";

export type PublishedStabilityClass = StabilityClass | typeof UNRATED_STABILITY;

export interface StabilityIndex {
  of(vendorOrSlug: string): PublishedStabilityClass;
  vendorsWithChanges: ReadonlyArray<{ vendor: string; key: string; stability: PublishedStabilityClass }>;
  offersByClass: Readonly<Record<PublishedStabilityClass, number>>;
}

export function changesByVendor(): Map<string, DealChange[]> {
  const byVendor = new Map<string, DealChange[]>();
  for (const c of loadDealChanges()) {
    const key = c.vendor.toLowerCase();
    if (!byVendor.has(key)) byVendor.set(key, []);
    byVendor.get(key)!.push(c);
  }
  return byVendor;
}

const changesByVendorFor = new WeakMap<DealChange[], Map<string, DealChange[]>>();

export function changesForVendor(vendor: string): DealChange[] {
  const all = loadDealChanges();
  let index = changesByVendorFor.get(all);
  if (!index) {
    index = changesByVendor();
    changesByVendorFor.set(all, index);
  }
  return index.get(vendor.toLowerCase()) ?? [];
}

export type WithTermsSuperseded<T> = T & { terms_superseded: SupersededTermsRecord | null };

export function withTermsSuperseded<T extends Pick<Offer, "vendor" | "description" | "tier">>(offer: T): WithTermsSuperseded<T> {
  return { ...offer, terms_superseded: supersededTermsRecordFor(offer, changesForVendor(offer.vendor)) };
}

export function publishedOffer<T extends Offer>(offer: T): WithTermsSuperseded<T> {
  return stripReferrerValue(withTermsSuperseded(offer));
}

export function publishedStabilityIndex(): StabilityIndex {
  const vendorChangesMap = changesByVendor();

  const listed = new Map<string, Offer>();
  for (const offer of loadOffers()) {
    const key = offer.vendor.toLowerCase();
    if (!listed.has(key)) listed.set(key, offer);
  }

  const byKey = new Map<string, PublishedStabilityClass>();
  const offersByClass: Record<PublishedStabilityClass, number> = { stable: 0, watch: 0, volatile: 0, improving: 0, unrated: 0 };
  const addKeys = (vendor: string, stability: PublishedStabilityClass) => {
    for (const key of [vendor.toLowerCase(), toSlug(vendor)]) {
      if (!byKey.has(key)) byKey.set(key, stability);
    }
  };

  for (const offer of loadOffers()) {
    const key = offer.vendor.toLowerCase();
    const stability = publishedRisk(offer, vendorChangesMap.get(key) ?? []).stability ?? UNRATED_STABILITY;
    offersByClass[stability] += 1;
    if (listed.get(key) === offer) addKeys(offer.vendor, stability);
  }

  const vendorsWithChanges: { vendor: string; key: string; stability: PublishedStabilityClass }[] = [];
  for (const [key, vendorChanges] of vendorChangesMap) {
    const offer = listed.get(key);
    const stability = offer
      ? byKey.get(key) ?? UNRATED_STABILITY
      : classifyStability(vendorChanges);
    if (!offer) addKeys(vendorChanges[0]?.vendor ?? key, stability);
    vendorsWithChanges.push({ vendor: offer?.vendor ?? vendorChanges[0]?.vendor ?? key, key, stability });
  }

  return {
    of: (vendorOrSlug: string) => byKey.get(vendorOrSlug.toLowerCase()) ?? UNRATED_STABILITY,
    vendorsWithChanges,
    offersByClass,
  };
}

export interface WhatTheLastReadConcluded {
  last_read_outcome: string | null;
  last_read_found: string | null;
}

export function whatTheLastReadConcluded(
  offer: Offer,
  publishedReadDate: string,
): WhatTheLastReadConcluded {
  const reading = readingOnTheLastReadDate(offer);
  if (!reading || reading.date !== publishedReadDate) {
    return { last_read_outcome: null, last_read_found: null };
  }
  return { last_read_outcome: reading.outcome, last_read_found: reading.found };
}

export interface StabilityWithheldDisclosure {
  stability_withheld: number;
  stability_withheld_summary?: string;
}

export function stabilityWithheldDisclosure(candidates: Offer[]): StabilityWithheldDisclosure {
  const vendorChanges = changesByVendor();
  const withheld = candidates.filter(
    (o) => publishedRisk(o, vendorChanges.get(o.vendor.toLowerCase()) ?? []).stability === null,
  ).length;
  if (withheld === 0 || candidates.length === 0) return { stability_withheld: 0 };
  const subject = matchingSubject("offer", candidates.length);
  return {
    stability_withheld: withheld,
    stability_withheld_summary:
      `${withheld} of ${subject} publish no stability class, so no value of this filter returns them. ` +
      STABILITY_CLASS_WITHHOLDING_RULE,
  };
}

export function enrichOffers(offers: Offer[]): EnrichedOffer[] {
  const changes = loadDealChanges();
  const now = new Date();
  const servedOn = utcDate();
  const ninetyDaysMs = 90 * 24 * 60 * 60 * 1000;
  const cutoffDate = recentChangeWindowOpens(now);

  const vendorChanges = new Map<string, DealChange[]>();
  for (const c of changesTheVendorMade(changes)) {
    if (c.date >= cutoffDate) {
      const key = c.vendor.toLowerCase();
      if (!vendorChanges.has(key)) vendorChanges.set(key, []);
      vendorChanges.get(key)!.push(c);
    }
  }

  const vendorAllChangesList = new Map<string, DealChange[]>();
  for (const c of changes) {
    const key = c.vendor.toLowerCase();
    if (!vendorAllChangesList.has(key)) vendorAllChangesList.set(key, []);
    vendorAllChangesList.get(key)!.push(c);
  }

  return offers.map((offer) => {
    const key = offer.vendor.toLowerCase();

    const mostRecent = newestChangeInEffect(vendorChanges.get(key) ?? [], servedOn);
    const recent_change = mostRecent ? `${mostRecent.date}: ${changeSummaryText(mostRecent)}` : null;

    let expires_soon: string | null = null;
    if (offer.expires_date) {
      const expiresMs = new Date(offer.expires_date).getTime() - now.getTime();
      if (expiresMs > 0 && expiresMs <= ninetyDaysMs) {
        expires_soon = `Expires: ${offer.expires_date}`;
      }
    }

    const { risk_level, risk_cause, rating_withheld, link_unreachable, gate, refused_read, stability } = publishedRisk(
      offer,
      vendorAllChangesList.get(key) ?? [],
      servedOn,
      now.getTime(),
    );

    const days_since_verified = Math.floor(
      (now.getTime() - new Date(offer.verifiedDate).getTime()) / (24 * 60 * 60 * 1000)
    );

    const last_read_date = lastReadDate(offer);
    const days_since_read = daysSince(last_read_date, now);
    const { last_read_outcome, last_read_found } = whatTheLastReadConcluded(offer, last_read_date);

    const terms_superseded = supersededTermsRecordFor(offer, vendorAllChangesList.get(key) ?? []);

    const enriched = { ...offer, recent_change, expires_soon, risk_level, risk_cause, rating_withheld, stability, days_since_verified, last_read_date, days_since_read, last_read_outcome, last_read_found, link_unreachable, gate, refused_read, terms_superseded };
    return stripReferrerValue(enriched);
  });
}

export function getNewOffers(days: number = 7): { offers: WithTermsSuperseded<Offer>[]; total: number } {
  const clampedDays = Math.min(Math.max(days, 1), 30);
  const cutoff = new Date(Date.now() - clampedDays * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
  const offers = loadOffers();
  const results = offers
    .filter((o) => o.verifiedDate >= cutoff)
    .sort((a, b) => b.verifiedDate.localeCompare(a.verifiedDate))
    .map(o => publishedOffer(o));
  return { offers: results, total: results.length };
}

export function loadDealChanges(): DealChange[] {
  if (cachedChanges) return cachedChanges;

  if (!fs.existsSync(CHANGES_PATH)) {
    console.error(`Deal changes file not found at ${CHANGES_PATH}, using empty list`);
    cachedChanges = [];
    return cachedChanges;
  }

  let raw: string;
  try {
    raw = fs.readFileSync(CHANGES_PATH, "utf-8");
  } catch (err) {
    console.error(`Failed to read deal changes: ${err}`);
    cachedChanges = [];
    return cachedChanges;
  }

  let data: DealChangesIndex;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    console.error(`Deal changes contains malformed JSON: ${err}`);
    cachedChanges = [];
    return cachedChanges;
  }

  if (!data || !Array.isArray(data.changes)) {
    console.error("Deal changes is missing 'changes' array, using empty list");
    cachedChanges = [];
    return cachedChanges;
  }

  cachedChanges = dealChangesAsPublished(data.changes, liveVendorNames());
  return cachedChanges;
}

export function dealChangesAsPublished(changes: readonly DealChange[], liveVendors: ReadonlySet<string>): DealChange[] {
  return applyReviewedDirections(changes.map(withResolutionInSummary)).map((change) => {
    const survivor = survivingVendorName(change.vendor, liveVendors) ?? change.vendor;
    return survivor === change.vendor ? change : { ...change, vendor: survivor };
  });
}

function liveVendorNames(): Set<string> {
  if (!cachedLiveVendorNames) {
    cachedLiveVendorNames = new Set(loadOffers().map((o) => o.vendor.trim().toLowerCase()));
  }
  return cachedLiveVendorNames;
}

export function vendorNameAsPublished(vendor: string): string {
  return survivingVendorName(vendor, liveVendorNames()) ?? vendor;
}

export function loadChangeRefusals(): ChangeRefusal[] {
  if (cachedRefusals) return cachedRefusals;

  if (!fs.existsSync(REFUSALS_PATH)) {
    cachedRefusals = [];
    return cachedRefusals;
  }

  let data: ChangeRefusalIndex;
  try {
    data = JSON.parse(fs.readFileSync(REFUSALS_PATH, "utf-8"));
  } catch (err) {
    console.error(`Change refusals could not be read: ${err}`);
    cachedRefusals = [];
    return cachedRefusals;
  }

  if (!data || !Array.isArray(data.refusals)) {
    console.error("Change refusals is missing 'refusals' array, using empty list");
    cachedRefusals = [];
    return cachedRefusals;
  }

  const live = new Set(loadOffers().map((o) => o.vendor.trim().toLowerCase()));
  cachedRefusals = data.refusals.map((refusal) => {
    const survivor = survivingVendorName(refusal.vendor, live);
    return survivor ? { ...refusal, vendor: survivor } : refusal;
  });
  return cachedRefusals;
}

let refusalIndex: Map<string, ChangeRefusal[]> | null = null;

export function refusalsForVendor(vendor: string): ChangeRefusal[] {
  if (!refusalIndex) refusalIndex = groupRefusalsByVendor(loadChangeRefusals());
  return refusalIndex.get(vendor.trim().toLowerCase()) ?? [];
}

let publishedChangesByVendor: Map<string, number> | null = null;

export function publishedChangeCount(vendor: string): number {
  if (!publishedChangesByVendor) {
    publishedChangesByVendor = new Map();
    for (const change of loadDealChanges()) {
      const key = change.vendor.trim().toLowerCase();
      publishedChangesByVendor.set(key, (publishedChangesByVendor.get(key) ?? 0) + 1);
    }
  }
  return publishedChangesByVendor.get(vendor.trim().toLowerCase()) ?? 0;
}

export { EVENT_DATED_SOURCES, partitionByDateProvenance } from "./change-dates.js";
export { DATE_SOURCES, isEventDated };

export interface ChangeLogFreshness {
  records_held: number;
  last_recorded_date: string | null;
  days_since_last_recorded: number | null;
  last_detected_date: string | null;
  days_since_last_detected: number | null;
  recorded_last_30_days: number;
  machine_detected_total: number;
  entries_without_recorded_date: number;
  discovered_date_total: number;
  entries_without_date_source: number;
}

export function changeLogFreshness(changes: DealChange[], now: Date = new Date()): ChangeLogFreshness {
  const today = now.toISOString().slice(0, 10);
  const daysBetween = (from: string, to: string) =>
    Math.round((Date.parse(to) - Date.parse(from)) / 86400000);
  const recorded = changes.map((c) => c.recorded_date).filter((d): d is string => !!d).sort();
  const detected = changes
    .filter((c) => c.detected_by)
    .map((c) => c.recorded_date)
    .filter((d): d is string => !!d)
    .sort();
  const last = recorded.length > 0 ? recorded[recorded.length - 1] : null;
  const lastDetected = detected.length > 0 ? detected[detected.length - 1] : null;
  const thirtyDaysAgo = new Date(Date.parse(today) - 30 * 86400000).toISOString().slice(0, 10);
  return {
    records_held: changes.length,
    last_recorded_date: last,
    days_since_last_recorded: last === null ? null : Math.max(0, daysBetween(last, today)),
    last_detected_date: lastDetected,
    days_since_last_detected:
      lastDetected === null ? null : Math.max(0, daysBetween(lastDetected, today)),
    recorded_last_30_days: recorded.filter((d) => d >= thirtyDaysAgo).length,
    machine_detected_total: changes.filter((c) => c.detected_by).length,
    entries_without_recorded_date: changes.length - recorded.length,
    discovered_date_total: changes.filter((c) => !isEventDated(c)).length,
    entries_without_date_source: changes.filter(
      (c) => !DATE_SOURCES.includes(c.date_source as ChangeDateSource)
    ).length,
  };
}

export function getChangeLogFreshness(now: Date = new Date()): ChangeLogFreshness {
  return changeLogFreshness(loadDealChanges(), now);
}

export { DEFAULT_CHANGE_WINDOW_DAYS };

export interface ChangeRecordAudience {
  includeRetracted?: boolean;
  includeIndexHousekeeping?: boolean;
}

export interface DealChangeResult {
  changes: PublishedDealChange[];
  total: number;
  retracted_excluded: number;
  index_housekeeping_excluded: number;
  date_window: ChangeWindow;
  name_match: NameMatch;
}

export function getDealChanges(
  since?: string,
  changeType?: string,
  vendor?: string,
  vendors?: string,
  categories?: string,
  audience: ChangeRecordAudience = {}
): DealChangeResult {
  let results = loadDealChanges();

  const sinceDay = sinceFilterDay(since);
  const namesWhatItWants = Boolean(changeType || vendor || vendors || categories);

  let date_window: ChangeWindow;
  if (sinceDay) {
    results = results.filter((c) => c.date >= sinceDay);
    date_window = windowFromSinceParameter(sinceDay);
  } else if (namesWhatItWants) {
    date_window = wholeChangeLog();
  } else {
    const applied = defaultChangeWindow();
    results = results.filter((c) => c.date >= applied.from);
    date_window = applied;
  }

  if (changeType) {
    const lowerType = changeType.toLowerCase();
    results = results.filter((c) => c.change_type === lowerType);
  }

  const askedByName: AskedByName[] = [];

  if (vendors) {
    const vendorList = vendors.split(",").map((v) => v.trim()).filter(Boolean);
    const lowered = vendorList.map((v) => v.toLowerCase());
    results = results.filter((c) => {
      const lowerVendor = c.vendor.toLowerCase();
      return lowered.some((v) => lowerVendor.includes(v));
    });
    askedByName.push({ parameter: "vendors", field: "vendor", terms: vendorList });
  } else if (vendor) {
    const lowerVendor = vendor.toLowerCase();
    results = results.filter((c) => c.vendor.toLowerCase().includes(lowerVendor));
    askedByName.push({ parameter: "vendor", field: "vendor", terms: [vendor] });
  }

  if (categories) {
    const catList = categories.split(",").map((c) => c.trim()).filter(Boolean);
    const lowered = catList.map((c) => c.toLowerCase());
    results = results.filter((c) => {
      const lowerCat = (c.category || "").toLowerCase();
      return lowered.some((cat) => lowerCat.includes(cat));
    });
    askedByName.push({ parameter: "categories", field: "category", terms: catList });
  }

  results = [...results].sort((a, b) => b.date.localeCompare(a.date));

  const stoodBehind = audience.includeRetracted ? results : recordsWeStandBehind(results);
  const served = audience.includeIndexHousekeeping
    ? stoodBehind
    : recordsOtherThanOurOwnIndexHousekeeping(stoodBehind);

  return {
    changes: withStandingDeclaredOnEach(served).map(withDateMeaningDeclared).map(withListingEffectDeclared),
    total: served.length,
    retracted_excluded: results.length - stoodBehind.length,
    index_housekeeping_excluded: stoodBehind.length - served.length,
    date_window,
    name_match: nameMatchDisclosure(askedByName, served),
  };
}

export interface PersonalizedChanges {
  your_stack_changes: PublishedDealChange[];
  advisory: PublishedDealChange[];
  retracted_excluded: number;
  index_housekeeping_excluded: number;
  date_window: ChangeWindow;
  name_match: NameMatch;
  summary: {
    stack_changes_count: number;
    ecosystem_high_impact_count: number;
    period_days: number;
  };
}

const HIGH_IMPACT_CHANGE_TYPES = new Set([
  "free_tier_removed", "open_source_killed", "product_deprecated",
  "limits_reduced", "new_free_tier",
]);

export interface ChangeContext {
  advisory: PublishedDealChange[];
  summary: PersonalizedChanges["summary"];
}

export function changeContext(
  matched: readonly Pick<DealChange, "vendor" | "date" | "change_type">[],
  since?: string,
  changeType?: string
): ChangeContext {
  const allResult = getDealChanges(since ?? servedWindowOpens(), changeType);

  const matchedKeys = new Set(matched.map((c) => `${c.vendor}|${c.date}|${c.change_type}`));

  const advisory = allResult.changes
    .filter((c) => c.impact === "high" && HIGH_IMPACT_CHANGE_TYPES.has(c.change_type))
    .filter((c) => !matchedKeys.has(`${c.vendor}|${c.date}|${c.change_type}`))
    .slice(0, 3);

  const ecosystemHighImpact = allResult.changes.filter(
    (c) => c.impact === "high"
  ).length;

  const now = Date.now();
  const sinceDay = sinceFilterDay(since);
  const sinceDate = sinceDay ? new Date(sinceDay) : new Date(now - DEFAULT_CHANGE_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const periodDays = Math.max(1, Math.ceil((now - sinceDate.getTime()) / (24 * 60 * 60 * 1000)));

  return {
    advisory,
    summary: {
      stack_changes_count: matched.length,
      ecosystem_high_impact_count: ecosystemHighImpact,
      period_days: periodDays,
    },
  };
}

export function getPersonalizedChanges(
  since?: string,
  changeType?: string,
  vendor?: string,
  vendors?: string,
  categories?: string,
  audience: ChangeRecordAudience = {}
): PersonalizedChanges {
  const stackResult = getDealChanges(since, changeType, vendor, vendors, categories, audience);
  const context = changeContext(stackResult.changes, since, changeType);

  return {
    your_stack_changes: stackResult.changes,
    advisory: context.advisory,
    retracted_excluded: stackResult.retracted_excluded,
    index_housekeeping_excluded: stackResult.index_housekeeping_excluded,
    date_window: stackResult.date_window,
    name_match: stackResult.name_match,
    summary: context.summary,
  };
}

export type VendorMatch =
  | { type: "exact"; offer: Offer }
  | { type: "inferred"; offer: Offer }
  | { type: "none"; suggestions: string[] };

export interface VendorMatchNotice {
  requested: string;
  matched: string;
  type: "exact" | "inferred";
}

const MAX_SUGGESTIONS = 5;

export function vendorMatchNotice(requested: string, match: VendorMatch): VendorMatchNotice | null {
  if (match.type === "none") return null;
  return { requested, matched: match.offer.vendor, type: match.type };
}

export function answeredAboutAnotherNameSentence(notice: VendorMatchNotice): string {
  return `We have no record under "${notice.requested}", so this answer is about ${notice.matched}.`;
}

export function findVendor(offers: Offer[], name: string): VendorMatch {
  const lower = name.toLowerCase();
  const exact = offers.find((o) => o.vendor.toLowerCase() === lower);
  if (exact) return { type: "exact", offer: exact };

  const asked = toSlug(name);
  if (!asked) return { type: "none", suggestions: [] };

  const namedWithQualifiers = offers.filter((o) => isSubSlug(toSlug(o.vendor), asked));
  if (namedWithQualifiers.length === 1) return { type: "inferred", offer: namedWithQualifiers[0] };

  const longerNamesContainingIt = offers.filter((o) => isSubSlug(asked, toSlug(o.vendor)));
  const suggestions = [...new Set([...namedWithQualifiers, ...longerNamesContainingIt].map((o) => o.vendor))];
  return { type: "none", suggestions: suggestions.slice(0, MAX_SUGGESTIONS) };
}

export interface ComparisonResult {
  vendor_a: Offer & { deal_changes: DealChange[]; terms_superseded: SupersededTermsRecord | null };
  vendor_b: Offer & { deal_changes: DealChange[]; terms_superseded: SupersededTermsRecord | null };
  vendor_a_match: VendorMatchNotice;
  vendor_b_match: VendorMatchNotice;
  shared_categories: boolean;
  category_overlap: string[];
}

export interface VendorRiskResult {
  vendor: string;
  vendor_match: VendorMatchNotice;
  category: string;
  verified_date: string;
  last_read_date: string;
  risk_level: "stable" | "caution" | "risky" | null;
  risk_cause: RiskCause | null;
  rating_withheld: RatingWithheld | null;
  link_unreachable: LinkUnreachable | null;
  source_check: SourceCheck | null;
  gate: Gate | null;
  free_tier_longevity_days: number | null;
  changes: DealChange[];
  alternatives: Array<{ vendor: string; category: string; tier: string; risk_level: "stable" | "caution" | "risky" | null; risk_cause: RiskCause | null; rating_withheld: RatingWithheld | null; link_unreachable: LinkUnreachable | null; gate: Gate | null; demerits: Array<{ code: string; points: number; reason: string }> }>;
  tie_break: TieBreak;
  summary: string;
}

export const VERDICT_WINDOW_DAYS = 180;

export const RECENT_CHANGE_WINDOW_DAYS = 90;

export function recentChangeWindowOpens(now: Date = new Date()): string {
  return new Date(now.getTime() - RECENT_CHANGE_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function vendorsWithAChangeDatedFrom(day: string): Set<string> {
  return new Set(
    changesTheVendorMade(loadDealChanges())
      .filter(change => change.date >= day)
      .map(change => change.vendor.toLowerCase()),
  );
}

export function stablePicksAmong<T extends Pick<EnrichedOffer, "vendor" | "risk_level">>(offers: T[], now: Date = new Date()): T[] {
  const filedSinceTheWindowOpened = vendorsWithAChangeDatedFrom(recentChangeWindowOpens(now));
  return offers.filter(offer => offer.risk_level === "stable" && !filedSinceTheWindowOpened.has(offer.vendor.toLowerCase()));
}

export const A_DEMOTION_IN_FORCE_RULE =
  `A vendor is named here for as long as a demotion is in force against it: a one-off pricing event, recorded against a source we cite, whose date falls in the last ${VERDICT_WINDOW_DAYS} days — or a standing condition, also cited, such as a product retired or a free tier withdrawn and not restored, which does not expire with time. A demotion can lift with nothing about the vendor having changed, and that happens on the day the vendor's newest qualifying event passes ${VERDICT_WINDOW_DAYS} days.`;

export const NO_DEMOTION_IN_FORCE_RULE =
  `A vendor is named here for as long as no demotion is in force against it and we hold no change record for it dated in the last ${RECENT_CHANGE_WINDOW_DAYS} days — any record, including ones the timeline above does not count. A vendor can join this section on a day we recorded nothing about it, when the later of those two clocks runs out: ${RECENT_CHANGE_WINDOW_DAYS} days after its newest record, or the day the demotion against it lapses. It leaves on the day we file a new record, or the day we can no longer vouch for the terms we list.`;

export const VOLATILE_WHILE_A_DEMOTION_COUNTS_RULE =
  `Counting only changes we cite a source for, where a restriction the vendor later lifted counts for nothing and a free tier the vendor removed and later restored counts as one negative change: two or more negative changes hold a vendor here while at least one of them still carries a demotion — a one-off pricing event whose date falls in the last ${VERDICT_WINDOW_DAYS} days, or a standing condition that does not expire with time. A vendor whose newest such event passes ${VERDICT_WINDOW_DAYS} days moves to Watch below on that day, with nothing about the vendor having changed. A vendor whose free tier was removed and not restored, whose open-source version was killed, or whose product was retired stays here whatever the date.`;

export const WATCH_RECEIVES_FROM_VOLATILE_RULE =
  `This section also receives vendors from Volatile above: a vendor arrives here on the day its newest qualifying pricing event passes ${VERDICT_WINDOW_DAYS} days and stops counting against it, without our having recorded anything new.`;

export const A_VERDICT_LAPSES_RULE =
  `A verdict here is not a fixed property of the vendor. A one-off pricing event demotes a vendor while its recorded date falls in the last ${VERDICT_WINDOW_DAYS} days and then lapses on its own, with nothing about the vendor having changed; a standing condition — a free tier withdrawn and not restored, a product retired — does not lapse with time.`;

export const A_BADGE_STATES_THE_RECORD_IT_RESTS_ON =
  "A badge carrying a date states the record it rests on; a badge with no date rests on no record in force.";

export const A_VERDICT_ROLLS_NOTICE = `${A_VERDICT_LAPSES_RULE} ${A_BADGE_STATES_THE_RECORD_IT_RESTS_ON}`;

export const A_WITHHELD_RATING_DOES_NOT_LAPSE =
  "We withhold a rating because of what our own evidence does not show, so it stays withheld until a source, a retraction or a corrected record clears it. It does not expire on a clock.";

export const A_COMPLETE_LOG_NOTICE =
  "Every record we hold is listed here, newest first. A record is never removed from this list, so a vendor named here stays named here whatever its verdict does afterwards.";

export const CONFIRMATION_WINDOW_DAYS = 90;

export const WHAT_A_CONFIRMATION_IS =
  "An entry counts as confirmed when we can source the terms we publish on it to a read that confirmed them. The catalogue date beside an entry records when the entry was last written, and is not a confirmation.";

export const HOW_THE_CATALOGUE_IS_MAINTAINED =
  `Entries are re-read on a schedule and every attempt is recorded, whether or not it confirmed anything. ${WHAT_A_CONFIRMATION_IS}`;

export interface ConfirmationCoverage {
  offers: number;
  confirmed_within_90_days: number;
  freshness_score: number;
}

export function confirmationCoverage(
  offers: Offer[] = loadOffers(),
  now: Date = new Date(),
): ConfirmationCoverage {
  const dayMs = 24 * 60 * 60 * 1000;
  const nowMs = now.getTime();
  const confirmed = offers.filter((offer) => {
    const on = confirmationDate(offer);
    return on !== null && Math.floor((nowMs - new Date(on).getTime()) / dayMs) <= CONFIRMATION_WINDOW_DAYS;
  }).length;
  return {
    offers: offers.length,
    confirmed_within_90_days: confirmed,
    freshness_score: offers.length > 0 ? Math.round((confirmed / offers.length) * 100) : 0,
  };
}

export function confirmationCoverageSentence(coverage: ConfirmationCoverage, listing = ""): string {
  const confirmed = coverage.confirmed_within_90_days;
  const held = coverage.offers;
  const entries = held === 1 ? "entry" : "entries";
  const carries = confirmed === 1 ? "carries" : "carry";
  const counted = listing ? `${listing} ${entries}` : entries;
  return `Of the ${held.toLocaleString("en-US")} ${counted} we hold, ${confirmed.toLocaleString("en-US")} ${carries} terms a read confirmed in the last ${CONFIRMATION_WINDOW_DAYS} days.`;
}

export const NOTHING_CONTRADICTS_OUR_TERMS_FOR = "Nothing on record contradicts our terms for";

export const THE_DATES_WE_HOLD = "the read and catalogue dates we hold";

export const CHANGE_IS_AN_EVENT = new Set<DealChange["change_type"]>([
  "pricing_restructured",
  "limits_reduced",
  "pricing_model_change",
]);

export const CHANGE_IS_A_CONDITION = new Set<DealChange["change_type"]>([
  "free_tier_removed",
  "open_source_killed",
  "restriction",
  "product_deprecated",
]);

export function changeTypesThatCanDemote(): Set<DealChange["change_type"]> {
  const types = Object.entries(RISK_DEMOTION)
    .filter(([, level]) => level !== null)
    .map(([type]) => type as DealChange["change_type"]);
  return new Set([...types, PRODUCT_DEPRECATED as DealChange["change_type"]]);
}

export function demotionCanLapse(changeType: string): boolean {
  return CHANGE_IS_AN_EVENT.has(changeType as DealChange["change_type"]);
}

export function verdictHasLapsed(
  change: Pick<DealChange, "change_type" | "date"> & Partial<Pick<DealChange, "shutdown_window">>,
  nowMs: number = Date.now(),
): boolean {
  if (!demotionCanLapse(change.change_type) || statedShutdownWindowOf(change)) return false;
  return !insideTheVerdictWindow(change.date, nowMs);
}

function insideTheVerdictWindow(date: string, nowMs: number): boolean {
  const windowOpens = new Date(nowMs - VERDICT_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  return date >= windowOpens;
}

export function demotionInForce(
  change: Pick<DealChange, "change_type" | "vendor" | "summary" | "date"> & CitableChange & { resolution?: DealChange["resolution"]; shutdown_window?: DealChange["shutdown_window"] },
  nowMs: number = Date.now(),
): "risky" | "caution" | null {
  return verdictHasLapsed(change, nowMs) ? null : demotionForChange(change);
}

export function demotionLapsesOn(date: string): string {
  const lapses = Date.parse(`${date}T00:00:00Z`) + (VERDICT_WINDOW_DAYS + 1) * 24 * 60 * 60 * 1000;
  return new Date(lapses).toISOString().slice(0, 10);
}

export function lapsingDemotionStated(
  cause: DatedChange & { change_type: string; resolution?: DealChange["resolution"] },
  vendorChanges: readonly EndingCandidate[] = [],
): string {
  if (statedShutdownWindowOf(cause) && demotionCanLapse(cause.change_type)) {
    return `${A_VERDICT_LAPSES_RULE} This one rests on a record ${changeEntryDateLabel(cause)}; without a day, its lapse date cannot be calculated.`;
  }
  return demotionCanLapse(cause.change_type) || freeTierRestoredOn(cause, vendorChanges) !== null
    ? `${A_VERDICT_LAPSES_RULE} This one rests on a record ${changeEntryDateLabel(cause)}, so it lapses on ${demotionLapsesOn(cause.date)} unless we record something new first.`
    : `${A_VERDICT_LAPSES_RULE} This one rests on a standing condition, so it does not lapse.`;
}

const RISK_RANK: Record<"stable" | "caution" | "risky", number> = { stable: 0, caution: 1, risky: 2 };

export interface VendorRiskAssessment {
  level: "stable" | "caution" | "risky";
  cause: DealChange | null;
  rating_withheld: RatingWithheld | null;
}

export function withheldRecordCounts<T extends RateableChange & EndingCandidate>(
  vendorChanges: readonly T[],
  nowMs: number = Date.now(),
): WithheldRecordCounts {
  const counts: WithheldRecordCounts = { unsourced: 0, unconfirmed: 0 };
  for (const change of vendorChanges) {
    const withheld = demotionWithheldAmong(change, vendorChanges, nowMs);
    if (withheld?.reason === "no_source") counts.unsourced += 1;
    if (withheld?.reason === "unconfirmed") counts.unconfirmed += 1;
  }
  return counts;
}

function mostSevereWithholding(
  unsourced: "caution" | "risky" | null,
  unconfirmed: "caution" | "risky" | null,
): RatingWithheldReason | null {
  if (unconfirmed === null) return unsourced === null ? null : "no_source";
  if (unsourced === null) return "unconfirmed";
  return RISK_RANK[unsourced] > RISK_RANK[unconfirmed] ? "no_source" : "unconfirmed";
}

export function vendorRiskAssessment(vendorChanges: DealChange[], nowMs: number = Date.now()): VendorRiskAssessment {
  const twelveMonthsAgo = new Date(nowMs - 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const atTwelveMonths = (demotion: "risky" | "caution", date: string) =>
    demotion === "risky" && date < twelveMonthsAgo ? "caution" : demotion;

  let best: { level: "caution" | "risky"; cause: DealChange } | null = null;
  const withheldAt: Record<RatingWithheldReason, { level: "caution" | "risky"; cause: DealChange } | null> = {
    no_source: null,
    unconfirmed: null,
  };
  const better = (
    held: { level: "caution" | "risky"; cause: DealChange } | null,
    level: "caution" | "risky",
    cause: DealChange,
  ) => !held || RISK_RANK[level] > RISK_RANK[held.level] || (level === held.level && cause.date > held.cause.date);

  for (const c of vendorChanges) {
    const demotion = demotionInForceAmong(c, vendorChanges, nowMs);
    if (demotion) {
      const level = statedShutdownWindowOf(c) ? demotion : atTwelveMonths(demotion, c.date);
      if (better(best, level, c)) best = { level, cause: c };
      continue;
    }
    const withheld = demotionWithheldAmong(c, vendorChanges, nowMs);
    if (!withheld) continue;
    const level = statedShutdownWindowOf(c) ? withheld.level : atTwelveMonths(withheld.level, c.date);
    if (better(withheldAt[withheld.reason], level, c)) withheldAt[withheld.reason] = { level, cause: c };
  }

  if (best) return { level: best.level, cause: best.cause, rating_withheld: null };
  const reason = mostSevereWithholding(withheldAt.no_source?.level ?? null, withheldAt.unconfirmed?.level ?? null);
  if (reason) {
    return {
      level: "stable",
      cause: null,
      rating_withheld: {
        reason,
        records: vendorChanges.filter(c => demotionWithheldAmong(c, vendorChanges, nowMs) !== null).length,
      },
    };
  }
  return { level: "stable", cause: null, rating_withheld: null };
}

export function riskCauseOf(cause: DealChange | null | undefined): RiskCause | null {
  if (!cause) return null;
  return {
    vendor: cause.vendor,
    date: cause.date,
    ...(cause.shutdown_window ? { shutdown_window: cause.shutdown_window } : {}),
    date_source: cause.date_source,
    recorded_date: cause.recorded_date,
    change_type: cause.change_type,
    summary: cause.summary,
    source_url: cause.source_url?.trim() ? cause.source_url.trim() : null,
    current_state: cause.current_state,
    resolution: cause.resolution ?? null,
    ...(cause.archive_check ? { archive_check: cause.archive_check } : {}),
  };
}

export interface PublishedRisk {
  risk_level: "stable" | "caution" | "risky" | null;
  history_level: "stable" | "caution" | "risky";
  risk_cause: RiskCause | null;
  cause: DealChange | null;
  rating_withheld: RatingWithheld | null;
  withheld_records: WithheldRecordCounts;
  link_unreachable: LinkUnreachable | null;
  source_check: SourceCheck | null;
  gate: Gate | null;
  refused_read: RefusedReadWeHold | null;
  stability: StabilityClass | null;
  stability_withheld_because: string | null;
}

export function changesRatingTheListedTier(
  offer: Pick<Offer, "vendor" | "tier">,
  vendorChanges: DealChange[],
): DealChange[] {
  return vendorChanges.filter((change) => changeRatesTheListedTier(change, offer));
}

export function publishedRisk(
  offer: Offer,
  vendorChanges: DealChange[],
  servedOn: string = utcDate(),
  nowMs: number = Date.now(),
): PublishedRisk {
  const grading = changesRatingTheListedTier(offer, vendorChanges);
  const assessment = vendorRiskAssessment(grading, nowMs);
  const link_unreachable = unreachableNoticeForUrl(offer.url, nowMs);
  const gate = gateFor(offer, servedOn, vendorChanges);
  const refused_read = refusedReadWithholdingStability({
    historyLevel: assessment.level,
    publishedChanges: publishedChangeCount(offer.vendor),
    termsConfirmedOn: offer.verifiedDate,
    lastReadOn: lastReadDate(offer),
    refusals: refusalsForVendor(offer.vendor),
  });
  const withheld =
    gate !== null ||
    assessment.rating_withheld !== null ||
    refused_read !== null ||
    (cannotVouchForLevel(offer, link_unreachable) && assessment.level === "stable");
  const withholding: StabilityWithholding = {
    link_unreachable,
    refused_read,
    rating_withheld: assessment.rating_withheld,
    source_check: offer.source_check ?? null,
    gate,
  };
  const classified = classifyStability(grading, nowMs);
  const stability = withheldStability(withholding, classified, grading);
  return {
    risk_level: withheld ? null : assessment.level,
    history_level: assessment.level,
    risk_cause: riskCauseOf(assessment.cause),
    cause: assessment.cause,
    rating_withheld: assessment.rating_withheld,
    withheld_records: withheldRecordCounts(grading, nowMs),
    link_unreachable,
    source_check: offer.source_check ?? null,
    gate,
    refused_read,
    stability,
    stability_withheld_because: stability === null ? stabilityWithholdingReason(withholding, grading) : null,
  };
}

export function vendorNotIndexedSentence(vendor: string): string {
  return `${vendor} is not in our index, so we hold no record to rate.`;
}

export function levelWithheldStatement(vendor: string, risk: PublishedRisk): string | null {
  if (risk.risk_level !== null) return null;
  if (risk.gate) return gateRiskSummary(risk.gate);
  if (risk.rating_withheld) return ratingWithheldSentence(vendor, risk.withheld_records);
  const reason = levelWithheldReason({ source_check: risk.source_check ?? undefined }, risk.link_unreachable);
  if (!reason) {
    return risk.refused_read ? refusedReadSentence(vendor, risk.refused_read) : null;
  }
  const since = levelWithheldSince({ source_check: risk.source_check ?? undefined }, risk.link_unreachable);
  return withheldLevelSentence(reason, vendor, since);
}

export function levelWithheldForARefusedRead(risk: PublishedRisk): boolean {
  if (risk.risk_level !== null || risk.gate || risk.rating_withheld || !risk.refused_read) return false;
  return !levelWithheldReason({ source_check: risk.source_check ?? undefined }, risk.link_unreachable);
}

export function checkVendorRisk(
  vendorName: string
): { result: VendorRiskResult } | { error: string; suggestions?: string[] } {
  const offers = loadOffers();
  const match = findVendor(offers, vendorName);

  if (match.type === "none") {
    return {
      error: `Vendor "${vendorName}" not found.${match.suggestions.length > 0 ? ` Did you mean: ${match.suggestions.join(", ")}?` : ""}`,
      ...(match.suggestions.length > 0 ? { suggestions: match.suggestions } : {}),
    };
  }

  const offer = match.offer;
  const matchNotice = vendorMatchNotice(vendorName, match)!;
  const allChanges = loadDealChanges();
  const vendorChanges = allChanges
    .filter((c) => c.vendor.toLowerCase() === offer.vendor.toLowerCase())
    .sort((a, b) => b.date.localeCompare(a.date));

  const published = publishedRisk(offer, vendorChanges);
  const supersededRefusal = refusedReadTheConfirmationSupersedes(
    refusalsForVendor(offer.vendor),
    offer.verifiedDate,
  );
  const gate = published.gate;
  const assessment = vendorRiskAssessment(changesRatingTheListedTier(offer, vendorChanges));
  const linkUnreachable = published.link_unreachable;
  const riskLevel = assessment.level;

  const longevityStart = freeTierLongevityStart(vendorChanges, new Date(offer.verifiedDate), utcDate());
  const longevityDays = Math.floor((Date.now() - longevityStart.getTime()) / (24 * 60 * 60 * 1000));

  const alternativesRanking = rankForListing(
    substitutesFor(offers, offer),
    { queryKey: `vendor-risk-alternatives:${offer.vendor}`, changes: allChanges },
  );
  const alternatives = alternativesRanking.entries.map((e) => ({
    vendor: e.offer.vendor,
    category: e.offer.category,
    tier: e.offer.tier,
    ...(() => {
      const alt = publishedRisk(e.offer, allChanges.filter((c) => c.vendor.toLowerCase() === e.offer.vendor.toLowerCase()));
      return {
        risk_level: alt.risk_level,
        risk_cause: alt.risk_cause,
        rating_withheld: alt.rating_withheld,
        link_unreachable: alt.link_unreachable,
        gate: alt.gate,
      };
    })(),
    demerits: e.demerits.map((d) => ({ code: d.code, points: d.points, reason: d.reason })),
  }));

  let summary: string;
  const cause = assessment.cause;
  const unreachableSince = linkUnreachable?.last_reachable ? LAST_RESOLVED(linkUnreachable.last_reachable) : "";
  const withheldReason = levelWithheldReason(offer, linkUnreachable);
  const withheldSince = levelWithheldSince(offer, linkUnreachable);
  const unreachableClause = linkUnreachable
    ? ` Its pricing page has not resolved for us${unreachableSince}, so we cannot confirm its current terms.`
    : "";
  if (gate) {
    const unreadCitation = withheldReason
      ? ` ${withheldLevelSentence(withheldReason, offer.vendor, withheldSince)}`
      : "";
    summary = `${gateRiskSummary(gate)}${unreadCitation}`;
  } else if ((riskLevel === "risky" || riskLevel === "caution") && cause) {
    summary = `${vendorHistorySentence(offer.vendor, riskLevel, cause)}${unreachableClause}`;
  } else if (assessment.rating_withheld) {
    summary = `${ratingWithheldSentence(offer.vendor, published.withheld_records)}${unreachableClause}`;
  } else if (withheldReason) {
    summary = `${withheldLevelSentence(withheldReason, offer.vendor, withheldSince)} Nothing we have read describes this offer. Treat that as a statement about our records, not as a stable pricing history.`;
  } else if (published.refused_read) {
    summary = `${refusedReadSentence(offer.vendor, published.refused_read)} We publish no change we refused to record, so we are not calling this a stable pricing history.`;
  } else if (supersededRefusal && vendorChanges.length === 0) {
    summary = supersededRefusalSentence(offer.vendor, supersededRefusal.refused_date, offer.verifiedDate);
  } else {
    summary = `${vendorHistorySentence(offer.vendor, "stable", cause)} Free tier verified for ${longevityDays} days.`;
  }
  if (!gate && !withheldReason && sourceStatesNoAmount(offer)) {
    summary = `${summary} ${amountUnstatedSentence(offer.vendor, restatedReadingDate(offer))}`;
  }
  if (matchNotice.type === "inferred") {
    summary = `${answeredAboutAnotherNameSentence(matchNotice)} ${summary}`;
  }

  return {
    result: {
      vendor: offer.vendor,
      vendor_match: matchNotice,
      category: offer.category,
      verified_date: offer.verifiedDate,
      last_read_date: lastReadDate(offer),
      risk_level: published.risk_level,
      risk_cause: riskCauseOf(cause),
      rating_withheld: published.rating_withheld,
      link_unreachable: linkUnreachable,
      source_check: published.source_check,
      gate,
      free_tier_longevity_days: gate && GATES_WITHOUT_A_LONGEVITY_REFERENT.has(gate.code) ? null : longevityDays,
      changes: vendorChanges.map(withDateMeaningDeclared),
      alternatives,
      tie_break: alternativesRanking.tie_break,
      summary,
    },
  };
}

const CORE_CATEGORIES = [
  "Databases", "Cloud Hosting", "Monitoring", "Logging", "CI/CD",
  "Auth", "Email", "Search", "Feature Flags",
];

export interface AuditServiceResult {
  vendor: string;
  status: "found" | "not_found";
  category?: string;
  tier?: string;
  risk_level?: "stable" | "caution" | "risky" | null;
  risk_cause?: RiskCause | null;
  rating_withheld?: RatingWithheld | null;
  link_unreachable?: LinkUnreachable | null;
  source_check?: SourceCheck | null;
  gate?: Gate | null;
  level_withheld_because?: string | null;
  recent_changes?: DealChange[];
  cheaper_alternative?: { vendor: string; tier: string; category: string };
  suggestions?: string[];
}

export interface AuditGap {
  category: string;
  recommendation: { vendor: string; tier: string; description: string; terms_superseded: SupersededTermsRecord | null; conditions?: ListingCondition[] };
}

export interface AuditResult {
  services_analyzed: number;
  risks_found: number;
  savings_opportunities: number;
  gaps: AuditGap[];
  services: AuditServiceResult[];
  recommendations: string[];
}

export function auditStack(serviceNames: string[]): AuditResult {
  const offers = loadOffers();
  const allChanges = loadDealChanges();
  const services: AuditServiceResult[] = [];
  const coveredCategories = new Set<string>();
  let risksFound = 0;
  let savingsOpportunities = 0;
  const recommendations: string[] = [];

  for (const name of serviceNames) {
    const match = findVendor(offers, name);

    if (match.type !== "exact") {
      const suggestions = match.type === "inferred" ? [match.offer.vendor] : match.suggestions;
      services.push({
        vendor: name,
        status: "not_found",
        ...(suggestions.length > 0 ? { suggestions } : {}),
      });
      continue;
    }

    const offer = match.offer;
    coveredCategories.add(offer.category);

    const vendorChanges = allChanges
      .filter((c) => c.vendor.toLowerCase() === offer.vendor.toLowerCase())
      .sort((a, b) => b.date.localeCompare(a.date));

    const published = publishedRisk(offer, vendorChanges);
    const riskLevel = published.risk_level;
    if (riskLevel === "risky" || riskLevel === "caution") risksFound++;

    let cheaperAlternative: AuditServiceResult["cheaper_alternative"];
    const sameCat = offers.filter(
      (o) => o.category === offer.category && o.vendor !== offer.vendor && o.tier.toLowerCase().includes("free")
    );
    const alt = sameCat.find((o) => {
      const oChanges = allChanges.filter((c) => c.vendor.toLowerCase() === o.vendor.toLowerCase());
      return publishedRisk(o, oChanges).risk_level === "stable";
    });
    if (alt) {
      cheaperAlternative = { vendor: alt.vendor, tier: alt.tier, category: alt.category };
      savingsOpportunities++;
    }

    const svc: AuditServiceResult = {
      vendor: offer.vendor,
      status: "found",
      category: offer.category,
      tier: offer.tier,
      risk_level: riskLevel,
      risk_cause: published.risk_cause,
      rating_withheld: published.rating_withheld,
      link_unreachable: published.link_unreachable,
      source_check: published.source_check,
      gate: published.gate,
      level_withheld_because: levelWithheldStatement(offer.vendor, published),
      ...(vendorChanges.length > 0 ? { recent_changes: vendorChanges } : {}),
      ...(cheaperAlternative ? { cheaper_alternative: cheaperAlternative } : {}),
    };

    if (riskLevel === "risky") {
      recommendations.push(`⚠️ ${offer.vendor} is high risk — consider switching to ${cheaperAlternative?.vendor || "an alternative"}.`);
    } else if (riskLevel === "caution") {
      recommendations.push(`Monitor ${offer.vendor} — recent pricing changes detected.`);
    }

    services.push(svc);
  }

  const gaps: AuditGap[] = [];
  for (const cat of CORE_CATEGORIES) {
    if (!coveredCategories.has(cat)) {
      const topFree = offers
        .filter((o) => o.category === cat && o.tier.toLowerCase().includes("free"))
        .slice(0, 1);
      if (topFree.length > 0) {
        gaps.push({
          category: cat,
          recommendation: {
            vendor: topFree[0].vendor,
            tier: topFree[0].tier,
            description: topFree[0].description,
            terms_superseded: supersededTermsRecordFor(topFree[0], loadDealChanges().filter((c) => c.vendor.toLowerCase() === topFree[0].vendor.toLowerCase())),
            ...conditionsField(topFree[0]),
          },
        });
      }
    }
  }

  if (gaps.length > 0) {
    recommendations.push(`Missing coverage in ${gaps.length} common categories: ${gaps.map((g) => g.category).join(", ")}.`);
  }

  return {
    services_analyzed: serviceNames.length,
    risks_found: risksFound,
    savings_opportunities: savingsOpportunities,
    gaps,
    services,
    recommendations,
  };
}

export function compareServices(
  vendorA: string,
  vendorB: string
): { comparison: ComparisonResult } | { error: string; suggestions_a?: string[]; suggestions_b?: string[] } {
  const offers = loadOffers();

  const matchA = findVendor(offers, vendorA);
  const matchB = findVendor(offers, vendorB);

  if (matchA.type === "none" || matchB.type === "none") {
    const suggestionsA = matchA.type === "none" ? matchA.suggestions : [];
    const suggestionsB = matchB.type === "none" ? matchB.suggestions : [];
    return {
      error: [
        matchA.type === "none" ? `Vendor "${vendorA}" not found.${suggestionsA.length > 0 ? ` Did you mean: ${suggestionsA.join(", ")}?` : ""}` : null,
        matchB.type === "none" ? `Vendor "${vendorB}" not found.${suggestionsB.length > 0 ? ` Did you mean: ${suggestionsB.join(", ")}?` : ""}` : null,
      ].filter(Boolean).join(" "),
      ...(suggestionsA.length > 0 ? { suggestions_a: suggestionsA } : {}),
      ...(suggestionsB.length > 0 ? { suggestions_b: suggestionsB } : {}),
    };
  }

  const offerA = matchA.offer;
  const offerB = matchB.offer;
  const changes = loadDealChanges();
  const changesA = changes.filter((c) => c.vendor.toLowerCase() === offerA.vendor.toLowerCase());
  const changesB = changes.filter((c) => c.vendor.toLowerCase() === offerB.vendor.toLowerCase());

  const sharedCategories = offerA.category === offerB.category;
  const categoryOverlap = sharedCategories ? [offerA.category] : [];

  return {
    comparison: {
      vendor_a: stripReferrerValue({ ...offerA, last_read_date: lastReadDate(offerA), terms_superseded: supersededTermsRecordFor(offerA, changesA), deal_changes: changesA.map(withDateMeaningDeclared) }),
      vendor_b: stripReferrerValue({ ...offerB, last_read_date: lastReadDate(offerB), terms_superseded: supersededTermsRecordFor(offerB, changesB), deal_changes: changesB.map(withDateMeaningDeclared) }),
      vendor_a_match: vendorMatchNotice(vendorA, matchA)!,
      vendor_b_match: vendorMatchNotice(vendorB, matchB)!,
      shared_categories: sharedCategories,
      category_overlap: categoryOverlap,
    },
  };
}

export function getNewestDeals(params: {
  since?: string;
  limit?: number;
  category?: string;
}): { deals: Array<WithTermsSuperseded<Offer> & { days_since_update: number; gate: Gate | null }>; total: number } {
  const now = new Date();
  const defaultSince = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
  const sinceDate = sinceFilterDay(params.since) || defaultSince;
  const limit = Math.min(Math.max(params.limit ?? 20, 1), 50);

  let results = loadOffers().filter((o) => o.verifiedDate >= sinceDate);

  if (params.category) {
    const lowerCat = resolveCategoryName(params.category).toLowerCase();
    results = results.filter((o) => o.category.toLowerCase() === lowerCat);
  }

  results.sort((a, b) => b.verifiedDate.localeCompare(a.verifiedDate));

  const deals = results.slice(0, limit).map((o) => publishedOffer({
    ...o,
    days_since_update: Math.floor(
      (now.getTime() - new Date(o.verifiedDate).getTime()) / (24 * 60 * 60 * 1000)
    ),
    gate: gateForOffer(o),
  }));

  return { deals, total: deals.length };
}

export function getExpiringDeals(withinDays: number = 30): { deals: Array<WithTermsSuperseded<Offer> & { days_until_expiry: number }>, total: number } {
  const offers = loadOffers();
  const now = new Date();
  const cutoff = new Date(now.getTime() + withinDays * 24 * 60 * 60 * 1000);

  const expiring = offers
    .filter((o) => {
      if (!o.expires_date) return false;
      const expires = new Date(o.expires_date);
      return expires >= now && expires <= cutoff;
    })
    .map((o) => publishedOffer({
      ...o,
      days_until_expiry: Math.ceil((new Date(o.expires_date!).getTime() - now.getTime()) / (24 * 60 * 60 * 1000)),
    }))
    .sort((a, b) => a.days_until_expiry - b.days_until_expiry);

  return { deals: expiring, total: expiring.length };
}

export interface FreshnessEntry {
  vendor: string;
  category: string;
  verifiedDate: string;
  last_read_date: string;
  confirmed_on: string | null;
  url: string;
  days_since_verified: number;
  days_since_read: number;
}

export interface FreshnessMetrics {
  total_offers: number;
  stamped_within_7_days: number;
  stamped_within_30_days: number;
  stamped_within_90_days: number;
  stamped_within_180_days: number;
  confirmed_within_7_days: number;
  confirmed_within_30_days: number;
  confirmed_within_90_days: number;
  confirmed_within_180_days: number;
  offers_holding_a_confirmation: number;
  oldest_confirmation_held: string | null;
  attempted_within_90_days: number;
  freshness_score: number;
  stamp_score: number;
  stalest_entries: FreshnessEntry[];
  freshest_entries: FreshnessEntry[];
  by_category: Array<{
    category: string;
    count: number;
    avg_days_since_verified: number;
    freshness_score: number;
    stamp_score: number;
    confirmed_within_90_days: number;
    stamped_within_90_days: number;
  }>;
  quarantine: QuarantineSummary;
  superseded_terms: SupersededTermsMeasure & WithheldTermsMeasure & RestatementCensus;
}

export function getFreshnessMetrics(): FreshnessMetrics {
  const offers = loadOffers();
  const changes = loadDealChanges();
  const byVendor = changesByVendor();
  const now = new Date();
  const nowMs = now.getTime();
  const dayMs = 24 * 60 * 60 * 1000;

  const ageOf = (date: string) => Math.floor((nowMs - new Date(date).getTime()) / dayMs);

  const withAge = offers.map((o) => {
    const confirmed_on = confirmationDate(o);
    const attempted_on = lastAttemptDate(o);
    return {
      ...o,
      days_since_verified: ageOf(o.verifiedDate),
      confirmed_on,
      days_since_confirmed: confirmed_on ? ageOf(confirmed_on) : null,
      days_since_attempted: attempted_on ? ageOf(attempted_on) : null,
    };
  });

  const total = withAge.length;
  const rate = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);
  const stampedWithin = (days: number) => withAge.filter((o) => o.days_since_verified <= days).length;
  const confirmedWithin = (days: number) =>
    withAge.filter((o) => o.days_since_confirmed !== null && o.days_since_confirmed <= days).length;
  const attemptedWithin = (days: number) =>
    withAge.filter((o) => o.days_since_attempted !== null && o.days_since_attempted <= days).length;

  const confirmations = withAge.map((o) => o.confirmed_on).filter((d): d is string => Boolean(d)).sort();
  const stampedWithin90 = stampedWithin(90);
  const coverage = confirmationCoverage(offers, now);

  const sorted = [...withAge].sort((a, b) => b.days_since_verified - a.days_since_verified);
  const entryOf = (o: (typeof withAge)[number]): FreshnessEntry => {
    const last_read_date = lastReadDate(o);
    return {
      vendor: o.vendor, category: o.category, verifiedDate: o.verifiedDate, last_read_date, url: o.url,
      confirmed_on: o.confirmed_on,
      days_since_verified: o.days_since_verified, days_since_read: daysSince(last_read_date, now),
    };
  };
  const stalest = sorted.slice(0, 20).map(entryOf);
  const freshest = sorted.slice(-20).reverse().map(entryOf);

  const catMap = new Map<string, { count: number; totalDays: number; stamped90: number; confirmed90: number }>();
  for (const o of withAge) {
    const entry = catMap.get(o.category) ?? { count: 0, totalDays: 0, stamped90: 0, confirmed90: 0 };
    entry.count++;
    entry.totalDays += o.days_since_verified;
    if (o.days_since_verified <= 90) entry.stamped90++;
    if (o.days_since_confirmed !== null && o.days_since_confirmed <= 90) entry.confirmed90++;
    catMap.set(o.category, entry);
  }
  const byCategory = Array.from(catMap.entries())
    .map(([category, stats]) => ({
      category,
      count: stats.count,
      avg_days_since_verified: Math.round(stats.totalDays / stats.count),
      freshness_score: rate(stats.confirmed90, stats.count),
      stamp_score: rate(stats.stamped90, stats.count),
      confirmed_within_90_days: stats.confirmed90,
      stamped_within_90_days: stats.stamped90,
    }))
    .sort((a, b) => b.freshness_score - a.freshness_score);

  return {
    total_offers: total,
    stamped_within_7_days: stampedWithin(7),
    stamped_within_30_days: stampedWithin(30),
    stamped_within_90_days: stampedWithin90,
    stamped_within_180_days: stampedWithin(180),
    confirmed_within_7_days: confirmedWithin(7),
    confirmed_within_30_days: confirmedWithin(30),
    confirmed_within_90_days: coverage.confirmed_within_90_days,
    confirmed_within_180_days: confirmedWithin(180),
    offers_holding_a_confirmation: confirmations.length,
    oldest_confirmation_held: confirmations[0] ?? null,
    attempted_within_90_days: attemptedWithin(90),
    freshness_score: coverage.freshness_score,
    stamp_score: rate(stampedWithin90, total),
    stalest_entries: stalest,
    freshest_entries: freshest,
    by_category: byCategory,
    quarantine: quarantineSummary(),
    superseded_terms: {
      ...supersededTermsMeasure(offers, changes),
      ...withheldTermsMeasure(
        restatementRulings(offers, (offer) => byVendor.get(offer.vendor.toLowerCase()) ?? [], utcDate(now)),
      ),
      ...restatementCensus(offers),
    },
  };
}

export function getWeeklyDigest(): {
  week: string;
  date_range: string;
  deal_changes: Array<DealChange & { date_meaning: DateMeaning; ends_a_free_tier: boolean }>;
  discovered_changes: Array<DealChange & { date_meaning: DateMeaning; ends_a_free_tier: boolean }>;
  discovery_note: string;
  new_offers: { vendor: string; category: string; description: string; conditions?: ListingCondition[]; terms_superseded: SupersededTermsRecord | null }[];
  upcoming_deadlines: { vendor: string; date: string; change_type: string; summary: string }[];
  summary: string;
} {
  const now = new Date();
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  const today = fmt(now);

  const allDealChanges = changesTheVendorMade(trackedChanges(loadDealChanges()))
    .filter(c => !statedShutdownWindowOf(c));
  const weekWindow = isoWeekWindow(now);
  const week = `${weekWindow.start} to ${weekWindow.end}`;
  const inWeek = changesInWindow(allDealChanges, weekWindow);
  const weekSoFar: DateWindow = { start: weekWindow.start, end: today };

  const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const usedFallback = changesInWindow(allDealChanges, weekSoFar).dated.length < 3;
  const changeWindow: DateWindow = usedFallback
    ? { start: thirtyDaysAgo, end: today }
    : weekSoFar;
  const changes = [...changesInWindow(allDealChanges, changeWindow).dated].sort((a, b) =>
    b.date.localeCompare(a.date)
  );
  const discovered = [...inWeek.discovered].sort((a, b) => b.date.localeCompare(a.date));
  const discoveryNote = discovered.length > 0 ? coveringBracketedChanges(discoveryBatchNote(discovered.length, "this week"), discovered) : "";

  const newOffers = getNewOffers(7).offers.slice(0, 10).map((o) => ({
    vendor: o.vendor,
    category: o.category,
    description: o.description,
    ...conditionsField(o),
    terms_superseded: o.terms_superseded,
  }));

  const expiringDeadlines = getExpiringDeals(30).deals.map((d) => ({
    vendor: d.vendor,
    date: d.expires_date!,
    change_type: "deal_expiring",
    summary: `${d.vendor} deal expires`,
  }));

  const changeDeadlines = allDealChanges
    .filter((c) => isEventDated(c) && c.date >= today)
    .map((c) => ({
      vendor: c.vendor,
      date: c.date,
      change_type: c.change_type,
      summary: c.summary,
    }));

  const seen = new Set<string>();
  const orderedDeadlines = [...expiringDeadlines, ...changeDeadlines]
    .sort((a, b) => a.date.localeCompare(b.date))
    .filter((d) => {
      const key = JSON.stringify([d.vendor, d.date, d.change_type, d.summary]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  const deadlineWindowEnd = orderedDeadlines[24]?.date ?? orderedDeadlines.at(-1)?.date ?? "";
  const deadlines = orderedDeadlines.filter((d) => d.date <= deadlineWindowEnd);

  const parts: string[] = [];
  if (changes.length > 0) {
    const negative = changes.filter((c) => CHANGE_DIRECTION[c.change_type] === "negative");
    const positive = changes.filter((c) => CHANGE_DIRECTION[c.change_type] === "positive");
    parts.push(`${changes.length} pricing change${changes.length !== 1 ? "s" : ""} with a known effective date tracked${usedFallback ? " in the past 30 days" : " this week"}`);
    if (negative.length > 0) parts.push(`${negative.length} negative (${negative.map((c) => c.vendor).join(", ")})`);
    if (positive.length > 0) parts.push(`${positive.length} positive (${positive.map((c) => c.vendor).join(", ")})`);
  } else {
    parts.push("No pricing change with a known effective date this week");
  }
  if (discoveryNote) parts.push(discoveryNote.replace(/\.$/, ""));
  if (newOffers.length > 0) parts.push(`${newOffers.length} new offer${newOffers.length !== 1 ? "s" : ""} added`);
  if (deadlines.length > 0) parts.push(`${deadlines.length} upcoming deadline${deadlines.length !== 1 ? "s" : ""} through ${deadlines[deadlines.length - 1].date}`);
  const summary = parts.join(". ") + ".";

  return {
    week,
    date_range: `${changeWindow.start} to ${changeWindow.end}`,
    deal_changes: changes.map(withDateMeaningDeclared).map(withListingEffectDeclared),
    discovered_changes: discovered.map(withDateMeaningDeclared).map(withListingEffectDeclared),
    discovery_note: discoveryNote,
    new_offers: newOffers,
    upcoming_deadlines: deadlines,
    summary,
  };
}

const IMPACT_SCORE: Record<string, number> = {
  free_tier_removed: 100,
  open_source_killed: 90,
  new_free_tier: 80,
  product_deprecated: 70,
  limits_reduced: 60,
  pricing_restructured: 50,
  limits_increased: 40,
  restriction: 35,
  pricing_model_change: 30,
  startup_program_expanded: 25,
  new_tier: 20,
  pricing_postponed: 10,
};

function scoreChange(c: DealChange): number {
  const typeScore = IMPACT_SCORE[c.change_type] ?? 10;
  const impactMultiplier = c.impact === "high" ? 3 : c.impact === "medium" ? 2 : 1;
  return typeScore * impactMultiplier;
}

export interface FormattedWeeklyDigest {
  week_of: string;
  week_ending: string;
  total_changes: number;
  changes_in_week: number;
  discovered_in_week: number;
  announced_in_week?: number;
  announced_changes?: DealChange[];
  announcement_note?: string;
  summary: {
    free_tiers_removed: number;
    new_free_tiers: number;
    limits_reduced: number;
    limits_increased: number;
    products_deprecated: number;
    pricing_restructured: number;
  };
  headline: string;
  top_changes: DealChange[];
  discovered_changes: DealChange[];
  discovery_note: string;
  digest_markdown: string;
  digest_html: string;
}

export function getFormattedWeeklyDigest(weeksAgo: number = 0, limit: number = 20): FormattedWeeklyDigest {
  const allChanges = trackedChanges(loadDealChanges());
  const now = new Date();
  const targetDate = new Date(now.getTime() - weeksAgo * 7 * 86400000);

  const week = isoWeekWindow(targetDate);
  const weekStartStr = week.start;
  const weekEndStr = week.end!;

  const vendorChanges = changesTheVendorMade(allChanges);
  const announced = announcementsInWeek(vendorChanges, week);
  const announcementNote = announced.length ? weeklyAnnouncementNote(announced.length) : "";
  const { dated: weekChanges, discovered: weekDiscovered } = changesInWindow(vendorChanges.filter(c => !statedShutdownWindowOf(c)), week);
  const sorted = [...weekChanges].sort((a, b) => scoreChange(b) - scoreChange(a));
  const topChanges = sorted.slice(0, limit);
  const discoveredChanges = [...weekDiscovered].sort((a, b) => scoreChange(b) - scoreChange(a)).slice(0, limit);

  const summary = {
    free_tiers_removed: weekChanges.filter(c => c.change_type === "free_tier_removed").length,
    new_free_tiers: weekChanges.filter(c => c.change_type === "new_free_tier").length,
    limits_reduced: weekChanges.filter(c => c.change_type === "limits_reduced").length,
    limits_increased: weekChanges.filter(c => c.change_type === "limits_increased").length,
    products_deprecated: weekChanges.filter(c => c.change_type === "product_deprecated").length,
    pricing_restructured: weekChanges.filter(c => c.change_type === "pricing_restructured").length,
  };

  const dateLabel = weekRangeLabel(weekStartStr, weekEndStr);
  const discoveryNote = weekDiscovered.length > 0 ? coveringBracketedChanges(discoveryBatchNote(weekDiscovered.length, `during ${dateLabel}`), weekDiscovered) : "";

  const headlineParts: string[] = [];
  if (summary.free_tiers_removed > 0) headlineParts.push(`${summary.free_tiers_removed} free tier${summary.free_tiers_removed !== 1 ? "s" : ""} removed`);
  if (summary.new_free_tiers > 0) headlineParts.push(`${summary.new_free_tiers} new one${summary.new_free_tiers !== 1 ? "s" : ""} added`);
  if (summary.products_deprecated > 0) headlineParts.push(`${summary.products_deprecated} product${summary.products_deprecated !== 1 ? "s" : ""} deprecated`);
  if (summary.limits_reduced > 0) headlineParts.push(`${summary.limits_reduced} limit${summary.limits_reduced !== 1 ? "s" : ""} reduced`);
  if (summary.limits_increased > 0) headlineParts.push(`${summary.limits_increased} limit${summary.limits_increased !== 1 ? "s" : ""} increased`);
  if (summary.pricing_restructured > 0) headlineParts.push(`${summary.pricing_restructured} pricing restructure${summary.pricing_restructured !== 1 ? "s" : ""}`);
  const headline = headlineParts.length > 0
    ? `${headlineParts.join(", ")} across ${weekChanges.length} developer tool pricing change${weekChanges.length !== 1 ? "s" : ""}`
    : `${weekChanges.length} developer tool pricing change${weekChanges.length !== 1 ? "s" : ""} tracked this week`;

  const negativeTypes = NEGATIVE_STABILITY_TYPES;
  const positiveTypes = POSITIVE_STABILITY_TYPES;

  const losses = topChanges.filter(c => negativeTypes.has(c.change_type));
  const brightSpots = topChanges.filter(c => positiveTypes.has(c.change_type));
  const other = topChanges.filter(c => !negativeTypes.has(c.change_type) && !positiveTypes.has(c.change_type));

  function changeToMd(c: DealChange): string {
    return `- **${c.vendor}** (${c.category}): ${changeSummaryMarkdown(c)}`;
  }

  const mdSections: string[] = [];
  mdSections.push(`# This Week in Developer Pricing`);
  mdSections.push(`*${dateLabel}*`);
  mdSections.push(`> ${headline}`);
  if (announcementNote) mdSections.push(announcementNote);

  if (losses.length > 0) {
    mdSections.push(`## Biggest Losses`);
    mdSections.push(losses.map(changeToMd).join("\n"));
  }
  if (brightSpots.length > 0) {
    mdSections.push(`## Bright Spots`);
    mdSections.push(brightSpots.map(changeToMd).join("\n"));
  }
  if (other.length > 0) {
    mdSections.push(`## Other Notable Changes`);
    mdSections.push(other.map(changeToMd).join("\n"));
  }
  if (topChanges.length === 0) {
    mdSections.push(`No pricing changes tracked this week.`);
  }
  if (discoveredChanges.length > 0) {
    mdSections.push(`## ${firstReadHeading(weekDiscovered.length)}`);
    mdSections.push(discoveryNote);
    mdSections.push(discoveredChanges.map(changeToMd).join("\n"));
  }

  if (announced.length) {
    mdSections.push(`## ${weeklyAnnouncementHeading(announced.length)}`);
    mdSections.push(WEEKLY_ANNOUNCEMENTS_INTRO);
    mdSections.push(announced.map(c => `- ${announcementDateLabel(c)} · **${c.vendor}** (${c.category}): ${changeSummaryMarkdown(c)}`).join("\n"));
  }

  mdSections.push(`---`);
  mdSections.push(`[View all ${allChanges.length} changes](https://agentdeals.dev/changes) | Powered by [AgentDeals](https://agentdeals.dev)`);

  const digestMarkdown = mdSections.join("\n\n");

  function escHtml(s: string): string {
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function changeToHtml(c: DealChange): string {
    return `<li><strong>${escHtml(c.vendor)}</strong> (${escHtml(c.category)}): ${changeSummaryHtml(c, escHtml)}</li>`;
  }

  const htmlSections: string[] = [];
  htmlSections.push(`<h1>This Week in Developer Pricing</h1>`);
  htmlSections.push(`<p><em>${escHtml(dateLabel)}</em></p>`);
  htmlSections.push(`<blockquote><p>${escHtml(headline)}</p></blockquote>`);
  if (announcementNote) htmlSections.push(`<p>${escHtml(announcementNote)}</p>`);

  if (losses.length > 0) {
    htmlSections.push(`<h2>Biggest Losses</h2>`);
    htmlSections.push(`<ul>${losses.map(changeToHtml).join("")}</ul>`);
  }
  if (brightSpots.length > 0) {
    htmlSections.push(`<h2>Bright Spots</h2>`);
    htmlSections.push(`<ul>${brightSpots.map(changeToHtml).join("")}</ul>`);
  }
  if (other.length > 0) {
    htmlSections.push(`<h2>Other Notable Changes</h2>`);
    htmlSections.push(`<ul>${other.map(changeToHtml).join("")}</ul>`);
  }
  if (topChanges.length === 0) {
    htmlSections.push(`<p>No pricing changes tracked this week.</p>`);
  }
  if (discoveredChanges.length > 0) {
    htmlSections.push(`<h2>${escHtml(firstReadHeading(weekDiscovered.length))}</h2>`);
    htmlSections.push(`<p>${escHtml(discoveryNote)}</p>`);
    htmlSections.push(`<ul>${discoveredChanges.map(changeToHtml).join("")}</ul>`);
  }

  if (announced.length) {
    htmlSections.push(`<h2>${escHtml(weeklyAnnouncementHeading(announced.length))}</h2>`);
    htmlSections.push(`<p>${escHtml(WEEKLY_ANNOUNCEMENTS_INTRO)}</p>`);
    htmlSections.push(`<ul>${announced.map(c => `<li>${escHtml(announcementDateLabel(c))} · <strong>${escHtml(c.vendor)}</strong> (${escHtml(c.category)}): ${changeSummaryHtml(c, escHtml)}</li>`).join("")}</ul>`);
  }

  htmlSections.push(`<hr>`);
  htmlSections.push(`<p><a href="https://agentdeals.dev/changes">View all ${allChanges.length} changes</a> | Powered by <a href="https://agentdeals.dev">AgentDeals</a></p>`);

  const digestHtml = htmlSections.join("\n");

  return {
    week_of: weekStartStr,
    week_ending: weekEndStr,
    total_changes: allChanges.length,
    changes_in_week: weekChanges.length,
    discovered_in_week: weekDiscovered.length,
    ...(announced.length ? { announced_in_week: announced.length, announced_changes: announced, announcement_note: announcementNote } : {}),
    summary,
    headline,
    top_changes: topChanges,
    discovered_changes: discoveredChanges,
    discovery_note: discoveryNote,
    digest_markdown: digestMarkdown,
    digest_html: digestHtml,
  };
}

const VALID_REFERRAL_TYPES = new Set(["dual-sided", "referrer-only", "referee-only"]);
const VALID_REFERRAL_SOURCES = new Set(["curated", "sovrn", "agent-submitted"]);

export function validateReferral(referral: Referral, vendor: string): string[] {
  const errors: string[] = [];
  if (!referral.url || !/^https?:\/\/.+/.test(referral.url)) {
    errors.push(`${vendor}: referral.url must be a valid URL`);
  }
  if (!VALID_REFERRAL_TYPES.has(referral.type)) {
    errors.push(`${vendor}: referral.type must be one of: dual-sided, referrer-only, referee-only`);
  }
  if (!VALID_REFERRAL_SOURCES.has(referral.source)) {
    errors.push(`${vendor}: referral.source must be one of: curated, sovrn, agent-submitted`);
  }
  if ((referral.type === "dual-sided" || referral.type === "referee-only") && !referral.referee_value) {
    errors.push(`${vendor}: referral.referee_value is required for ${referral.type} type`);
  }
  if (!referral.verified_date || !/^\d{4}-\d{2}-\d{2}$/.test(referral.verified_date)) {
    errors.push(`${vendor}: referral.verified_date must be a valid ISO date (YYYY-MM-DD)`);
  } else {
    const verifiedMs = new Date(referral.verified_date).getTime();
    const ninetyDaysMs = 90 * 24 * 60 * 60 * 1000;
    if (Date.now() - verifiedMs > ninetyDaysMs) {
      errors.push(`${vendor}: referral.verified_date is older than 90 days`);
    }
  }
  return errors;
}

export function stripReferrerValue<T extends { referral?: Referral }>(offer: T): T {
  if (!offer.referral) return offer;
  const { referrer_value, ...publicReferral } = offer.referral;
  return { ...offer, referral: publicReferral as Referral };
}

export function getVendorReferral(vendorName: string): { vendor: string; referral: Omit<Referral, "referrer_value"> } | null {
  const offers = loadOffers();
  const lowerName = vendorName.toLowerCase();
  const match = offers.find(o => o.vendor.toLowerCase() === lowerName);
  if (!match || !match.referral) return null;
  if (isUrlSuspended(match.referral.url)) return null;
  const { referrer_value, ...publicReferral } = match.referral;
  return { vendor: match.vendor, referral: publicReferral };
}
