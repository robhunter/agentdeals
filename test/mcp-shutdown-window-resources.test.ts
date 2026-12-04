import { before, after, it } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
let serverPort = 0;
let proc: ChildProcess;
let fixtureDir: string;
function startServer(indexPath: string, changesPath: string): Promise<ChildProcess> {
  return new Promise((resolve, reject) => {
    const child = spawn("node", [path.join(REPO, "dist", "serve.js")], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, PORT: "0", BASE_URL: "http://localhost", TZ: "UTC", AGENTDEALS_INDEX_PATH: indexPath, AGENTDEALS_CHANGES_PATH: changesPath, AGENTDEALS_REFERRAL_HEALTH: "off" },
    });
    const timeout = setTimeout(() => { child.kill(); reject(new Error("Server startup timeout")); }, 30000);
    child.stderr!.on("data", (data: Buffer) => {
      const m = data.toString().match(/running on http:\/\/localhost:(\d+)/);
      if (m) { serverPort = parseInt(m[1], 10); clearTimeout(timeout); resolve(child); }
    });
    child.on("error", (err) => { clearTimeout(timeout); reject(err); });
  });
}

function readResourcesOverStdio(uris: string[]): Promise<Map<string, string>> {
  const child = spawn("node", [path.join(REPO, "dist", "index.js")], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, AGENTDEALS_API_URL: `http://localhost:${serverPort}` },
  });
  const read = new Map<string, string>();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { child.kill(); reject(new Error("stdio MCP timeout")); }, 40000);
    let buffer = "";
    child.stdout!.on("data", (chunk: Buffer) => {
      buffer += chunk.toString();
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        let payload: { id?: number; result?: { contents?: Array<{ text?: string }> } };
        try { payload = JSON.parse(line.trim()); } catch { continue; }
        if (typeof payload.id !== "number" || payload.id < 2) continue;
        read.set(uris[payload.id - 2], payload.result?.contents?.[0]?.text ?? "");
        if (read.size === uris.length) { clearTimeout(timeout); child.kill(); resolve(read); }
      }
    });
    child.on("error", (err) => { clearTimeout(timeout); reject(err); });
    child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test-client", version: "1.0.0" } } })}\n`);
    child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    uris.forEach((uri, i) => child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", id: i + 2, method: "resources/read", params: { uri } })}\n`));
  });
}

async function readResourcesOverHttp(uris: string[]): Promise<Map<string, string>> {
  const base = `http://localhost:${serverPort}/mcp`;
  const accept = "application/json, text/event-stream";
  const init = await fetch(base, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: accept },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1.0.0" } } }),
  });
  const session = init.headers.get("mcp-session-id") ?? "";
  const headers = { "Content-Type": "application/json", Accept: accept, "Mcp-Session-Id": session };
  await fetch(base, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) });
  const read = new Map<string, string>();
  for (const uri of uris) {
    const res = await fetch(base, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "resources/read", params: { uri } }),
    });
    const text = await res.text();
    const line = text.split("\n").find((l) => l.startsWith("data: ")) ?? text;
    const payload = JSON.parse(line.replace(/^data: /, ""));
    read.set(uri, payload.result?.contents?.[0]?.text ?? "");
  }
  return read;
}


const uris = ["agentdeals://vendor/supabase", "agentdeals://changes", "agentdeals://changes/latest", "agentdeals://guide/supabase-vs-firebase"];
const windowRecord = { vendor: "Supabase", date: "2026-12-31", recorded_date: "2026-11-01", date_source: "vendor_page", change_type: "product_deprecated", summary: "Window fixture retires.", previous_state: "Available", current_state: "Retiring", source_url: "https://example.com", category: "Databases", impact: "high", alternatives: [], shutdown_window: { label: "early 2027", starts_on: "2027-01-01" } };
const datedRecord = { ...windowRecord, date: "2026-11-30", summary: "Dated fixture changes.", shutdown_window: undefined };
let http: Map<string, string>;
let stdio: Map<string, string>;
before(async () => {
  fixtureDir = mkdtempSync(path.join(tmpdir(), "mcp-window-"));
  const index = path.join(fixtureDir, "index.json");
  const changes = path.join(fixtureDir, "changes.json");
  writeFileSync(index, JSON.stringify({ offers: [{ vendor: "Supabase", category: "Databases", description: "A database.", tier: "Free", url: "https://example.com", tags: [], verifiedDate: "2026-11-01" }] }));
  writeFileSync(changes, JSON.stringify({ changes: [windowRecord, datedRecord] }));
  proc = await startServer(index, changes);
  http = await readResourcesOverHttp(uris);
  stdio = await readResourcesOverStdio(uris);
});
after(() => { proc?.kill(); if (fixtureDir) rmSync(fixtureDir, { recursive: true, force: true }); });
for (const [name, get] of [["HTTP", () => http], ["stdio", () => stdio]] as const) {
  it(`renders windows and dated changes in ${name} resources`, () => {
    for (const uri of uris) {
      const text = get().get(uri) ?? "";
      const line = text.match(/- \*\*[^\n]+(?:\n  )?Window fixture retires\./)?.[0];
      assert.ok(line, `${uri} lacks the window record`);
      assert.match(line, /\*\*early 2027 \(no day is given\)\*\*/);
      assert.doesNotMatch(line, /2026-12-31|2027-01-01/);
      const dated = text.match(/- \*\*[^\n]+(?:\n  )?Dated fixture changes\./)?.[0];
      assert.ok(dated, `${uri} lacks the dated record`);
      assert.match(dated, /\*\*2026-11-30\*\*/);
    }
  });
}

it("uses the window in cost coverage changes", async () => {
  const response = await fetch(`http://localhost:${serverPort}/api/costs?services=Supabase`);
  assert.equal(response.status, 200);
  const data = await response.json();
  const changes: string[] = data.services[0].recent_changes;
  assert.ok(changes.some(line => line.startsWith("early 2027 (no day is given): Window fixture retires.")), JSON.stringify(changes));
  assert.ok(changes.some(line => line.startsWith("2026-11-30: Dated fixture changes.")), JSON.stringify(changes));
});

async function callToolOverHttp(): Promise<any> {
  const base = `http://localhost:${serverPort}/mcp`;
  const headers: Record<string, string> = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
  const send = (body: unknown) => fetch(base, { method: "POST", headers, body: JSON.stringify(body) });
  const init = await send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1.0.0" } } });
  headers["Mcp-Session-Id"] = init.headers.get("mcp-session-id")!;
  await send({ jsonrpc: "2.0", method: "notifications/initialized" });
  const response = await send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "track_changes", arguments: { since: "2020-01-01", vendor: "Supabase", include_expiring: false, response_format: "concise" } } });
  const text = await response.text();
  const payload = JSON.parse((text.split("\n").find(line => line.startsWith("data: ")) ?? text).replace(/^data: /, ""));
  return JSON.parse(payload.result.content[0].text);
}

function callToolOverStdio(): Promise<any> {
  const child = spawn("node", [path.join(REPO, "dist", "index.js")], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, AGENTDEALS_API_URL: `http://localhost:${serverPort}` } });
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { child.kill(); reject(new Error("stdio MCP timeout")); }, 40000);
    let buffer = "";
    child.stdout!.on("data", (chunk: Buffer) => {
      buffer += chunk.toString();
      const lines = buffer.split("\n"); buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        const payload = JSON.parse(line);
        if (payload.id === 2) { clearTimeout(timeout); child.kill(); resolve(JSON.parse(payload.result.content[0].text)); }
      }
    });
    child.on("error", reject);
    child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1.0.0" } } })}\n`);
    child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "track_changes", arguments: { since: "2020-01-01", vendor: "Supabase", include_expiring: false, response_format: "concise" } } })}\n`);
  });
}

for (const [name, call] of [["HTTP", callToolOverHttp], ["stdio", callToolOverStdio]] as const) {
  it(`renders concise ${name} tool results in the change timeline`, async () => {
    const data = await call();
    const window = data.changes.find((c: any) => c.summary === windowRecord.summary);
    assert.deepEqual(window.shutdown_window, windowRecord.shutdown_window);
    const view = (await readResourcesOverHttp(["ui://agentdeals/track-changes"])).get("ui://agentdeals/track-changes")!;
    const script = view.slice(view.indexOf("function render(args, data)"), view.lastIndexOf("</script>"));
    const app = { innerHTML: "", querySelectorAll: () => [] };
    const document = { getElementById: (id: string) => id === "app" ? app : null, createElement: () => { let text = ""; return { set textContent(value: string) { text = value; }, get innerHTML() { return text; } }; } };
    vm.runInNewContext(`${script}\nrender({}, data);`, { document, data, Date });
    assert.match(app.innerHTML, /early 2027 \(no day is given\)/);
    assert.doesNotMatch(app.innerHTML, /2026-12-31|2027-01-01/);
    assert.match(app.innerHTML, /2026-11-30/);
    const cancelled = { ...window, resolution: { state: "cancelled", date: "2027-01-10" } };
    vm.runInNewContext(`${script}\nrender({}, data);`, { document, data: { changes: [cancelled] }, Date });
    assert.match(app.innerHTML, /2026-12-31/);
    assert.doesNotMatch(app.innerHTML, /early 2027/);
  });
}
