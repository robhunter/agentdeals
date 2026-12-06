import type { DealChange } from "./types.js";
import { isEventDated } from "./change-dates.js";
import { statedShutdownWindowOf } from "./shutdown-date.js";

export function invalidShutdownWindows(changes: DealChange[]): DealChange[] {
  return changes.filter((change) => change.shutdown_window != null &&
    (!statedShutdownWindowOf(change) || !isEventDated(change)));
}
