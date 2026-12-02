import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test("data guard separates child failures from guard violations", () => {
  const dir = mkdtempSync(join(tmpdir(), "guard-status-"));
  try {
    mkdirSync(join(dir, "data"));
    writeFileSync(join(dir, "data/input"), "original");
    for (const args of [["init", "-q"], ["add", "data/input"]]) {
      assert.equal(spawnSync("git", args, { cwd: dir }).status, 0);
    }
    const statusFile = join(dir, "status.json");
    const run = (source: string) => spawnSync(process.execPath, [resolve("scripts/with-unchanged-data.js"), process.execPath, "-e", source], {
      cwd: dir, encoding: "utf8", env: { ...process.env, AGENTDEALS_DATA_GUARD_STATUS: statusFile },
    });
    let result = run("process.exit(1)");
    assert.equal(result.status, 1);
    assert.deepEqual(JSON.parse(readFileSync(statusFile, "utf8")), { version: 1, clean: true, childStatus: 1, signal: null });
    result = run("process.exit(0)");
    assert.notEqual(result.status, 0);
    assert.equal(JSON.parse(readFileSync(statusFile, "utf8")).childStatus, 1);
    rmSync(statusFile);
    result = run('try { require("node:fs").writeFileSync("data/input", "changed") } catch {}');
    assert.equal(result.status, 1);
    assert.deepEqual(JSON.parse(readFileSync(statusFile, "utf8")), { version: 1, clean: false, childStatus: 0, signal: null });
    assert.equal(readFileSync(join(dir, "data/input"), "utf8"), "original");
    rmSync(statusFile);
    result = run('process.exit(process.env.AGENTDEALS_DATA_GUARD_STATUS ? 2 : 0)');
    assert.equal(result.status, 0);
    assert.equal(JSON.parse(readFileSync(statusFile, "utf8")).clean, true);
    rmSync(statusFile);
    result = run('process.kill(process.pid, "SIGTERM")');
    assert.notEqual(result.status, 0);
    assert.deepEqual(JSON.parse(readFileSync(statusFile, "utf8")), { version: 1, clean: false, childStatus: null, signal: "SIGTERM" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
