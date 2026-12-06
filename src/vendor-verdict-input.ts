import type { DealChange, Offer, RiskCause } from "./types.js";
import { A_VERDICT_LAPSES_RULE, changesByVendor, demotionCanLapse, demotionLapsesOn, enrichOffers, freeTierEndingRecord, freeTierRestoredOn, lapsingDemotionStated, publishedRisk, refusalsForVendor, riskCauseOf, changesRatingTheListedTier, withheldRecordCounts } from "./data.js";
import { changeEntryDateLabel } from "./change-dates.js";
import { statedShutdownWindowOf } from "./shutdown-date.js";

type EnrichedOfferRow = ReturnType<typeof enrichOffers>[number];
import { gateFor, utcDate, type Gate } from "./ranking.js";
import { offerEnded } from "./retirement.js";
import { changeCitesASource } from "./change-citation.js";
import { tierRecordsAFreeTier } from "./free-tier-record.js";
import { levelWithheldReason, levelWithheldSince, recordPublishesAQuantity, type LevelWithheldReason } from "./source-check.js";
import type { RefusedRead } from "./change-refusal.js";
import { restatedReadingDate } from "./read-date.js";
import { storedTermsAreSuperseded } from "./superseded-description.js";
import { changeKindNoun, demotionTheVerdictNames, endingStatedInPlaceOfARating, whyWeCannotConfirmTheseTerms, type UnconfirmedTerms, type VendorVerdictInput } from "./vendor-verdict.js";

export interface VendorVerdictContext {
  vendorOffers: Offer[];
  primary: Offer;
  enriched: EnrichedOfferRow;
  vendorChanges: DealChange[];
  gate: Gate | null;
  levelWithheld: LevelWithheldReason | null;
  unconfirmableSince: string;
  input: VendorVerdictInput;
}

export interface VendorVerdictEvidence {
  vendor: string;
  vendorOffers: Offer[];
  vendorChanges: DealChange[];
  refusedReads: readonly RefusedRead[];
  servedOn: string;
}

export function verdictLapseSentence(context: VendorVerdictContext): string | null {
  const cause = endingStatedInPlaceOfARating(context.input) ?? demotionTheVerdictNames(context.input);
  if (!cause) return null;
  const grading = changesRatingTheListedTier(context.primary, context.vendorChanges);
  if (!statedShutdownWindowOf(cause) && (demotionCanLapse(cause.change_type) || freeTierRestoredOn(cause, grading) !== null)) {
    const lapsesOn = demotionLapsesOn(cause.date);
    const remainingRisk = publishedRisk(context.primary, context.vendorChanges, lapsesOn, Date.parse(`${lapsesOn}T00:00:00Z`));
    const remaining = remainingRisk.cause;
    if (remaining && statedShutdownWindowOf(remaining) && demotionCanLapse(remaining.change_type)) {
      return `${A_VERDICT_LAPSES_RULE} The record ${changeEntryDateLabel(cause)} stops counting on ${lapsesOn}, but the rating stays ${remainingRisk.history_level} because of the ${changeKindNoun(remaining.change_type)} ${changeEntryDateLabel(remaining)}. Without a day, its lapse date cannot be calculated.`;
    }
    if (remaining && !demotionCanLapse(remaining.change_type) && freeTierRestoredOn(remaining, grading) === null) {
      const remainingDescription = statedShutdownWindowOf(remaining)
        ? `${changeEntryDateLabel(remaining)}, an announced change with no day`
        : `recorded ${remaining.date}, a standing condition`;
      return `${A_VERDICT_LAPSES_RULE} This rating does not lapse: it also rests on the ${changeKindNoun(remaining.change_type)} ${remainingDescription}. The record ${changeEntryDateLabel(cause)} stops counting on ${lapsesOn}, and the rating stays ${remainingRisk.history_level} after that date.`;
    }
  }
  return lapsingDemotionStated(cause, grading);
}

export function endingTheListingConfirms(
  listing: Pick<Offer, "tier">,
  vendorChanges: readonly DealChange[],
): RiskCause | null {
  if (tierRecordsAFreeTier(listing.tier)) return null;
  const ending = freeTierEndingRecord(vendorChanges);
  return ending && changeCitesASource(ending) ? riskCauseOf(ending) : null;
}

export function vendorVerdictContextFrom(evidence: VendorVerdictEvidence): VendorVerdictContext | null {
  const { vendor, vendorOffers, vendorChanges, refusedReads, servedOn } = evidence;
  if (vendorOffers.length === 0) return null;

  const primary = vendorOffers[0];
  const enriched = enrichOffers([primary])[0];
  const linkUnreachable = enriched.link_unreachable;
  const levelWithheld = levelWithheldReason(primary, linkUnreachable);
  const unconfirmableSince = levelWithheldSince(primary, linkUnreachable);
  const gate = gateFor(primary, servedOn, vendorChanges);

  return {
    vendorOffers,
    primary,
    enriched,
    vendorChanges,
    gate,
    levelWithheld,
    unconfirmableSince,
    input: {
      vendor,
      tier: primary.tier,
      level: enriched.risk_level ?? null,
      historyLevel: publishedRisk(primary, vendorChanges, servedOn).history_level,
      cause: enriched.risk_cause,
      endingTheListingConfirms: endingTheListingConfirms(primary, vendorChanges),
      changes: vendorChanges,
      levelWithheld,
      unconfirmableSince,
      ratingWithheld: enriched.rating_withheld,
      ratingWithheldCounts: withheldRecordCounts(changesRatingTheListedTier(primary, vendorChanges)),
      offerEnded: offerEnded(primary),
      gate: gate?.code ?? null,
      linkUnreachable: Boolean(linkUnreachable),
      sourceCheck: primary.source_check?.outcome ?? null,
      sourceChecked: primary.source_check?.checked ?? null,
      linkCheckedOn: linkUnreachable?.checked ?? null,
      termsConfirmedOn: primary.verifiedDate,
      lastReadOn: enriched.last_read_date,
      refusedReads,
      publishesAQuantity: recordPublishesAQuantity(primary.description),
      termsSuperseded: storedTermsAreSuperseded(primary, vendorChanges),
      termsReadFrom: restatedReadingDate(primary),
    },
  };
}

export function offerVerdictInput(
  evidence: Omit<VendorVerdictEvidence, "vendorOffers"> & { offer: Offer },
): VendorVerdictInput | null {
  return vendorVerdictContextFrom({ ...evidence, vendorOffers: [evidence.offer] })?.input ?? null;
}

export function reasonWeCannotConfirmTheTerms(
  offer: Pick<Offer, "tier">,
  unconfirmed: UnconfirmedTerms | null,
): UnconfirmedTerms | null {
  return offerEnded(offer) ? null : unconfirmed;
}

export function unconfirmedTermsForOffer(offer: Offer, servedOn: string = utcDate()): UnconfirmedTerms | null {
  const input = offerVerdictInput({
    vendor: offer.vendor,
    offer,
    vendorChanges: changesByVendor().get(offer.vendor.toLowerCase()) ?? [],
    refusedReads: refusalsForVendor(offer.vendor),
    servedOn,
  });
  return reasonWeCannotConfirmTheTerms(offer, input ? whyWeCannotConfirmTheseTerms(input) : null);
}
