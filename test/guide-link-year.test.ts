import { it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDocument } from "@mixmark-io/domino";
import { yearGuideRedirect } from "../dist/year-guide-redirect.js";
import { assertPopulationFloor } from "./population-floor.ts";

const paths: string[] = JSON.parse(readFileSync("test/fixtures/rollover-guide-paths.json", "utf8"));
const pathSet = new Set(paths);
const years = (text: string) => new Set(text.match(/(?<!\d)20\d{2}(?!\d)/g) ?? []);
const historicalExemptions = [
  { target: "/accounting-software-pricing-2026", text: "QuickBooks, Xero, FreshBooks raised prices in 2026", reason: "These increases happened in 2026." },
  { target: "/supabase-vs-firebase", text: "Firebase had major free tier changes in early 2026", reason: "The changes happened in 2026." },
  { target: "/free-tier-tracker", text: "All Q1 2026 Changes", reason: "The link names a historical quarter." },
];
const normalized = (text: string) => text.replace(/\s+/g, " ").trim();

function internalPath(anchor: Element, source: string): string | null {
  const href = anchor.getAttribute("href");
  if (!href) return null;
  try {
    const url = new URL(href, `https://agentdeals.dev${source}`);
    return url.origin === "https://agentdeals.dev" || url.origin === "http://localhost" ? url.pathname : null;
  } catch {
    return null;
  }
}

function attachedText(anchor: Element, source: string): string {
  const container = anchor.closest("li, p, div, dd, td");
  if (container && [...container.querySelectorAll("a[href]")].filter(link => internalPath(link, source) !== null).length === 1) {
    return normalized(container.textContent ?? "");
  }
  return normalized(anchor.textContent ?? "");
}

it("resolves internal guide links and attaches only single-link blurbs", () => {
  const page = createDocument(`<p><a href="../auth-comparison-2026?x=1#section">Guide</a> 2026 <a href="https://example.com/">source</a></p>
    <p><a href="https://agentdeals.dev/cloud-free-tier-comparison-2026">Cloud</a> 2026 <a href="/other">other</a></p>
    <p><a href="http://[invalid">Bad</a></p>`);
  const [relative, , absolute, , malformed] = page.querySelectorAll("a[href]");
  assert.equal(internalPath(relative, "/folder/page"), "/auth-comparison-2026");
  assert.equal(attachedText(relative, "/folder/page"), "Guide 2026 source");
  assert.equal(internalPath(absolute, "/folder/page"), "/cloud-free-tier-comparison-2026");
  assert.equal(attachedText(absolute, "/folder/page"), "Cloud");
  assert.equal(internalPath(malformed, "/folder/page"), null);
});

it("keeps years in guide links and their blurbs aligned with destination titles", { timeout: 180000 }, async () => {
  assert.equal(paths.length, 88);
  assert.equal(pathSet.size, 88);
  const dir = mkdtempSync(join(tmpdir(), "guide-link-clock-"));
  const clock = join(dir, "clock");
  const setClock = (instant: string) => writeFileSync(clock, String(Date.parse(instant)));
  setClock("2026-11-29T12:00:00Z");
  const server = spawn("node", ["--import", "./test/fixtures/file-clock.mjs", "dist/serve.js"], {
    env: { ...process.env, PORT: "0", BASE_URL: "http://localhost", TZ: "UTC", TEST_CLOCK_FILE: clock },
    stdio: ["ignore", "ignore", "pipe"],
  });
  try {
    const base = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Server startup timeout")), 20000);
      server.stderr!.on("data", (data: Buffer) => {
        const match = data.toString().match(/running on http:\/\/localhost:(\d+)/);
        if (match) { clearTimeout(timer); resolve(`http://localhost:${match[1]}`); }
      });
      server.on("error", reject);
      server.on("exit", code => { clearTimeout(timer); reject(new Error(`Server exited: ${code}`)); });
    });
    const load = async () => {
      const pages = new Map<string, Document>();
      for (const path of paths) {
        const response = await fetch(base + path);
        assert.equal(response.status, 200, path);
        pages.set(path, createDocument(await response.text()));
      }
      return pages;
    };
    const baseline = await load();
    const baselineYears = new Map([...baseline].map(([path, page]) => [path, years(page.title)]));
    for (const instant of ["2026-12-09T12:00:00Z", "2026-12-10T12:00:00Z", "2027-01-01T12:00:00Z", "2027-12-15T12:00:00Z"]) {
      setClock(instant);
      const pages = await load();
      const failures = new Set<string>();
      let checked = 0;
      for (const [source, page] of pages) {
        for (const anchor of page.querySelectorAll("a[href]")) {
          const path = internalPath(anchor, source);
          const target = path && (yearGuideRedirect(path, new Date(instant)) ?? path);
          if (!target || !pathSet.has(target)) continue;
          const old = baselineYears.get(target)!;
          if (!old.size) continue;
          checked++;
          const current = years(pages.get(target)!.title);
          const text = attachedText(anchor, source);
          let historical = text
            .replace(/(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.?\s+(?:\d{1,2},?\s+)?20\d{2}\b/gi, "")
            .replace(/\b\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+20\d{2}\b/gi, "")
            .replace(/\b20\d{2}-\d{2}-\d{2}\b/g, "");
          for (const exemption of historicalExemptions) {
            if (target === exemption.target) historical = historical.replace(exemption.text, "");
          }
          for (const year of years(historical)) {
            if (old.has(year) && !current.has(year)) failures.add(`${source} -> ${target}: ${text}`);
          }
        }
      }
      assertPopulationFloor(checked, 1001, `${instant}: guide links checked`);
      assert.deepEqual([...failures], [], `${instant}: stale years`);
    }
  } finally {
    server.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});
