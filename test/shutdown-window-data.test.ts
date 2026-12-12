import { it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { invalidShutdownWindows } from "../dist/shutdown-window-validation.js";

it("every stored shutdown window has a valid label, first possible day and event-date source", () => {
  const { changes } = JSON.parse(readFileSync(join("data", "deal_changes.json"), "utf8"));
  const invalid = invalidShutdownWindows(changes).map((change: any) => ({ vendor: change.vendor, date: change.date, date_source: change.date_source, recorded_date: change.recorded_date, shutdown_window: change.shutdown_window }));
  assert.deepEqual(invalid, []);
});
