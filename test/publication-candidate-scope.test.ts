import { it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDataOnlyCandidate } from "../scripts/publication-candidate-scope.js";

it("classifies the complete candidate tree against its base", () => {
  const cwd = mkdtempSync(join(tmpdir(), "candidate-scope-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const commit = () => { git("add", "-A"); git("commit", "-qm", "fixture"); return git("rev-parse", "HEAD"); };
  try {
    git("init", "-q");
    git("config", "user.name", "Fixture");
    git("config", "user.email", "fixture@example.test");
    mkdirSync(join(cwd, "data"));
    writeFileSync(join(cwd, "data", "one"), "one");
    writeFileSync(join(cwd, "outside"), "one");
    const base = commit();
    assert.equal(isDataOnlyCandidate(cwd, base, base), false);
    writeFileSync(join(cwd, "data", "one"), "two");
    writeFileSync(join(cwd, "data", "line\nbreak"), "two");
    const data = commit();
    assert.equal(isDataOnlyCandidate(cwd, base, data), true);
    git("mv", "outside", "data/moved");
    const moved = commit();
    assert.equal(isDataOnlyCandidate(cwd, base, moved), false);
    assert.equal(isDataOnlyCandidate(cwd, data, moved), false);
    assert.throws(() => isDataOnlyCandidate(cwd, "HEAD", moved), /full commit IDs/);
    assert.throws(() => isDataOnlyCandidate(cwd, "0".repeat(40), moved), /Could not determine/);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
