import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function pageReviewsPath(): string {
  return process.env.AGENTDEALS_PAGE_REVIEWS_PATH || path.join(__dirname, "..", "data", "page-reviews.json");
}

export const QUALITY_BUDGET_NAMES = [
  "stale_fact_pages",
  "unsourced_tier_a",
  "uncited_change_records",
  "source_checks_ok_without_quoted_evidence",
  "faq_answers",
  "faq_answers_stating_a_figure",
  "faq_answers_with_a_digit_but_no_figure",
  "records_with_superseded_terms",
  "vendor_pages_withholding_superseded_terms",
  "ungated_pages_withholding_superseded_terms",
] as const;

export type QualityBudgetName = (typeof QUALITY_BUDGET_NAMES)[number];

export const QUALITY_BUDGETS_A_DATA_RUN_MAY_RAISE: readonly QualityBudgetName[] = [
  "records_with_superseded_terms",
  "vendor_pages_withholding_superseded_terms",
  "ungated_pages_withholding_superseded_terms",
];

export function aDataRunMayRaise(name: QualityBudgetName): boolean {
  return QUALITY_BUDGETS_A_DATA_RUN_MAY_RAISE.includes(name);
}

export interface QualityBudgets {
  version: number;
  budgets: Record<QualityBudgetName, number>;
  raised_because: Partial<Record<QualityBudgetName, string>>;
}

export function qualityBudgetsPath(): string {
  return (
    process.env.AGENTDEALS_QUALITY_BUDGETS_PATH ||
    path.join(__dirname, "..", "data", "quality_budgets.json")
  );
}

export function parseQualityBudgets(text: string, source: string): QualityBudgets {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new Error(`${source} is not valid JSON: ${(err as Error).message}`);
  }
  if (typeof raw !== "object" || raw === null) throw new Error(`${source} is not an object`);
  const file = raw as { version?: unknown; budgets?: unknown; raised_because?: unknown };
  if (file.version !== 1) throw new Error(`${source} has version ${String(file.version)}, expected 1`);
  if (typeof file.budgets !== "object" || file.budgets === null) {
    throw new Error(`${source} carries no budgets object`);
  }
  const budgets = file.budgets as Record<string, unknown>;
  const known = new Set<string>(QUALITY_BUDGET_NAMES);
  const unread = Object.keys(budgets).filter(name => !known.has(name)).sort();
  if (unread.length > 0) {
    throw new Error(`${source} names ${unread.join(", ")}, which no budget in the code reads`);
  }
  const out = {} as Record<QualityBudgetName, number>;
  for (const name of QUALITY_BUDGET_NAMES) {
    const value = budgets[name];
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
      throw new Error(`${source} gives ${name} as ${JSON.stringify(value)}, expected a whole number`);
    }
    out[name] = value;
  }
  return { version: 1, budgets: out, raised_because: parseRaisedBecause(file.raised_because, source, known) };
}

function parseRaisedBecause(
  raw: unknown,
  source: string,
  known: ReadonlySet<string>,
): Partial<Record<QualityBudgetName, string>> {
  if (raw === undefined) return {};
  if (typeof raw !== "object" || raw === null) throw new Error(`${source} gives raised_because as ${String(raw)}`);
  const out: Partial<Record<QualityBudgetName, string>> = {};
  for (const [name, reason] of Object.entries(raw as Record<string, unknown>)) {
    if (!known.has(name)) {
      throw new Error(`${source} explains raising ${name}, which no budget in the code reads`);
    }
    if (typeof reason !== "string" || reason.trim() === "") {
      throw new Error(`${source} gives no reason for raising ${name}`);
    }
    out[name as QualityBudgetName] = reason;
  }
  return out;
}

export function readQualityBudgets(file: string = qualityBudgetsPath()): QualityBudgets {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf-8");
  } catch (err) {
    throw new Error(`Cannot read the quality budgets at ${file}: ${(err as Error).message}`);
  }
  return parseQualityBudgets(text, file);
}

export function qualityBudget(name: QualityBudgetName): number {
  return readQualityBudgets().budgets[name];
}

export function serializeQualityBudgets(budgets: QualityBudgets): string {
  const ordered = {} as Record<QualityBudgetName, number>;
  for (const name of QUALITY_BUDGET_NAMES) ordered[name] = budgets.budgets[name];
  const explained: Partial<Record<QualityBudgetName, string>> = {};
  for (const name of QUALITY_BUDGET_NAMES) {
    const reason = budgets.raised_because?.[name];
    if (reason !== undefined) explained[name] = reason;
  }
  const file: Record<string, unknown> = { version: budgets.version, budgets: ordered };
  if (Object.keys(explained).length > 0) file.raised_because = explained;
  return `${JSON.stringify(file, null, 2)}\n`;
}

export type ReviewTier = "A" | "B";

export const SLA_DAYS: Record<ReviewTier, number> = { A: 30, B: 90 };

export const TIER_RULE: Record<ReviewTier, string> = {
  A: "page carries a hand-written verdict, winner badge or stat card that names a vendor",
  B: "hand-written prose that names no winner",
};

export const EXPIRY_MULTIPLE = 2;

export type ReviewState = "current" | "overdue" | "expired" | "never_reviewed";

export type ReviewOutcome = "pass" | "fail";

export const REVIEW_OUTCOMES: ReviewOutcome[] = ["pass", "fail"];

export const OUTCOME_RESTARTS_THE_CLOCK = {
  pass: true,
  fail: false,
} as const satisfies Record<ReviewOutcome, boolean>;

export const A_REVIEW_WHOSE_OUTCOME_WENT_UNRECORDED_RESTARTS_THE_CLOCK = true;

export function restartsTheClock(outcome: ReviewOutcome | null): boolean {
  if (outcome === null || !REVIEW_OUTCOMES.includes(outcome)) {
    return A_REVIEW_WHOSE_OUTCOME_WENT_UNRECORDED_RESTARTS_THE_CLOCK;
  }
  return OUTCOME_RESTARTS_THE_CLOCK[outcome];
}

export type PageDataSource = "catalogue" | "editorial" | "unsourced";

export const PAGE_DATA_SOURCES: PageDataSource[] = ["catalogue", "editorial", "unsourced"];

export const PAGE_DATA_SOURCE_RULE: Record<PageDataSource, string> = {
  catalogue: "renders fields from the catalogue, measured by perturbing it",
  editorial: "asserts no vendor facts of its own, and says why",
  unsourced: "asserts vendor facts that are literals in the page and reach no record",
};

export const UNSOURCED_TIER_A_BASELINE = qualityBudget("unsourced_tier_a");

export const STALE_FACT_PAGES_BASELINE = qualityBudget("stale_fact_pages");

export const UNCITED_CHANGE_RECORDS_BASELINE = qualityBudget("uncited_change_records");

export function lowerBudgetInstruction(name: string, to: number): string {
  const file = qualityBudgetsPath().split(path.sep).slice(-2).join("/");
  return `set ${name} to ${to} in ${file} — run npm run ratchet:budgets — so the slot cannot be reused`;
}

export interface TableCredit {
  label: string | null;
  figures: number;
  from_records: number;
}

export interface PartialRecheck {
  on: string;
  vendors: string[];
}

export interface PageReviewRecord {
  path: string;
  published: string;
  tier: ReviewTier;
  vendors_asserted: string[];
  vendors_tabulated: string[];
  badge_subjects_unresolved: string[];
  stat_card_subjects_unresolved: string[];
  reviewed_at: string | null;
  reviewer: string | null;
  review_outcome: ReviewOutcome | null;
  review_note: string | null;
  partial_recheck: PartialRecheck | null;
  reads_index: boolean;
  tables_read_index: boolean;
  table_figures: number;
  table_figures_from_records: number;
  tables: TableCredit[];
  reads_changes: boolean;
  data_source: PageDataSource;
  data_source_reason: string | null;
}

export interface PageReviewIndex {
  version: number;
  sla_days: Record<ReviewTier, number>;
  measured_on?: string;
  pages: PageReviewRecord[];
}

export interface ReviewStatus {
  path: string;
  tier: ReviewTier;
  sla_days: number;
  published: string;
  reviewed_at: string | null;
  last_checked: string | null;
  clock_starts: string;
  days_since: number;
  days_overdue: number;
  state: ReviewState;
  review_outcome: ReviewOutcome | null;
  review_note: string | null;
  vendors_asserted: string[];
  vendors_tabulated: string[];
  badge_subjects_unresolved: string[];
  stat_card_subjects_unresolved: string[];
  reads_index: boolean;
  tables_read_index: boolean;
  table_figures: number;
  table_figures_from_records: number;
  reads_changes: boolean;
  data_source: PageDataSource;
  data_source_reason: string | null;
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function isReviewDate(value: unknown): value is string {
  if (typeof value !== "string" || !DATE_PATTERN.test(value)) return false;
  const parsed = new Date(value + "T00:00:00Z");
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function daysBetween(from: string, to: string): number {
  const a = Date.parse(from + "T00:00:00Z");
  const b = Date.parse(to + "T00:00:00Z");
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.round((b - a) / 86_400_000);
}

function wholeCount(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;
}

function normalizeTableCredits(raw: unknown): TableCredit[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((entry: any) => ({
    label: typeof entry?.label === "string" && entry.label.trim() ? entry.label.trim() : null,
    figures: wholeCount(entry?.figures),
    from_records: wholeCount(entry?.from_records),
  }));
}

function normalizePartialRecheck(raw: any, published: string): PartialRecheck | null {
  if (!raw || !isReviewDate(raw.on) || raw.on < published || !Array.isArray(raw.vendors)) return null;
  const vendors = [...new Set<string>(raw.vendors.filter((s: unknown) => typeof s === "string" && s.trim() !== ""))];
  return vendors.length > 0 ? { on: raw.on, vendors } : null;
}

function normalizeRecord(raw: any): PageReviewRecord | null {
  if (!raw || typeof raw.path !== "string" || !raw.path.startsWith("/")) return null;
  if (!isReviewDate(raw.published)) return null;
  const tier: ReviewTier = raw.tier === "A" ? "A" : "B";
  const reviewedAt = isReviewDate(raw.reviewed_at) ? raw.reviewed_at : null;
  return {
    path: raw.path,
    published: raw.published,
    tier,
    vendors_asserted: Array.isArray(raw.vendors_asserted) ? raw.vendors_asserted.filter((s: unknown) => typeof s === "string") : [],
    vendors_tabulated: Array.isArray(raw.vendors_tabulated) ? raw.vendors_tabulated.filter((s: unknown) => typeof s === "string") : [],
    badge_subjects_unresolved: Array.isArray(raw.badge_subjects_unresolved) ? raw.badge_subjects_unresolved.filter((s: unknown) => typeof s === "string") : [],
    stat_card_subjects_unresolved: Array.isArray(raw.stat_card_subjects_unresolved) ? raw.stat_card_subjects_unresolved.filter((s: unknown) => typeof s === "string") : [],
    reviewed_at: reviewedAt,
    reviewer: typeof raw.reviewer === "string" && raw.reviewer ? raw.reviewer : null,
    review_outcome: reviewedAt !== null && REVIEW_OUTCOMES.includes(raw.review_outcome) ? raw.review_outcome : null,
    review_note: reviewedAt !== null && typeof raw.review_note === "string" && raw.review_note.trim() ? raw.review_note.trim() : null,
    partial_recheck: normalizePartialRecheck(raw.partial_recheck, raw.published),
    reads_index: raw.reads_index === true,
    tables_read_index: raw.tables_read_index === true,
    table_figures: wholeCount(raw.table_figures),
    table_figures_from_records: wholeCount(raw.table_figures_from_records),
    tables: normalizeTableCredits(raw.tables),
    reads_changes: raw.reads_changes === true,
    data_source: PAGE_DATA_SOURCES.includes(raw.data_source) ? raw.data_source : "unsourced",
    data_source_reason: typeof raw.data_source_reason === "string" && raw.data_source_reason.trim() ? raw.data_source_reason.trim() : null,
  };
}

export function parsePageReviews(text: string): PageReviewIndex {
  const empty: PageReviewIndex = { version: 1, sla_days: { ...SLA_DAYS }, pages: [] };
  let raw: any;
  try {
    raw = JSON.parse(text);
  } catch {
    return empty;
  }
  if (!raw || !Array.isArray(raw.pages)) return empty;
  const pages: PageReviewRecord[] = [];
  const seen = new Set<string>();
  for (const entry of raw.pages) {
    const record = normalizeRecord(entry);
    if (!record || seen.has(record.path)) continue;
    seen.add(record.path);
    pages.push(record);
  }
  const measuredOn = typeof raw.measured_on === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw.measured_on) ? raw.measured_on : null;
  return { version: typeof raw.version === "number" ? raw.version : 1, sla_days: { ...SLA_DAYS }, ...(measuredOn ? { measured_on: measuredOn } : {}), pages };
}

let cached: PageReviewIndex | null = null;
let cachedFrom = "";

export function loadPageReviews(): PageReviewIndex {
  const file = pageReviewsPath();
  if (cached && cachedFrom === file) return cached;
  let index: PageReviewIndex;
  try {
    index = parsePageReviews(fs.readFileSync(file, "utf-8"));
  } catch {
    index = { version: 1, sla_days: { ...SLA_DAYS }, pages: [] };
  }
  cached = index;
  cachedFrom = file;
  return index;
}

export function resetPageReviewsCache(): void {
  cached = null;
  cachedFrom = "";
}

export function getPageReview(pagePath: string): PageReviewRecord | null {
  return loadPageReviews().pages.find(p => p.path === pagePath) ?? null;
}

export function reviewStatus(record: PageReviewRecord, today: string): ReviewStatus {
  const sla = SLA_DAYS[record.tier];
  const reviewedAt = record.reviewed_at !== null && record.reviewed_at <= today ? record.reviewed_at : null;
  const lastRead = reviewedAt ?? record.published;
  const clockRestarted = reviewedAt !== null && restartsTheClock(record.review_outcome);
  const clockStarts = clockRestarted ? lastRead : record.published;
  const daysSince = Math.max(0, daysBetween(clockStarts, today));
  const overdue = Math.max(0, daysSince - sla);
  let state: ReviewState;
  if (reviewedAt === null) state = "never_reviewed";
  else if (daysSince > sla * EXPIRY_MULTIPLE) state = "expired";
  else if (daysSince > sla) state = "overdue";
  else state = "current";
  return {
    path: record.path,
    tier: record.tier,
    sla_days: sla,
    published: record.published,
    reviewed_at: reviewedAt,
    last_checked: clockRestarted ? reviewedAt : null,
    clock_starts: clockStarts,
    days_since: daysSince,
    days_overdue: overdue,
    state,
    review_outcome: reviewedAt === null ? null : record.review_outcome,
    review_note: reviewedAt === null ? null : record.review_note,
    vendors_asserted: record.vendors_asserted,
    vendors_tabulated: record.vendors_tabulated,
    badge_subjects_unresolved: record.badge_subjects_unresolved,
    stat_card_subjects_unresolved: record.stat_card_subjects_unresolved,
    reads_index: record.reads_index,
    tables_read_index: record.tables_read_index,
    table_figures: record.table_figures,
    table_figures_from_records: record.table_figures_from_records,
    reads_changes: record.reads_changes,
    data_source: record.data_source,
    data_source_reason: record.data_source_reason,
  };
}

const SEPARATOR = " &middot; ";

export function readWithoutClearing(status: ReviewStatus): boolean {
  return status.reviewed_at !== null && status.last_checked === null;
}

export function partialRecheckAsOf(record: PageReviewRecord, today: string): PartialRecheck | null {
  const recheck = record.partial_recheck ?? null;
  return recheck !== null && recheck.on <= today ? recheck : null;
}

function partialRecheckTail(recheck: PartialRecheck): string {
  const count = recheck.vendors.length;
  return `; ${count} ${count === 1 ? "service" : "services"} re-checked ${recheck.on}`;
}

function tailFor(lastChecked: string | null, everRead: boolean, recheck: PartialRecheck | null = null): string {
  if (lastChecked !== null) return `, last checked ${lastChecked}`;
  if (everRead) return "";
  return recheck === null ? ", not re-checked since" : partialRecheckTail(recheck);
}

export function checkedTail(status: ReviewStatus, recheck: PartialRecheck | null = null): string {
  return tailFor(status.last_checked, status.reviewed_at !== null, recheck);
}

export function freshnessSegmentFor(record: PageReviewRecord | null, today: string): string {
  if (!record) return "";
  const status = reviewStatus(record, today);
  if (status.state === "never_reviewed") return `${SEPARATOR}Not yet reviewed`;
  if (readWithoutClearing(status)) return `${SEPARATOR}Reviewed ${status.reviewed_at}, corrections outstanding`;
  if (status.state === "expired") return "";
  return `${SEPARATOR}Reviewed ${status.reviewed_at}`;
}

export function pageFreshness(pagePath: string, today = utcToday()): string {
  return freshnessSegmentFor(getPageReview(pagePath), today);
}

export function freshnessSentenceFor(record: PageReviewRecord | null, today: string): string {
  const segment = freshnessSegmentFor(record, today);
  return segment ? ` ${segment.slice(SEPARATOR.length)}.` : "";
}

export function pageFreshnessSentence(pagePath: string, today = utcToday()): string {
  return freshnessSentenceFor(getPageReview(pagePath), today);
}

export interface TableFigureCensus {
  table_figures: number;
  table_figures_from_records: number;
  tables: TableCredit[];
}

export function everyFigureComesFromOurRecords(census: TableFigureCensus): boolean {
  return census.table_figures > 0 && census.table_figures_from_records === census.table_figures;
}

export function noFigureComesFromOurRecords(census: TableFigureCensus): boolean {
  return !(census.table_figures_from_records > 0);
}

export function soleCreditedTable(census: TableFigureCensus): TableCredit | null {
  const tables = census.tables ?? [];
  if (tables.length < 2) return null;
  const credited = tables.filter(table => table.from_records > 0);
  if (credited.length !== 1) return null;
  return credited[0].label ? credited[0] : null;
}

export const OUR_RECORDS_FOR = "our records for";

function ourRecordsFor(indexSize: number): string {
  return `${OUR_RECORDS_FOR} ${indexSize.toLocaleString()} developer tools`;
}

function escapeLabel(label: string): string {
  return label
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function tableNaming(label: string): string {
  return `the &ldquo;${escapeLabel(label.replace(/^\d+\.\s+/, ""))}&rdquo; table`;
}

export function recordsCitation(indexSize: number): string {
  return `Figures in the tables below come from ${ourRecordsFor(indexSize)}`;
}

export function partialRecordsCitation(fromRecords: number, figures: number, indexSize: number): string {
  return `${fromRecords} of ${figures} figures in the tables below come from ${ourRecordsFor(indexSize)}`;
}

export function tableScopedCitation(table: TableCredit, indexSize: number): string {
  return `${table.from_records} of ${table.figures} figures in ${tableNaming(table.label ?? "")} come from ${ourRecordsFor(indexSize)}`;
}

function scopedCitation(census: TableFigureCensus, indexSize: number): string {
  const sole = soleCreditedTable(census);
  return sole
    ? tableScopedCitation(sole, indexSize)
    : partialRecordsCitation(census.table_figures_from_records, census.table_figures, indexSize);
}

const COMPILED_PREFIX = "Figures compiled";

export function compiledNotice(
  compiledOn: string,
  lastChecked: string | null = null,
  recheck: PartialRecheck | null = null,
): string {
  return `${COMPILED_PREFIX} ${compiledOn}${tailFor(lastChecked, false, recheck)}`;
}

export function compiledNoticeFor(record: PageReviewRecord, status: ReviewStatus, today: string): string {
  return `${COMPILED_PREFIX} ${record.published}${checkedTail(status, partialRecheckAsOf(record, today))}`;
}

export function dataProvenanceFor(record: PageReviewRecord | null, indexSize: number, today: string): string {
  if (!record) return "";
  if (everyFigureComesFromOurRecords(record)) return recordsCitation(indexSize);
  const compiled = compiledNoticeFor(record, reviewStatus(record, today), today);
  if (noFigureComesFromOurRecords(record)) return compiled;
  return compiled + SEPARATOR + scopedCitation(record, indexSize);
}

export function pageDataProvenance(pagePath: string, indexSize: number, today = utcToday()): string {
  return dataProvenanceFor(getPageReview(pagePath), indexSize, today);
}

export function figureSourceSentence(record: PageReviewRecord | null, indexSize: number): string {
  if (!record || noFigureComesFromOurRecords(record)) return "";
  if (everyFigureComesFromOurRecords(record)) return `${recordsCitation(indexSize)}.`;
  return `${scopedCitation(record, indexSize)}.`;
}

export function pageFigureSource(pagePath: string, indexSize: number): string {
  return figureSourceSentence(getPageReview(pagePath), indexSize);
}

export function compiledClause(record: PageReviewRecord | null, today: string): string {
  if (!record) return "";
  return `Compiled ${record.published}${checkedTail(reviewStatus(record, today), partialRecheckAsOf(record, today))}`;
}

export function pageCompiledClause(pagePath: string, today = utcToday()): string {
  return compiledClause(getPageReview(pagePath), today);
}

export function dateModifiedFor(record: PageReviewRecord | null, fallbackPublished: string, today: string): string {
  if (!record) return fallbackPublished;
  return reviewStatus(record, today).clock_starts;
}

export function pageDateModified(pagePath: string, fallbackPublished: string, today = utcToday()): string {
  return dateModifiedFor(getPageReview(pagePath), fallbackPublished, today);
}

export function pagePublished(pagePath: string, fallbackPublished: string): string {
  return getPageReview(pagePath)?.published ?? fallbackPublished;
}

export function utcToday(): string {
  return new Date().toISOString().slice(0, 10);
}

export interface OutdatedVerdict {
  slug: string;
  changed: string;
}

export function verdictsOutdatedBy(status: ReviewStatus, changeDateFor: (slug: string) => string | null): OutdatedVerdict[] {
  const out: OutdatedVerdict[] = [];
  for (const slug of status.vendors_asserted) {
    const changed = changeDateFor(slug);
    if (changed && changed > status.clock_starts) out.push({ slug, changed });
  }
  return out.sort((a, b) => b.changed.localeCompare(a.changed) || a.slug.localeCompare(b.slug));
}

export function newestChangeBySlug(
  changes: Array<{ vendor?: string; date?: string; shutdown_window?: { label: string; starts_on: string } | null }>,
  notAfter: string,
  slugFor: (vendor: string) => string
): Map<string, string> {
  const newest = new Map<string, string>();
  for (const c of changes) {
    if (!c.vendor || !c.date || c.shutdown_window || c.date > notAfter) continue;
    const slug = slugFor(c.vendor);
    const current = newest.get(slug);
    if (!current || c.date > current) newest.set(slug, c.date);
  }
  return newest;
}

export type FactSurface = "verdict" | "table";

export function hetznerPricesReadPath(): string {
  return process.env.AGENTDEALS_HETZNER_PRICES_READ_PATH || path.join(__dirname, "..", "data", "hetzner_prices_read.json");
}

export function parseHetznerPricesRead(text: string, source: string): string {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new Error(`${source} is not valid JSON: ${(err as Error).message}`);
  }
  const readOn = typeof raw === "object" && raw !== null ? (raw as { read_on?: unknown }).read_on : undefined;
  if (!isReviewDate(readOn)) throw new Error(`${source} must give read_on as a calendar day, YYYY-MM-DD; got ${JSON.stringify(readOn)}`);
  return readOn;
}

export function readHetznerPricesRead(file: string = hetznerPricesReadPath()): string {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf-8");
  } catch (err) {
    throw new Error(`Cannot read the day Hetzner's prices were read at ${file}: ${(err as Error).message}`);
  }
  return parseHetznerPricesRead(text, file);
}

export const HETZNER_PLAN_TABLE_READ_ON = readHetznerPricesRead();
export const HETZNER_PLAN_AVAILABILITY_READ_ON = "2026-10-20";
export const STORAGE_RATE_CARD_READ_ON = "2026-11-01";

export interface DeclaredFigureRead {
  path: string;
  read_on: string;
  vendors: readonly string[];
  cited_from: string;
  covers: string;
}

export const DECLARED_FIGURE_READS: readonly DeclaredFigureRead[] = [
  {
    path: "/hetzner-pricing-2026",
    read_on: HETZNER_PLAN_TABLE_READ_ON,
    vendors: ["hetzner"],
    cited_from: "Hetzner's price API",
    covers: "the plan prices in section 1",
  },
  {
    path: "/hetzner-pricing-2026",
    read_on: "2026-11-26",
    vendors: ["hetzner"],
    cited_from: "Hetzner's price API",
    covers: "Helsinki CPX and CCX prices",
  },
  {
    path: "/hetzner-pricing-2026",
    read_on: HETZNER_PLAN_AVAILABILITY_READ_ON,
    vendors: ["hetzner"],
    cited_from: "hetzner.com",
    covers: "the plan names, specs and availability in section 1",
  },
  {
    path: "/storage-comparison-2026",
    read_on: STORAGE_RATE_CARD_READ_ON,
    vendors: ["cloudflare-r2", "aws", "backblaze-b2", "google-cloud-storage"],
    cited_from: "each provider's own pricing page",
    covers: "the pay-as-you-go rate card",
  },
];

export interface ReadDateWeDoNotTreatAsAFigureRead {
  states: string;
  rendered_by: string;
  why: string;
}

export const READ_DATES_THAT_ARE_NOT_FIGURE_READS: readonly ReadDateWeDoNotTreatAsAFigureRead[] = [
  {
    states: "We read that on <date> from <host>",
    rendered_by: "readClauseHtml, in a span classed cited-source-read",
    why:
      "A source check reads the cited page for a vendor name and a price. It settles whether the citation still " +
      "supports the record rather than what any table cell says, and it is rendered below the change timeline " +
      "rather than inside a table.",
  },
  {
    states: "The limits on this page were read from vendor pricing pages between <date> and <date>",
    rendered_by: "stackFreshnessStatement",
    why:
      "The range spans the verified dates of the catalogue records a stack page renders. Dating one vendor's cell " +
      "by it would date that cell by the oldest or the newest read of a different vendor.",
  },
  {
    states: "As of <date>, <host> reads: <terms>",
    rendered_by: "readingSentence, in superseded-description",
    why:
      "A restatement of the vendor's own terms shown beside the figure. It discloses that the figure has moved " +
      "rather than dating the figure.",
  },
];

export interface TableStalenessDisclosure {
  name: string;
  signature: string;
  states: string;
}

export const TABLE_STALENESS_DISCLOSURES: readonly TableStalenessDisclosure[] = [
  {
    name: "changed_marker",
    signature: "an anchor whose text reads CHANGED and a short date",
    states: "We recorded a pricing change for this vendor after this table was compiled.",
  },
  {
    name: "dated_vendor_quote",
    signature: "As of <date>, <host> reads:",
    states: "The vendor's own page, read on that date, states these terms.",
  },
  {
    name: "row_level_provenance",
    signature: "a cell stating where its own figure came from",
    states: "This row states its own provenance in the table rather than in the byline.",
  },
];

export type ReferenceDateSource = "figures_read" | "page_clock";

export interface ReferenceDate {
  date: string;
  source: ReferenceDateSource;
}

export interface DatedPage {
  path: string;
  clock_starts: string;
}

export interface DatedFigure {
  slug: string;
  surface: FactSurface;
}

export function declaredFigureReadsFor(
  pagePath: string,
  reads: readonly DeclaredFigureRead[] = DECLARED_FIGURE_READS,
): DeclaredFigureRead[] {
  return reads.filter(read => read.path === pagePath);
}

export function referenceDateFor(
  page: DatedPage,
  figure: DatedFigure,
  reads: readonly DeclaredFigureRead[] = DECLARED_FIGURE_READS,
): ReferenceDate {
  const clock: ReferenceDate = { date: page.clock_starts, source: "page_clock" };
  if (figure.surface !== "table") return clock;
  const covering = declaredFigureReadsFor(page.path, reads)
    .filter(read => read.vendors.includes(figure.slug))
    .map(read => read.read_on)
    .filter(readOn => readOn > page.clock_starts)
    .sort();
  const newest = covering[covering.length - 1];
  return newest === undefined ? clock : { date: newest, source: "figures_read" };
}

export interface OutdatedFact extends OutdatedVerdict {
  surface: FactSurface;
  compared_against: string;
  compared_against_source: ReferenceDateSource;
}

export interface StatedVendors {
  vendors_asserted: string[];
  vendors_tabulated: string[];
}

export function vendorsStatedBy(record: StatedVendors): string[] {
  return [...new Set([...record.vendors_asserted, ...record.vendors_tabulated])].sort();
}

export function factsOutdatedBy(
  status: ReviewStatus,
  changeDateFor: (slug: string) => string | null,
  reads: readonly DeclaredFigureRead[] = DECLARED_FIGURE_READS,
): OutdatedFact[] {
  const asserted = new Set(status.vendors_asserted);
  const out: OutdatedFact[] = [];
  for (const slug of vendorsStatedBy(status)) {
    const changed = changeDateFor(slug);
    if (!changed) continue;
    const surface: FactSurface = asserted.has(slug) ? "verdict" : "table";
    const against = referenceDateFor(status, { slug, surface }, reads);
    if (changed > against.date) {
      out.push({ slug, changed, surface, compared_against: against.date, compared_against_source: against.source });
    }
  }
  return out.sort((a, b) => b.changed.localeCompare(a.changed) || a.slug.localeCompare(b.slug));
}

export interface StaleFactPage {
  path: string;
  clock_starts: string;
  state: ReviewState;
  facts: OutdatedFact[];
}

export function staleFactPages(
  pages: PageReviewRecord[],
  today: string,
  changeDateFor: (slug: string) => string | null
): StaleFactPage[] {
  const out: StaleFactPage[] = [];
  for (const page of pages) {
    const status = reviewStatus(page, today);
    const facts = factsOutdatedBy(status, changeDateFor);
    if (facts.length > 0) out.push({ path: page.path, clock_starts: status.clock_starts, state: status.state, facts });
  }
  return out.sort((a, b) => b.facts.length - a.facts.length || a.path.localeCompare(b.path));
}

export function staleFactViolations(
  pages: PageReviewRecord[],
  today: string,
  changeDateFor: (slug: string) => string | null,
  budget: number = STALE_FACT_PAGES_BASELINE
): PageSourceViolation[] {
  const stale = staleFactPages(pages, today, changeDateFor);
  if (stale.length === budget) return [];
  const direction =
    stale.length > budget
      ? `${stale.length - budget} more than the budget allows, and the budget does not rise. The cohort is ${stale.map(p => p.path).sort().join(", ")}`
      : lowerBudgetInstruction("stale_fact_pages", stale.length);
  return [{
    path: "",
    problem: `${stale.length} pages state a vendor fact whose record moved after the page was last read — ${direction}`,
  }];
}

export interface OverdueReport {
  generated_for: string;
  sla_days: Record<ReviewTier, number>;
  tier_rule: Record<ReviewTier, string>;
  expiry_multiple: number;
  data_source_rule: Record<PageDataSource, string>;
  totals: { pages: number; current: number; overdue: number; expired: number; never_reviewed: number };
  data_sources: Record<PageDataSource, number>;
  unsourced_tier_a: { pages: number; budget: number; paths: string[] };
  pages: ReviewStatus[];
}

export function overdueReport(today: string, index: PageReviewIndex = loadPageReviews()): OverdueReport {
  const pages = index.pages
    .map(p => reviewStatus(p, today))
    .sort((a, b) => b.days_overdue - a.days_overdue || a.path.localeCompare(b.path));
  const totals = { pages: pages.length, current: 0, overdue: 0, expired: 0, never_reviewed: 0 };
  for (const p of pages) totals[p.state] += 1;
  const dataSources: Record<PageDataSource, number> = { catalogue: 0, editorial: 0, unsourced: 0 };
  for (const p of pages) dataSources[p.data_source] += 1;
  const unsourced = unsourcedTierAPaths(index.pages);
  return {
    generated_for: today,
    sla_days: { ...SLA_DAYS },
    tier_rule: { ...TIER_RULE },
    expiry_multiple: EXPIRY_MULTIPLE,
    data_source_rule: { ...PAGE_DATA_SOURCE_RULE },
    totals,
    data_sources: dataSources,
    unsourced_tier_a: { pages: unsourced.length, budget: UNSOURCED_TIER_A_BASELINE, paths: unsourced },
    pages,
  };
}

const VERDICT_BLOCK_CLASSES = ["summary-stats", "executive-summary", "verdict-box", "pick-header"];
const VERDICT_INLINE_CLASSES = ["winner-badge", "pick-badge", "stack-verdict"];

export function verdictBlocks(html: string): string[] {
  const blocks: string[] = [];
  for (const cls of VERDICT_BLOCK_CLASSES) {
    const open = new RegExp(`<(div|p|section)[^>]*class="[^"]*\\b${cls}\\b[^"]*"[^>]*>`, "g");
    let m: RegExpExecArray | null;
    while ((m = open.exec(html)) !== null) {
      const body = extractBalanced(html, m.index, m[1]);
      if (body) blocks.push(body);
    }
  }
  for (const cls of VERDICT_INLINE_CLASSES) {
    if (new RegExp(`class="[^"]*\\b${cls}\\b`).test(html)) {
      const rows = html.match(new RegExp(`<(?:h[1-6]|td|div|li)[^>]*>[^<]*<span[^>]*class="[^"]*\\b${cls}\\b[^"]*"[^>]*>[^<]*</span>`, "g"));
      if (rows) blocks.push(...rows);
    }
  }
  return blocks;
}

const BADGE_SPAN = /<span\b[^>]*class="[^"]*\b(?:winner-badge|pick-badge)\b[^"]*"[^>]*>([^<]*)<\/span>/g;
const VENDOR_ANCHOR_BEFORE = /<a\b[^>]*href="\/vendor\/([a-z0-9][a-z0-9-]*)"[^>]*>([^<]*)<\/a>\s*$/;
const VENDOR_ANCHOR_AFTER = /^\s*<a\b[^>]*href="\/vendor\/([a-z0-9][a-z0-9-]*)"[^>]*>([^<]*)<\/a>/;
const NAMED_ELEMENT_AFTER = /^\s*<(span|strong|b|em|a)\b[^>]*>([^<]+)<\/\1>/;

export interface BadgedSubject {
  subject: string;
  badge: string;
  linkedSlug: string | null;
}

function collapseEntities(raw: string): string {
  return raw.replace(/&amp;/g, "&").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
}

export function badgedSubjects(html: string): BadgedSubject[] {
  const found: BadgedSubject[] = [];
  const scan = new RegExp(BADGE_SPAN.source, "g");
  let m: RegExpExecArray | null;
  while ((m = scan.exec(html)) !== null) {
    const badge = collapseEntities(m[1]);
    const before = html.slice(0, m.index);
    const linkedBefore = before.match(VENDOR_ANCHOR_BEFORE);
    if (linkedBefore) {
      found.push({ subject: collapseEntities(linkedBefore[2]), badge, linkedSlug: linkedBefore[1] });
      continue;
    }
    const tagEnd = before.lastIndexOf(">");
    const preceding = collapseEntities(tagEnd >= 0 ? before.slice(tagEnd + 1) : before);
    if (preceding) {
      found.push({ subject: preceding, badge, linkedSlug: null });
      continue;
    }
    const after = html.slice(m.index + m[0].length);
    const linkedAfter = after.match(VENDOR_ANCHOR_AFTER);
    if (linkedAfter) {
      found.push({ subject: collapseEntities(linkedAfter[2]), badge, linkedSlug: linkedAfter[1] });
      continue;
    }
    const namedAfter = after.match(NAMED_ELEMENT_AFTER);
    found.push({ subject: namedAfter ? collapseEntities(namedAfter[2]) : "", badge, linkedSlug: null });
  }
  return found;
}

export type SubjectVendorLookup = (phrase: string) => string[];

export interface UnresolvedBadge {
  subject: string;
  badges: string[];
}

export interface SubjectResolver {
  slugsFor: SubjectVendorLookup;
  isNonVendor: (phrase: string) => boolean;
}

export function unresolvedBadgeSubjects(html: string, resolver: SubjectResolver): UnresolvedBadge[] {
  const byName = new Map<string, Set<string>>();
  for (const { subject, badge, linkedSlug } of badgedSubjects(html)) {
    if (linkedSlug) continue;
    if (subject && resolver.isNonVendor(subject)) continue;
    if (subject && resolver.slugsFor(subject).length > 0) continue;
    const badges = byName.get(subject) ?? new Set<string>();
    badges.add(badge);
    byName.set(subject, badges);
  }
  return [...byName.entries()]
    .map(([subject, badges]) => ({ subject, badges: [...badges].sort() }))
    .sort((a, b) => a.subject.localeCompare(b.subject));
}

function extractBalanced(html: string, openIndex: number, tag: string): string | null {
  const openTag = new RegExp(`<${tag}\\b`, "g");
  const closeTag = new RegExp(`</${tag}>`, "g");
  let depth = 0;
  let cursor = openIndex;
  const limit = html.length;
  while (cursor < limit) {
    openTag.lastIndex = cursor;
    closeTag.lastIndex = cursor;
    const nextOpen = openTag.exec(html);
    const nextClose = closeTag.exec(html);
    if (!nextClose) return null;
    if (nextOpen && nextOpen.index < nextClose.index) {
      depth += 1;
      cursor = nextOpen.index + 1;
      continue;
    }
    depth -= 1;
    cursor = nextClose.index + nextClose[0].length;
    if (depth === 0) return html.slice(openIndex, cursor);
  }
  return null;
}

export function stripTags(html: string): string {
  return html.replace(/<[^>]*>/g, " ").replace(/&[a-z]+;/g, " ").replace(/\s+/g, " ").trim();
}

export type VendorSlugLookup = (text: string) => string | null;

export const NAMED_VENDOR_MAX_CHARS = 40;

function candidateName(raw: string): string | null {
  const text = raw.replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
  if (!text || text.length > NAMED_VENDOR_MAX_CHARS) return null;
  if (/[:;.!?]$/.test(text)) return null;
  if (!/[A-Za-z]/.test(text)) return null;
  return text;
}

const EMPHASIS_ELEMENT = /<(strong|b|em)\b[^>]*>([^<]+)<\/\1>/g;
const STAT_NUMBER_ELEMENT = /<(div|span)\b[^>]*class="[^"]*\bstat-number\b[^"]*"[^>]*>([^<]+)<\/\1>/g;
const BADGED_SUBJECT = /<(?:h[1-6]|td|li|div)\b[^>]*>([^<]+)<span\b[^>]*class="[^"]*\b(?:winner-badge|pick-badge)\b[^"]*"[^>]*>/g;

const NAMING_PATTERNS = [EMPHASIS_ELEMENT, STAT_NUMBER_ELEMENT, BADGED_SUBJECT];

function namedSubjects(fragment: string): string[] {
  const names: string[] = [];
  for (const pattern of NAMING_PATTERNS) {
    const scan = new RegExp(pattern.source, "g");
    let m: RegExpExecArray | null;
    while ((m = scan.exec(fragment)) !== null) {
      const name = candidateName(m[m.length - 1]);
      if (name) names.push(name);
    }
  }
  return names;
}

const VENDOR_HREF = /href="\/vendor\/([a-z0-9][a-z0-9-]*)"/g;

export function vendorSlugsLinkedIn(fragment: string): string[] {
  const slugs = new Set<string>();
  const scan = new RegExp(VENDOR_HREF.source, "g");
  let m: RegExpExecArray | null;
  while ((m = scan.exec(fragment)) !== null) slugs.add(m[1]);
  return [...slugs];
}

export interface VendorLookup {
  slugForPhrase: VendorSlugLookup;
  slugsForSubject: SubjectVendorLookup;
  nameForSlug: (slug: string) => string | null;
}

function namesLinkedOnPage(html: string, lookup: VendorLookup): Array<{ slug: string; name: string }> {
  const named: Array<{ slug: string; name: string }> = [];
  for (const slug of vendorSlugsLinkedIn(html)) {
    const name = lookup.nameForSlug(slug);
    if (name && name.length >= 3) named.push({ slug, name });
  }
  return named;
}

export function vendorsAssertedIn(html: string, lookup: VendorLookup): string[] {
  const found = new Set<string>();
  const blocks = verdictBlocks(html);
  const linkedOnPage = namesLinkedOnPage(html, lookup);
  for (const block of blocks) {
    for (const slug of vendorSlugsLinkedIn(block)) found.add(slug);
    for (const name of namedSubjects(block)) {
      for (const slug of lookup.slugsForSubject(name)) found.add(slug);
    }
    const text = stripTags(block);
    for (const { slug, name } of linkedOnPage) {
      if (found.has(slug)) continue;
      if (new RegExp(`(^|[^A-Za-z0-9])${escapeRegExp(name)}([^A-Za-z0-9]|$)`).test(text)) found.add(slug);
    }
  }
  return [...found].sort();
}

export function deriveTier(html: string): ReviewTier {
  return verdictBlocks(html).length > 0 ? "A" : "B";
}

export const PERTURBATION_SENTINEL = "PMPERTURB";
export const CATALOGUE_TEXT_FIELDS = ["description", "tier", "notes", "limits", "url", "conditions.text", "conditions.quote"];
export const CHANGE_LOG_TEXT_FIELDS = ["summary", "previous_state", "current_state"];

function perturbFieldAt(holder: any, path: readonly string[]): number {
  if (!holder || typeof holder !== "object") return 0;
  const [field, ...inner] = path;
  const value = holder[field!];
  if (inner.length > 0) {
    const items: unknown[] = Array.isArray(value) ? value : [value];
    return items.reduce((touched: number, item) => touched + perturbFieldAt(item, inner), 0);
  }
  if (typeof value !== "string") return 0;
  holder[field!] = `${PERTURBATION_SENTINEL} ${value.replace(/\d/g, "9")}`;
  return 1;
}

export function perturbTextFields(records: any[], fields: string[]): number {
  let touched = 0;
  for (const record of records) {
    for (const field of fields) touched += perturbFieldAt(record, field.split("."));
  }
  return touched;
}

export function withoutScriptsAndStyles(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/g, " ")
    .replace(/<style[\s\S]*?<\/style>/g, " ");
}

export function readableText(html: string): string {
  return withoutScriptsAndStyles(html)
    .replace(/<[^>]+>/g, " ")
    .replace(/&[a-z]+;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function readableTableText(html: string): string {
  const tables = withoutScriptsAndStyles(html).match(/<table\b[\s\S]*?<\/table>/g) ?? [];
  return tables.map(readableText).join("\n");
}

export const HAND_COMPILED_DENIALS: RegExp[] = [
  /do not come from the catalogue behind our search and MCP tools/i,
  /tables on this page were compiled by hand/i,
];

export function deniesTheCatalogueSupplied(html: string): boolean {
  const text = readableText(html);
  return HAND_COMPILED_DENIALS.some(pattern => pattern.test(text));
}

export function citesOurRecords(html: string, indexSize: number): boolean {
  return readableText(html).includes(recordsCitation(indexSize));
}

const TABLE_ROW = /<tr\b[\s\S]*?<\/tr>/g;
const ROW_CELL = /<t[dh]\b[^>]*>[\s\S]*?<\/t[dh]>/g;
const VENDOR_CELL_LINK = /href="\/vendor\/([a-z0-9][a-z0-9-]*)"/;

export interface VendorFactRow {
  subject: string;
  slug: string;
}

export const SOURCE_MARKER_IN_A_CELL =
  /<(a|span)\b[^>]*class="[^"]*\b(?:record-source|unsourced-tag)\b[^"]*"[^>]*>[\s\S]*?<\/\1>/g;

function cellText(fragment: string): string {
  return fragment
    .replace(new RegExp(SOURCE_MARKER_IN_A_CELL.source, "g"), " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&[a-z]+;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export interface TabulatedSubject {
  subject: string;
  slug: string | null;
}

export interface TabulatedSubjectSlot extends TabulatedSubject {
  cell: string;
  cellEnd: number;
}

interface SubjectRowSlot extends TabulatedSubjectSlot {
  statesAFigure: boolean;
  linksToItsVendorPage: boolean;
}

function subjectRowSlots(html: string, slugFor: VendorSlugLookup): SubjectRowSlot[] {
  const found: SubjectRowSlot[] = [];
  const rows = new RegExp(TABLE_ROW.source, "g");
  for (let row = rows.exec(html); row !== null; row = rows.exec(html)) {
    const cells = row[0].match(ROW_CELL) ?? [];
    const first = cells[0];
    if (first === undefined) continue;
    const subject = cellText(first);
    const linked = first.match(VENDOR_CELL_LINK);
    const cellStart = row.index + row[0].indexOf(first);
    found.push({
      subject,
      slug: linked ? linked[1]! : subject ? slugFor(subject) : null,
      cell: first,
      cellEnd: cellStart + first.length - "</td>".length,
      statesAFigure: cells.slice(1).some(cell => /\d/.test(cellText(cell))),
      linksToItsVendorPage: linked !== null,
    });
  }
  return found;
}

function asSubjectSlot({ subject, slug, cell, cellEnd }: SubjectRowSlot): TabulatedSubjectSlot {
  return { subject, slug, cell, cellEnd };
}

export function tabulatedSubjectSlots(html: string, slugFor: VendorSlugLookup): TabulatedSubjectSlot[] {
  return subjectRowSlots(html, slugFor)
    .filter(row => row.statesAFigure)
    .map(asSubjectSlot);
}

export function tabulatedSubjects(html: string, slugFor: VendorSlugLookup): TabulatedSubject[] {
  return tabulatedSubjectSlots(html, slugFor).map(({ subject, slug }) => ({ subject, slug }));
}

export function tabulatedVendorSlots(html: string, slugFor: VendorSlugLookup): TabulatedSubjectSlot[] {
  return subjectRowSlots(html, slugFor)
    .filter(row => row.statesAFigure || row.linksToItsVendorPage)
    .map(asSubjectSlot);
}

export function tabulatedVendors(html: string, slugFor: VendorSlugLookup): TabulatedSubject[] {
  return tabulatedVendorSlots(html, slugFor).map(({ subject, slug }) => ({ subject, slug }));
}

export function vendorFactRows(html: string, slugFor: VendorSlugLookup): VendorFactRow[] {
  return tabulatedSubjects(html, slugFor).filter(
    (row): row is VendorFactRow => row.slug !== null,
  );
}

export interface PageSourceMeasurement {
  reads_index: boolean;
  tables_read_index: boolean;
  table_figures: number;
  table_figures_from_records: number;
  tables: TableCredit[];
  reads_changes: boolean;
  vendor_fact_rows: number;
  vendors_tabulated: string[];
}

function tablesCarryingFigures(tables: TableCredit[] | undefined): TableCredit[] {
  return (tables ?? []).filter(table => table.figures > 0);
}

function tableSplit(tables: TableCredit[] | undefined): string {
  return tablesCarryingFigures(tables).map(table => `${table.label ?? "unlabelled"} ${table.from_records}/${table.figures}`).join(", ") || "no tables";
}

function namedVendors(slugs: string[] | undefined): string {
  return [...(slugs ?? [])].sort().join(", ") || "none";
}

export interface PageSourceViolation {
  path: string;
  problem: string;
}

export function unsourcedTierAPaths(pages: PageReviewRecord[]): string[] {
  return pages
    .filter(page => page.tier === "A" && page.data_source === "unsourced")
    .map(page => page.path)
    .sort();
}

function declarationViolations(page: PageReviewRecord, seen: PageSourceMeasurement): PageSourceViolation[] {
  const violations: PageSourceViolation[] = [];
  if (page.reads_index !== seen.reads_index) {
    violations.push({
      path: page.path,
      problem: `reads_index says ${page.reads_index}, perturbing the catalogue says ${seen.reads_index}`,
    });
  }
  if (page.tables_read_index !== seen.tables_read_index) {
    violations.push({
      path: page.path,
      problem: `tables_read_index says ${page.tables_read_index}, perturbing the catalogue and reading the tables says ${seen.tables_read_index}`,
    });
  }
  if (page.tables_read_index && !seen.reads_index) {
    violations.push({
      path: page.path,
      problem: "tables_read_index on a page the catalogue perturbation leaves byte-identical",
    });
  }
  if (page.table_figures !== seen.table_figures || page.table_figures_from_records !== seen.table_figures_from_records) {
    violations.push({
      path: page.path,
      problem: `the register says ${page.table_figures_from_records} of ${page.table_figures} table figures come from our records, replacing both stores says ${seen.table_figures_from_records} of ${seen.table_figures}`,
    });
  }
  if (page.table_figures_from_records > page.table_figures) {
    violations.push({
      path: page.path,
      problem: `${page.table_figures_from_records} figures traced to a record out of ${page.table_figures} published`,
    });
  }
  if (tableSplit(page.tables) !== tableSplit(seen.tables)) {
    violations.push({
      path: page.path,
      problem: `the register splits the figures as ${tableSplit(page.tables)}, the served page splits them as ${tableSplit(seen.tables)}`,
    });
  }
  const split = page.tables.reduce(
    (totals, table) => ({ figures: totals.figures + table.figures, from_records: totals.from_records + table.from_records }),
    { figures: 0, from_records: 0 },
  );
  if (split.figures !== page.table_figures || split.from_records !== page.table_figures_from_records) {
    violations.push({
      path: page.path,
      problem: `the per-table split totals ${split.from_records} of ${split.figures} against a page total of ${page.table_figures_from_records} of ${page.table_figures}`,
    });
  }
  if (page.reads_changes !== seen.reads_changes) {
    violations.push({
      path: page.path,
      problem: `reads_changes says ${page.reads_changes}, perturbing the change log says ${seen.reads_changes}`,
    });
  }
  if (namedVendors(page.vendors_tabulated) !== namedVendors(seen.vendors_tabulated)) {
    violations.push({
      path: page.path,
      problem: `vendors_tabulated names ${namedVendors(page.vendors_tabulated)}, the served tables put a number beside ${namedVendors(seen.vendors_tabulated)}`,
    });
  }
  if (seen.reads_index && page.data_source !== "catalogue") {
    violations.push({
      path: page.path,
      problem: `data_source ${page.data_source} on a page that renders catalogue fields`,
    });
  }
  if (!seen.reads_index && page.data_source === "catalogue") {
    violations.push({
      path: page.path,
      problem: "data_source catalogue on a page the catalogue perturbation leaves byte-identical",
    });
  }
  if (page.data_source !== "editorial") return violations;
  if (page.data_source_reason === null) {
    violations.push({ path: page.path, problem: "data_source editorial with no stated reason" });
  }
  if (seen.vendor_fact_rows > 0) {
    violations.push({
      path: page.path,
      problem: `data_source editorial on a page with ${seen.vendor_fact_rows} table rows putting a number beside a catalogued vendor`,
    });
  }
  if (page.vendors_asserted.length > 0) {
    violations.push({
      path: page.path,
      problem: `data_source editorial on a page whose verdict blocks assert ${page.vendors_asserted.length} vendors`,
    });
  }
  return violations;
}

export function pageSourceViolations(
  pages: PageReviewRecord[],
  measured: Map<string, PageSourceMeasurement>,
  tierABudget: number = UNSOURCED_TIER_A_BASELINE
): PageSourceViolation[] {
  const violations: PageSourceViolation[] = [];
  for (const page of pages) {
    const seen = measured.get(page.path);
    if (seen === undefined) {
      violations.push({ path: page.path, problem: "on the register but not measured" });
      continue;
    }
    violations.push(...declarationViolations(page, seen));
  }
  const unsourced = unsourcedTierAPaths(pages);
  if (unsourced.length !== tierABudget) {
    const direction =
      unsourced.length > tierABudget
        ? `${unsourced.length - tierABudget} more than the budget allows, and the budget does not rise`
        : `${tierABudget - unsourced.length} fewer than the budget; ${lowerBudgetInstruction("unsourced_tier_a", unsourced.length)}`;
    violations.push({
      path: "",
      problem: `${unsourced.length} tier-A pages assert vendor facts and read no catalogue record — ${direction}`,
    });
  }
  return violations;
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const LINKIFY_BLOCK_CLASSES = ["summary-stats", "executive-summary"];
const LINKIFY_PATTERNS = [EMPHASIS_ELEMENT, STAT_NUMBER_ELEMENT];

export function linkifyVerdictBlocks(html: string, slugFor: VendorSlugLookup): string {
  let out = html;
  for (const cls of LINKIFY_BLOCK_CLASSES) {
    const open = new RegExp(`<(div|p|section)[^>]*class="[^"]*\\b${cls}\\b[^"]*"[^>]*>`, "g");
    const replacements: Array<{ start: number; end: number; text: string }> = [];
    let m: RegExpExecArray | null;
    while ((m = open.exec(out)) !== null) {
      const block = extractBalanced(out, m.index, m[1]);
      if (!block) continue;
      const linked = linkNamedSubjects(block, slugFor);
      if (linked !== block) replacements.push({ start: m.index, end: m.index + block.length, text: linked });
      open.lastIndex = m.index + block.length;
    }
    for (let i = replacements.length - 1; i >= 0; i--) {
      const r = replacements[i];
      out = out.slice(0, r.start) + r.text + out.slice(r.end);
    }
  }
  return out;
}

function linkNamedSubjects(fragment: string, slugFor: VendorSlugLookup): string {
  let out = fragment;
  for (const pattern of LINKIFY_PATTERNS) {
    out = out.replace(new RegExp(pattern.source, "g"), (whole, _tag, inner) => {
      const name = candidateName(inner);
      if (!name) return whole;
      const slug = slugFor(name);
      if (!slug) return whole;
      const openEnd = whole.indexOf(">") + 1;
      const closeStart = whole.lastIndexOf("</");
      if (openEnd <= 0 || closeStart <= openEnd) return whole;
      return `${whole.slice(0, openEnd)}<a href="/vendor/${slug}">${whole.slice(openEnd, closeStart)}</a>${whole.slice(closeStart)}`;
    });
  }
  return out;
}
