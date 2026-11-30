import { it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { everyRouteTheSitemapPublishes } from "./sitemap-routes.ts";
import { assertPopulationFloor } from "./population-floor.ts";

const datedPages = new Set([
  "/terraform-alternatives", "/hetzner-alternatives", "/hetzner-pricing-2026",
  "/q1-2026-developer-pricing-report", "/q2-pricing-preview-2026",
  "/openai-assistants-migration-2026", "/this-week",
]);

function isDatedPage(path: string): boolean {
  return datedPages.has(path) || /^\/(?:digest|reports|events|shutdowns)\//.test(path);
}

function pastYears(title: string, year: number): string[] {
  return [...title.matchAll(/\b20\d{2}\b/g)].map(match => match[0]).filter(value => Number(value) < year);
}

it("checks current sitemap titles for past years at the year boundary", { timeout: 180_000 }, async () => {
  assert.deepEqual(pastYears("Guide 2026–2027", 2027), ["2026"]);
  assert.deepEqual(pastYears("Guide 2027–2028", 2027), []);
  for (const [instant, year] of [["2026-12-15T12:00:00Z", 2026], ["2027-01-01T12:00:00Z", 2027]] as const) {
    const server = spawn("node", ["--import", "./scripts/shifted-clock.mjs", "dist/serve.js"], {
      env: { ...process.env, PORT: "0", BASE_URL: "http://localhost", TZ: "UTC", AGENTDEALS_CLOCK_SHIFT_MS: String(Date.parse(instant) - Date.now()) },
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
      const routes = (await everyRouteTheSitemapPublishes(base)).filter(path => !isDatedPage(path));
      assertPopulationFloor(routes.length, 1001, `${instant}: sitemap routes checked`);
      assert.ok(routes.includes("/stacks/saas-mvp"), `${instant}: stack route included`);
      let next = 0;
      const failures: string[] = [];
      await Promise.all(Array.from({ length: 8 }, async () => {
        while (next < routes.length) {
          const path = routes[next++]!;
          const response = await fetch(`${base}${path}`);
          if (!response.ok) { failures.push(`${path}: HTTP ${response.status}`); continue; }
          const title = (await response.text()).match(/<title>(.*?)<\/title>/s)?.[1];
          if (!title) { failures.push(`${path}: missing title`); continue; }
          if (pastYears(title, year).length) failures.push(`${path}: ${title}`);
        }
      }));
      assert.deepEqual(failures.sort(), [], `${instant}: sitemap titles`);
    } finally {
      server.kill();
    }
  }
});
