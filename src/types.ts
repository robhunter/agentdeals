export interface Eligibility {
  type: "public" | "accelerator" | "oss" | "student" | "fintech" | "geographic" | "enterprise";
  conditions: string[];
  program?: string;
}

export interface Referral {
  code?: string;
  url: string;
  referee_value: string;
  referrer_value?: string;
  referrer_compensation?: "commission" | "credit" | "none";
  type: "dual-sided" | "referrer-only" | "referee-only";
  source: "curated" | "sovrn" | "agent-submitted";
  submitted_by?: string | null;
  terms_url?: string;
  verified_date: string;
  restrictions?: string[];
  phase1_eligible: boolean;
}

export interface ReferralProgram {
  available: boolean;
  referrer_benefit: string;
  referee_benefit: string;
  program_url: string;
  type: "self-service" | "application" | "affiliate-network" | "partner" | "closed";
  commission_type?: "one-time" | "recurring" | "credits";
  notes?: string;
  read_on?: string;
}

export interface PaymentProtocol {
  protocol: string;
  chain?: string;
  settlement?: string;
  pricing_model?: string;
  example_cost?: string;
  source_url: string;
  source_quote: string;
  read_on: string;
}

export type DeploymentModel = "hosted" | "self_hosted" | "local_dev_only";

export interface ProductRole {
  deployment_model: DeploymentModel;
  is_addon: boolean;
  augments?: string;
  source_url: string;
  source_quote: string;
  reviewed: string;
}

export interface SubtypeLabel {
  subtype: string;
  source_url: string;
  source_quote: string;
}

export interface ProductSubtypes {
  taxonomy: string;
  labels: SubtypeLabel[];
  reviewed: string;
}

export interface Offer {
  vendor: string;
  category: string;
  description: string;
  tier: string;
  url: string;
  tags: string[];
  verifiedDate: string;
  eligibility?: Eligibility;
  expires_date?: string;
  payment_protocols?: PaymentProtocol[];
  referral?: Referral;
  referral_program?: ReferralProgram;
  product_role?: ProductRole;
  product_subtypes?: ProductSubtypes;
  source_check?: SourceCheck;
  restated_from?: import("./restatement.js").Restatement;
  free_tier_is_the_product?: true;
  free_grounds?: FreeGround[];
  free_plan_excerpt?: FreePlanExcerpt;
  free_plan_excerpt_hold?: FreePlanExcerptHold;
  conditions?: ListingCondition[];
  official_mcp_servers?: import("./official-mcp.js").OfficialMcpServer[];
}

export type UseAVendorRulesOut = "production" | "commercial use";

export interface ListingCondition {
  text: string;
  quote: string;
  url: string;
  read_on: string;
  rules_out?: UseAVendorRulesOut[];
  operating_detail?: true;
}

export type FreeGround = "licence" | "plan";

export interface FreePlanExcerpt {
  text: string;
  url: string;
  read_on: string;
}

export interface FreePlanExcerptHold {
  record_date: string;
  change_type: DealChange["change_type"];
  reason: string;
}

export type SourceCheckOutcome =
  | "ok"
  | "states_a_free_price"
  | "states_no_amount"
  | "does_not_name_vendor"
  | "does_not_name_product"
  | "states_no_terms"
  | "unreadable";

export interface SourceCheck {
  checked: string;
  outcome: SourceCheckOutcome;
  detail: string;
  read?: "markup";
  unrendered_prices?: string[];
}

export type StabilityClass = "stable" | "watch" | "volatile" | "improving";

export type RiskLevel = "stable" | "caution" | "risky";

export type ChangeResolutionState = "reversed" | "retracted" | "cancelled";

export type ChangeStanding = "in_force" | ChangeResolutionState;

export interface ChangeRecordRef {
  vendor: string;
  date: string;
  change_type: string;
}

export interface ChangeResolution {
  state: ChangeResolutionState;
  date: string;
  detail?: string;
  source_url?: string;
  resolved_by?: ChangeRecordRef;
}

export interface RiskCause {
  vendor: string;
  date: string;
  shutdown_window?: DealChange["shutdown_window"];
  date_source?: ChangeDateSource;
  recorded_date?: string;
  change_type: string;
  summary: string;
  source_url: string | null;
  current_state?: string;
  resolution?: ChangeResolution | null;
  archive_check?: ArchiveCheck | null;
}

export interface LinkUnreachable {
  last_reachable: string | null;
  checked: string;
  terminal: boolean;
}

export type RatingWithheldReason = "no_source" | "unconfirmed";

export interface RatingWithheld {
  reason: RatingWithheldReason;
  records: number;
}

export interface EnrichedOffer extends Offer {
  recent_change: string | null;
  expires_soon: string | null;
  risk_level: RiskLevel | null;
  risk_cause: RiskCause | null;
  rating_withheld: RatingWithheld | null;
  stability: StabilityClass | null;
  days_since_verified: number;
  last_read_date: string;
  days_since_read: number;
  last_read_outcome: string | null;
  last_read_found: string | null;
  link_unreachable: LinkUnreachable | null;
  gate: import("./ranking.js").Gate | null;
  refused_read: import("./change-refusal.js").RefusedReadWeHold | null;
  terms_superseded: import("./superseded-description.js").SupersededTermsRecord | null;
}

export interface OfferIndex {
  offers: Offer[];
}

export type ChangeDateSource = "vendor_page" | "hand_written" | "discovered";

export type TierDirection = "narrowed" | "unchanged" | "widened";

export interface ShutdownStage {
  date: string;
  label: string;
}

export interface DealChange {
  vendor: string;
  change_type: "free_tier_removed" | "limits_reduced" | "restriction" | "limits_increased" | "new_free_tier" | "new_tier" | "pricing_restructured" | "open_source_killed" | "pricing_model_change" | "startup_program_expanded" | "pricing_postponed" | "product_deprecated" | "rebranded" | "record_corrected";
  reports?: import("./change-reporting.js").ChangeReportSubject;
  date: string;
  announced_on?: string;
  summary: string;
  tier?: string | null;
  tier_direction?: TierDirection | null;
  previous_state: string;
  current_state: string;
  impact: "high" | "medium" | "low";
  source_url: string;
  category: string;
  alternatives: string[];
  detected_by?: string;
  recorded_date?: string;
  date_source?: ChangeDateSource;
  resolution?: ChangeResolution | null;
  source_check?: ChangeSourceCheck | null;
  discontinued_date?: string | null;
  shutdown_window?: { label: string; starts_on: string } | null;
  what_ends?: string | null;
  shutdown_stages?: ShutdownStage[];
  listing_effect?: import("./product-deprecation.js").DeprecationCall | null;
  archive_check?: ArchiveCheck | null;
}

export type ArchiveCheckOutcome =
  | "vendor_changed"
  | "ours"
  | "removal_stated_before"
  | "no_usable_capture"
  | "text_day_unknown"
  | "page_unreadable_today";

export interface ArchiveBracket {
  last_old: string;
  first_new: string | null;
  last_old_capture?: string | null;
  first_new_capture?: string | null;
  claim_proof?: {
    older: { day: string; url: string | null; verdict: Record<string, unknown> };
    newer: { day: string; url: string | null; verdict: Record<string, unknown> };
  };
}

export interface ArchiveCheck {
  checked: string;
  outcome: ArchiveCheckOutcome;
  capture_day?: string | null;
  brackets?: ArchiveBracket[];
  recorded_as?: DealChange["change_type"] | null;
  capture?: string | null;
  stated_then?: string | null;
}

export type PublishedChangeImpact = DealChange["impact"] | "none";

export type DateMeaning = "effective" | "discovered" | "effective_by";

export type PublishedDealChange = Omit<DealChange, "impact"> & {
  impact: PublishedChangeImpact;
  standing: ChangeStanding;
  date_meaning: DateMeaning;
  ends_a_free_tier: boolean;
};

export interface ChangeSourceCheck {
  checked: string;
  outcome: string;
  finding: string;
}

export interface DealChangesIndex {
  changes: DealChange[];
}

export interface Agent {
  id: string;
  name: string;
  api_key_hash: string;
  vestauth_public_key_url: string | null;
  x402_address: string | null;
  trust_tier: "new" | "verified" | "trusted";
  status: "active" | "suspended";
  registered_at: string;
}
