import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const processes: ChildProcess[] = [];
let scratch = "";
let base = "";
let nextDay = "";
let followingDay = "";

function record(vendor: string, date: string, summary: string) {
  return { vendor, date, summary, category: "Cloud Hosting", change_type: "restriction", date_source: "vendor_page", recorded_date: "2026-11-01", impact: "medium", previous_state: "Available.", current_state: "Changed.", source_url: `https://example.com/${vendor}`, alternatives: [], listing_effect: "none" };
}

async function start(day: string): Promise<string> {
  const proc = spawn("node", ["--import", path.join(root, "scripts/shifted-clock.mjs"), path.join(root, "dist/serve.js")], {
    cwd: root, stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, PORT: "0", BASE_URL: "http://localhost", TZ: "UTC", AGENTDEALS_CLOCK_SHIFT_MS: String(Date.parse(`${day}T12:00:00Z`) - Date.now()), AGENTDEALS_INDEX_PATH: path.join(scratch, "index.json"), AGENTDEALS_CHANGES_PATH: path.join(scratch, "changes.json") },
  });
  processes.push(proc);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Server startup timeout")), 30000);
    let stderr = "";
    proc.stderr!.on("data", chunk => { stderr += chunk; const port = stderr.match(/running on http:\/\/localhost:(\d+)/)?.[1]; if (port) { clearTimeout(timer); resolve(`http://localhost:${port}`); } });
    proc.on("error", reject);
    proc.on("exit", code => { clearTimeout(timer); reject(new Error(`Server exited ${code}: ${stderr}`)); });
  });
}

async function page(origin: string, week: string): Promise<string> {
  const response = await fetch(`${origin}/digest/${week}`);
  assert.equal(response.status, 200);
  return response.text();
}
function section(html: string): string {
  return html.match(/<section class="impact-section digest-since">[\s\S]*?<\/section>/)?.[0] ?? "";
}

before(async () => {
  scratch = mkdtempSync(path.join(tmpdir(), "digest-since-"));
  writeFileSync(path.join(scratch, "index.json"), JSON.stringify({ offers: [{ vendor: "Deadline Cloud", description: "The old API shuts down on 2026-12-01.", category: "Cloud Hosting", tier: "Free", url: "https://example.com/deadline", verifiedDate: "2026-11-01" }] }));
  writeFileSync(path.join(scratch, "changes.json"), JSON.stringify({ changes: [
    record("Old Cloud", "2026-11-25", "Old terms changed."),
    ...Array.from({ length: 22 }, (_, i) => record(`Earlier ${String(i).padStart(2, "0")}`, "2026-11-27", "Terms changed.")),
    record("Monday Cloud", "2026-11-30", "Terms changed. The new price starts on November 30, 2026. Another sentence."),
    record("Tuesday Cloud", "2026-12-01", "The free tier ends on December 1, 2026. Another sentence."),
    record("Future Cloud", "2026-12-02", "Terms change on December 2, 2026."),
    { ...record("Unknown Cloud", "2026-12-01", "The date is unknown."), date_source: "discovered" },
  ] }));
  base = await start("2026-12-01");
  nextDay = await start("2026-12-02");
  followingDay = await start("2026-12-03");
});
after(() => { for (const proc of processes) proc.kill(); if (scratch) rmSync(scratch, { recursive: true, force: true }); });

describe("past digest updates", () => {
  it("lists dated changes and stated deadlines from later weeks through today", async () => {
    const html = await page(base, "2026-w48");
    const update = section(html);
    assert.match(update, /These 3 changes took effect/);
    assert.ok(html.indexOf('class="page-meta"') < html.indexOf('class="impact-section digest-since"'));
    assert.ok(html.indexOf('class="impact-section digest-since"') < html.indexOf('class="stats-bar"'));
    assert.match(update, /2026-12-01 Deadline Cloud: The old API shuts down on 2026-12-01/);
    assert.match(update, /2026-12-01 Tuesday Cloud: The free tier ends on December 1, 2026\./);
    assert.match(update, /2026-11-30 Monday Cloud: Terms changed\. The new price starts on November 30, 2026\./);
    assert.match(update, /href="https:\/\/example\.com\/Monday Cloud"/);
    assert.match(update, /href="https:\/\/example\.com\/deadline"/);
    assert.ok(!update.includes("Another sentence"));
    assert.ok(!update.includes("Future Cloud") && !update.includes("Unknown Cloud") && !update.includes("Old Cloud"));
    assert.ok(update.indexOf("Tuesday Cloud") < update.indexOf("Monday Cloud"));
    assert.match(update, /href="\/digest\/2026-w49"/);
    assert.match(await page(base, "2026-w49"), /Deadline Cloud/);
  });
  it("omits the section from current and future weeks", async () => {
    assert.equal(section(await page(base, "2026-w49")), "");
    assert.equal(section(await page(base, "2026-w50")), "");
  });
  it("caps the list, reports overflow and links both weeks", async () => {
    const update = section(await page(base, "2026-w47"));
    assert.equal((update.match(/<li\b/g) ?? []).length, 20);
    assert.match(update, /6 more changes are not shown/);
    assert.match(update, /href="\/digest\/2026-w49"/);
    assert.match(update, /href="\/digest\/2026-w48"/);
  });
  it("changes daily even if no event takes effect", async () => {
    assert.notEqual(section(await page(nextDay, "2026-w47")), section(await page(followingDay, "2026-w47")));
  });
});
