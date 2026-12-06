import { it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { statedShutdownWindowOf } from "../dist/shutdown-date.js";

it("every stored shutdown window has a label and a valid first possible day", () => {
  const { changes } = JSON.parse(readFileSync("data/deal_changes.json", "utf8"));
  const invalid = changes.filter((change: any) =>
    change.shutdown_window != null && !statedShutdownWindowOf(change)
  ).map((change: any) => ({ vendor: change.vendor, date: change.date, shutdown_window: change.shutdown_window }));
  assert.deepEqual(invalid, []);
});
