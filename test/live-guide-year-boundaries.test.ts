import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("live guide year labels", () => {
  for (const [instant, label] of [
    ["2026-12-09T12:00:00Z", "2026"],
    ["2026-12-10T12:00:00Z", "2026–2027"],
    ["2027-01-01T12:00:00Z", "2027"],
  ]) {
    it(`serves ${label} on ${instant}`, async () => {
      const child = spawn("node", ["--import", path.join(repo, "scripts/shifted-clock.mjs"), path.join(repo, "dist/serve.js")], {
        stdio: ["ignore", "ignore", "pipe"],
        env: { ...process.env, PORT: "0", BASE_URL: "http://localhost", TZ: "UTC", AGENTDEALS_CLOCK_SHIFT_MS: String(Date.parse(instant) - Date.now()) },
      });
      try {
        const port = await new Promise<number>((resolve, reject) => {
          const timeout = setTimeout(() => reject(new Error("Server startup timeout")), 30000);
          child.stderr!.on("data", (data: Buffer) => {
            const match = data.toString().match(/running on http:\/\/localhost:(\d+)/);
            if (match) { clearTimeout(timeout); resolve(Number(match[1])); }
          });
          child.on("error", (err) => { clearTimeout(timeout); reject(err); });
        });
        for (const [route, expected] of [
          ["/digitalocean-free-tier-2026", `<meta name="description" content="Complete guide to DigitalOcean pricing and free tier in ${label}. $5 free credits for 90 days,`],
          ["/gcp-free-tier-2026", `<meta name="description" content="Comprehensive guide to every Google Cloud free tier service in ${label}. 20+ free products, $300 trial credit, and hidden costs explained.`],
          ["/free-tier-facts-ai-models-get-wrong", `<title>Free-Tier Facts AI Models Get Wrong (${label}) — AgentDeals</title>`],
        ]) {
          const response = await fetch(`http://localhost:${port}${route}`);
          assert.equal(response.status, 200);
          assert.ok((await response.text()).includes(expected), route);
        }
      } finally {
        child.kill();
      }
    });
  }
});
