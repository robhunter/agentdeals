import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { statedShutdownWindowOf, shutdownWindowLabel } from "../dist/shutdown-date.js";

describe("shutdown windows", () => {
  it("keeps the stated wording and the first possible day separate", () => {
    const window = statedShutdownWindowOf({ shutdown_window: { label: " early 2027 ", starts_on: "2027-01-01" } });
    assert.deepEqual(window, { label: "early 2027", starts_on: "2027-01-01" });
    assert.equal(shutdownWindowLabel(window!), "early 2027 (no day is given)");
  });

  it("rejects absent labels and invalid calendar dates", () => {
    for (const shutdown_window of [null, { label: "  ", starts_on: "2027-01-01" },
      { label: "early 2027", starts_on: "2027-02-29" },
      { label: "early 2027", starts_on: "2027-13-01" },
      { label: "early 2027", starts_on: "2027-01" }]) {
      assert.equal(statedShutdownWindowOf({ shutdown_window }), null);
    }
  });
});
