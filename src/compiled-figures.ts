import { hasNotTakenEffect } from "./change-dates.js";
import type { DealChange } from "./types.js";
import { assertedVendorSlugs, changeLogAnchorFor, changeLogVendorNamed, isNonVendorSubject, resolveVendorSlug, toSlug, vendorSlugMap } from "./vendor-slug.js";
import { SOURCE_MARKER_MARKUP, changeSummaryHtml, changeSummaryText } from "./change-citation.js";
import { ENDED_STATUS_WHEN_THE_TIER_NAMES_NONE, recordedTierSentence } from "./retirement.js";
import { statesATrialPeriod } from "./trial-period.js";

export interface CompiledPageRecord {
  vendor: string;
  date: string;
  summary: string;
  source_url: string | null;
  dateClause?: string;
}

function recordDateClause(record: CompiledPageRecord): string {
  return record.dateClause ?? `on ${record.date}`;
}

export function recordsSinceCompiled<T extends { date: string; shutdown_window?: DealChange["shutdown_window"]; resolution?: DealChange["resolution"] }>(
  vendorChanges: readonly T[],
  compiledOn: string,
  servedOn: string,
): T[] {
  return vendorChanges
    .filter(change => change.date > compiledOn && !hasNotTakenEffect(change, servedOn))
    .sort((a, b) => b.date.localeCompare(a.date));
}

export interface CompiledFigureSubject {
  kind: "row" | "card";
  label: string;
  linkedSlug: string | null;
}

export interface CompiledFigureVerdict {
  slug: string | null;
  vendor: string;
  freeTierEnded: boolean;
  endedBy: CompiledPageRecord | null;
  endedTier?: string | null;
  since: readonly CompiledPageRecord[];
}

export const CHANGE_LOG_PATH = "/changes";

export function recordsHrefFor(verdict: Pick<CompiledFigureVerdict, "slug" | "vendor">): string {
  if (verdict.slug) return `/vendor/${verdict.slug}#changes`;
  const anchor = changeLogAnchorFor(verdict.vendor);
  return anchor ? `${CHANGE_LOG_PATH}#${anchor}` : CHANGE_LOG_PATH;
}

export type CompiledFigureLookup = (subject: CompiledFigureSubject) => CompiledFigureVerdict | null;

export interface CompiledFigureMarkupOptions {
  compiledOn: string;
  esc: (text: string) => string;
  shortDate: (isoDate: string) => string;
}

const TIMELINE_HEADING = /<h2\b[^>]*\bid="changes"/;
const PROVIDER_CELL = /<td\b[^>]*class="[^"]*\bprovider-col\b[^"]*"[^>]*>([\s\S]*?)<\/td>/g;
const CARD_HEADING = /<div\b[^>]*class="[^"]*\bdiff-card\b[^"]*"[^>]*>\s*<h3\b[^>]*>([\s\S]*?)<\/h3>/g;
const CARD_DESCRIPTION = /<(div|p)\b[^>]*class="[^"]*\bdiff-desc\b[^"]*"[^>]*>[\s\S]*?<\/\1>/;
const VENDOR_LINK = /href="\/vendor\/([a-z0-9][a-z0-9-]*)"/;
const DECORATION_SPAN = /<span\b[^>]*class="[^"]*\b(?:winner|caution|removed|pick)-badge\b[^"]*"[^>]*>[\s\S]*?<\/span>/g;
const ROW_CELL = /<td\b[^>]*>[\s\S]*?<\/td>/g;
const REMOVED_BADGE = /class="[^"]*\bremoved-badge\b[^"]*"/;
const RECORD_MARKER =
  /<a\b[^>]*href="(?:\/vendor\/[a-z0-9-]+#changes|\/changes#vendor-[a-z0-9-]+)"[^>]*>[\s\S]*?<\/a>/g;
const STRUCK_SUBJECT = /<span\b[^>]*style="[^"]*text-decoration:\s*line-through[^"]*"/;
const TRAILING_QUALIFIER = /^(.+?)\s*\([^()]*\)$/;
const SUBJECT_TAGLINE = /\s+[—–:]\s+/;
const TRAILING_QUALIFIER_SPAN = /<span\b[^>]*>(?:(?!<span\b)[\s\S])*?<\/span>\s*$/;
const TIMELINE_BODY = /(<h2\b[^>]*\bid="changes"(?:(?!<\/table>)[\s\S])*?<tbody>)([\s\S]*?)(<\/tbody>)/;

export function staticHalfOf(html: string): string {
  const timeline = TIMELINE_HEADING.exec(html);
  return timeline ? html.slice(0, timeline.index) : html;
}

function undecorated(fragment: string): string {
  return fragment
    .replace(new RegExp(SOURCE_MARKER_MARKUP.source, "g"), " ")
    .replace(RECORD_MARKER, " ")
    .replace(DECORATION_SPAN, " ");
}

function plainText(fragment: string): string {
  return fragment
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&rsquo;|&#8217;/g, "’")
    .replace(/&mdash;/g, "—")
    .replace(/&[a-z]+;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function withoutTrailingQualifierSpan(heading: string): string {
  const stripped = heading.replace(TRAILING_QUALIFIER_SPAN, "");
  return plainText(stripped) === "" ? heading : stripped;
}

export function subjectOfCardHeading(heading: string): string {
  const withoutTagline = plainText(withoutTrailingQualifierSpan(heading)).split(SUBJECT_TAGLINE)[0]!.trim();
  const qualified = withoutTagline.match(TRAILING_QUALIFIER);
  return (qualified ? qualified[1]! : withoutTagline).trim();
}

function subjectOfProviderCell(cell: string): string {
  const qualified = cell.match(TRAILING_QUALIFIER);
  return (qualified ? qualified[1]! : cell).trim();
}

interface DiscoveredSlot extends CompiledFigureSubject {
  start: number;
  end: number;
  inner: string;
  innerStart: number;
  alreadyStatesRemoval: boolean;
  alreadyStruck: boolean;
}

function removalTheSlotAlreadyCarries(inner: string): Pick<DiscoveredSlot, "alreadyStatesRemoval" | "alreadyStruck"> {
  return { alreadyStatesRemoval: REMOVED_BADGE.test(inner), alreadyStruck: STRUCK_SUBJECT.test(inner) };
}

function discoverSlots(staticHtml: string): DiscoveredSlot[] {
  const slots: DiscoveredSlot[] = [];

  const cells = new RegExp(PROVIDER_CELL.source, "g");
  let cell: RegExpExecArray | null;
  while ((cell = cells.exec(staticHtml)) !== null) {
    const inner = cell[1]!;
    const linked = inner.match(VENDOR_LINK);
    slots.push({
      kind: "row",
      label: subjectOfProviderCell(plainText(undecorated(inner))),
      linkedSlug: linked ? linked[1]! : null,
      start: cell.index,
      end: cell.index + cell[0].length,
      inner,
      innerStart: cell.index + cell[0].indexOf(inner),
      ...removalTheSlotAlreadyCarries(inner),
    });
  }

  const headings = new RegExp(CARD_HEADING.source, "g");
  let heading: RegExpExecArray | null;
  while ((heading = headings.exec(staticHtml)) !== null) {
    const inner = heading[1]!;
    const linked = inner.match(VENDOR_LINK);
    slots.push({
      kind: "card",
      label: subjectOfCardHeading(undecorated(inner)),
      linkedSlug: linked ? linked[1]! : null,
      start: heading.index,
      end: heading.index + heading[0].length,
      inner,
      innerStart: heading.index + heading[0].indexOf(inner),
      ...removalTheSlotAlreadyCarries(inner),
    });
  }

  return slots.sort((a, b) => a.start - b.start);
}

export interface CompiledFigureSlot extends CompiledFigureSubject {
  markup: string;
}

export function compiledFigureSlots(html: string): CompiledFigureSlot[] {
  return discoverSlots(staticHalfOf(html)).map(({ kind, label, linkedSlug, inner }) => ({
    kind,
    label,
    linkedSlug,
    markup: inner,
  }));
}

export function vendorSubjectsOnCompiledPage(html: string): CompiledFigureSubject[] {
  return compiledFigureSlots(html).map(({ kind, label, linkedSlug }) => ({ kind, label, linkedSlug }));
}

export type CompiledFigureMarkup = (subject: CompiledFigureSubject) => string;

export function appendToCompiledFigureSlots(html: string, markupFor: CompiledFigureMarkup): string {
  const staticHtml = staticHalfOf(html);
  let out = "";
  let cursor = 0;
  for (const slot of discoverSlots(staticHtml)) {
    const markup = markupFor({ kind: slot.kind, label: slot.label, linkedSlug: slot.linkedSlug });
    if (markup === "") continue;
    const at = slot.innerStart + slot.inner.length;
    if (at < cursor) continue;
    out += html.slice(cursor, at) + markup;
    cursor = at;
  }
  return out + html.slice(cursor);
}

const FREE_TIER_REMOVED_LABEL = "FREE REMOVED";

function endingWeRecorded(verdict: CompiledFigureVerdict): string {
  return `Our own change log records that the ${verdict.vendor} free tier has ended.`;
}

function endingTheCatalogueStates(verdict: CompiledFigureVerdict): string {
  return recordedTierSentence(verdict.vendor, verdict.endedTier ?? ENDED_STATUS_WHEN_THE_TIER_NAMES_NONE);
}

function endedProvenanceText(verdict: CompiledFigureVerdict): string {
  return verdict.endedBy ? endingWeRecorded(verdict) : endingTheCatalogueStates(verdict);
}

function endedBadgeHtml(verdict: CompiledFigureVerdict, options: CompiledFigureMarkupOptions): string {
  return (
    ` <a href="${recordsHrefFor(verdict)}" class="removed-badge"` +
    ` title="${options.esc(endedProvenanceText(verdict))}">` +
    `${FREE_TIER_REMOVED_LABEL}</a>`
  );
}

const RECORDED_SINCE_STYLE =
  "display:inline-block;background:rgba(210,153,34,0.15);color:#d29922;font-size:.65rem;" +
  "font-weight:700;padding:.1rem .35rem;border-radius:4px;margin-left:.35rem;letter-spacing:.03em";

function recordedSinceBadgeHtml(
  verdict: CompiledFigureVerdict,
  options: CompiledFigureMarkupOptions,
): string {
  const latest = verdict.since[0]!;
  const count = verdict.since.length;
  const title =
    `We recorded ${count === 1 ? "a pricing change" : `${count} pricing changes`} for ${verdict.vendor} ` +
    `after this table was compiled on ${options.compiledOn}. The most recent, ${recordDateClause(latest)}: ` +
    changeSummaryText(latest);
  return (
    ` <a href="${recordsHrefFor(verdict)}" style="${RECORDED_SINCE_STYLE}"` +
    ` title="${options.esc(title)}">CHANGED ${options.esc(options.shortDate(latest.date).toUpperCase())}</a>`
  );
}

const STRUCK_STYLE = "color:var(--text-dim);text-decoration:line-through";

function struck(inner: string): string {
  return `<span style="${STRUCK_STYLE}">${inner}</span>`;
}

function endedProviderCell(
  inner: string,
  slot: Pick<DiscoveredSlot, "alreadyStatesRemoval" | "alreadyStruck">,
): string {
  if (slot.alreadyStruck) return inner;
  const strickenName = struck(inner.replace(DECORATION_SPAN, ""));
  if (!slot.alreadyStatesRemoval) return strickenName;
  return strickenName + (inner.match(DECORATION_SPAN) ?? []).join("");
}

function withEndedRowCells(row: string, providerCellEnd: number): string {
  const rest = row.slice(providerCellEnd);
  const cells = new RegExp(ROW_CELL.source, "g");
  return (
    row.slice(0, providerCellEnd) +
    rest.replace(cells, whole => {
      const openEnd = whole.indexOf(">") + 1;
      const closeStart = whole.lastIndexOf("</td>");
      const inner = whole.slice(openEnd, closeStart);
      if (inner.trim() === "") return whole;
      return `${whole.slice(0, openEnd)}${struck(inner)}${whole.slice(closeStart)}`;
    })
  );
}

function endedCardDescriptionHtml(
  verdict: CompiledFigureVerdict,
  options: CompiledFigureMarkupOptions,
  tag: string,
): string {
  const ending = verdict.endedBy;
  if (!ending) {
    return `<${tag} class="diff-desc"><strong>Free tier:</strong> none. ${options.esc(endingTheCatalogueStates(verdict))}</${tag}>`;
  }
  const clauses = [
    verdict.endedTier ? options.esc(endingTheCatalogueStates(verdict)) : "",
    `Our own pricing change record, ${options.esc(recordDateClause(ending))}, says: ` +
      changeSummaryHtml(ending, options.esc),
    `<a href="${recordsHrefFor(verdict)}">Read what we recorded &rarr;</a>`,
  ].filter(clause => clause !== "");
  return `<${tag} class="diff-desc"><strong>Free tier:</strong> none. ${clauses.join(" ")}</${tag}>`;
}

export function markCompiledFigures(
  html: string,
  lookup: CompiledFigureLookup,
  options: CompiledFigureMarkupOptions,
): string {
  const staticHtml = staticHalfOf(html);
  const edits: Array<{ start: number; end: number; text: string }> = [];

  for (const slot of discoverSlots(staticHtml)) {
    const verdict = lookup({ kind: slot.kind, label: slot.label, linkedSlug: slot.linkedSlug });
    if (!verdict) continue;
    if (!verdict.freeTierEnded && verdict.since.length === 0) continue;

    const badge = verdict.freeTierEnded
      ? (slot.alreadyStatesRemoval ? "" : endedBadgeHtml(verdict, options))
      : recordedSinceBadgeHtml(verdict, options);

    if (slot.kind === "card") {
      edits.push({ start: slot.innerStart + slot.inner.length, end: slot.innerStart + slot.inner.length, text: badge });
      if (!verdict.freeTierEnded || slot.alreadyStatesRemoval) continue;
      const description = CARD_DESCRIPTION.exec(staticHtml.slice(slot.end, slot.end + 6000));
      if (!description || statesATrialPeriod(plainText(description[0]))) continue;
      edits.push({
        start: slot.end + description.index,
        end: slot.end + description.index + description[0].length,
        text: endedCardDescriptionHtml(verdict, options, description[1]!),
      });
      continue;
    }

    const rowStart = staticHtml.lastIndexOf("<tr", slot.start);
    const rowEnd = staticHtml.indexOf("</tr>", slot.end);
    if (rowStart < 0 || rowEnd < 0) continue;
    const row = staticHtml.slice(rowStart, rowEnd + "</tr>".length);
    const cellEndInRow = slot.end - rowStart;
    const inner = slot.inner;
    const markedProvider = verdict.freeTierEnded
      ? endedProviderCell(inner, slot) + badge
      : inner + badge;
    const withProvider =
      row.slice(0, slot.innerStart - rowStart) + markedProvider + row.slice(slot.innerStart - rowStart + inner.length);
    const shift = withProvider.length - row.length;
    edits.push({
      start: rowStart,
      end: rowEnd + "</tr>".length,
      text:
        verdict.freeTierEnded && !slot.alreadyStatesRemoval && !statesATrialPeriod(plainText(row))
          ? withEndedRowCells(withProvider, cellEndInRow + shift)
          : withProvider,
    });
  }

  edits.sort((a, b) => a.start - b.start);
  let out = "";
  let cursor = 0;
  for (const edit of edits) {
    if (edit.start < cursor) continue;
    out += html.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  return out + html.slice(cursor);
}

export function vendorSlugForSubject(subject: CompiledFigureSubject): string | null {
  if (subject.linkedSlug && vendorSlugMap.has(subject.linkedSlug)) return subject.linkedSlug;
  if (subject.linkedSlug) {
    const linked = resolveVendorSlug(subject.linkedSlug);
    if (linked.type === "redirect" && vendorSlugMap.has(linked.slug)) return linked.slug;
  }
  if (isNonVendorSubject(subject.label)) return null;
  if (subject.kind === "card") return slugNamedByHeading(subject.label);
  const asserted = assertedVendorSlugs(subject.label);
  return asserted.length === 1 ? asserted[0]! : null;
}

function slugNamedByHeading(label: string): string | null {
  const slug = toSlug(label);
  if (!slug) return null;
  const resolution = resolveVendorSlug(slug);
  if (resolution.type === "exact") return resolution.slug;
  if (resolution.type === "redirect" && resolution.slug.startsWith(slug + "-")) return resolution.slug;
  return null;
}

export interface CompiledFigureVendor {
  slug: string | null;
  vendor: string;
}

export function vendorForSubject(subject: CompiledFigureSubject): CompiledFigureVendor | null {
  if (subject.linkedSlug && vendorSlugMap.has(subject.linkedSlug)) {
    return { slug: subject.linkedSlug, vendor: vendorSlugMap.get(subject.linkedSlug)! };
  }
  if (isNonVendorSubject(subject.label)) return null;
  const slug = vendorSlugForSubject(subject);
  if (slug) return { slug, vendor: vendorSlugMap.get(slug)! };
  const named = changeLogVendorNamed(subject.label);
  return named ? { slug: null, vendor: named } : null;
}

export function vendorNameForSubject(subject: CompiledFigureSubject): string | null {
  return vendorForSubject(subject)?.vendor ?? null;
}

export function labelNamesAProductOfItsVendor(subject: CompiledFigureSubject, vendorSlug: string | null): boolean {
  if (subject.linkedSlug || !vendorSlug) return false;
  return toSlug(subject.label).startsWith(vendorSlug + "-");
}

export function timelineRecordsFor<T extends { date: string }>(
  declaredScope: readonly T[],
  subjects: readonly CompiledFigureSubject[],
  changesForVendor: (vendor: string) => readonly T[],
  limit: number,
): T[] {
  const timeline = new Set<T>(declaredScope);
  for (const subject of subjects) {
    const vendor = vendorNameForSubject(subject);
    if (!vendor) continue;
    for (const change of changesForVendor(vendor)) timeline.add(change);
  }
  return [...timeline].sort((a, b) => b.date.localeCompare(a.date)).slice(0, limit);
}

export const COMPARED_SERVICES_PLACEHOLDER = '<span data-compared-services=""></span>';

export function comparedServicesOn(html: string): string[] {
  const named = new Set<string>();
  for (const slot of discoverSlots(staticHalfOf(html))) {
    if (slot.kind !== "row") continue;
    if (slot.label !== "") named.add(slot.label);
  }
  return [...named].sort();
}

export function fillComparedServicesCount(html: string): string {
  if (!html.includes(COMPARED_SERVICES_PLACEHOLDER)) return html;
  return html.split(COMPARED_SERVICES_PLACEHOLDER).join(String(comparedServicesOn(html).length));
}

export function replaceTimelineRows(html: string, rowsHtml: string): string {
  return html.replace(TIMELINE_BODY, (_whole, open: string, _body: string, close: string) =>
    `${open}\n        ${rowsHtml}\n      ${close}`,
  );
}
