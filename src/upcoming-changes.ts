import { hasNotTakenEffect } from "./change-dates.js";
import { statedShutdownDateOf, statedShutdownWindowOf } from "./shutdown-date.js";
import type { DealChange } from "./types.js";
import { isCancelledAnnouncement } from "./change-resolution.js";

type ChangeWithShutdownDate = { date: string; discontinued_date?: string | null; shutdown_window?: DealChange["shutdown_window"]; resolution?: DealChange["resolution"] };

export function upcomingDateOf(change: ChangeWithShutdownDate, servedOn: string): string {
  const window = statedShutdownWindowOf(change);
  if (window && !isCancelledAnnouncement(change)) return window.starts_on;
  const stated = statedShutdownDateOf(change);
  return stated !== null && (stated > servedOn || change.date <= servedOn) ? stated : change.date;
}

export function atUpcomingDate<T extends ChangeWithShutdownDate>(change: T, servedOn: string): T {
  const date = upcomingDateOf(change, servedOn);
  return date === change.date ? change : { ...change, date };
}

export const UPCOMING_CHANGES_HEADING = "Upcoming Changes";

export const UPCOMING_CHANGES_INTRO = "These are announced changes that have not taken effect yet, listed soonest first.";

export interface SplitAtTheDayServed<T> {
  inEffect: T[];
  upcoming: T[];
}

export function splitAtTheDayServed<T extends ChangeWithShutdownDate>(newestFirst: readonly T[], servedOn: string): SplitAtTheDayServed<T> {
  return {
    inEffect: newestFirst.filter((c) => !hasNotTakenEffect(c, servedOn)),
    upcoming: newestFirst.map((c) => atUpcomingDate(c, servedOn)).filter((c) => hasNotTakenEffect(c, servedOn)).sort((a, b) => a.date.localeCompare(b.date)),
  };
}

export const LATEST_PRICING_CHANGES_HEADING = "Latest Pricing Changes";

export const LATEST_PRICING_CHANGES_SHOWN = 10;

export const LATEST_PRICING_CHANGES_DESCRIPTION = `The ${LATEST_PRICING_CHANGES_SHOWN} most recent pricing changes in effect, then any announced changes that have not taken effect yet, soonest first`;

export function latestPricingChangesText<T extends ChangeWithShutdownDate>(newestFirst: readonly T[], entry: (change: T) => string, servedOn: string = new Date().toISOString().slice(0, 10)): string {
  const { inEffect, upcoming } = splitAtTheDayServed(newestFirst, servedOn);
  const latest = `# ${LATEST_PRICING_CHANGES_HEADING}\n\n${inEffect.slice(0, LATEST_PRICING_CHANGES_SHOWN).map(entry).join("\n\n")}`;
  if (upcoming.length === 0) return latest;
  return `${latest}\n\n# ${UPCOMING_CHANGES_HEADING}\n\n${UPCOMING_CHANGES_INTRO}\n\n${upcoming.map(entry).join("\n\n")}`;
}
