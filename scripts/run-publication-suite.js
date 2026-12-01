import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const tooling = fileURLToPath(new URL(".", import.meta.url));

export function runPublicationSuite(cwd, env, files = ["test/**/*.test.ts"]) {
  const scratch = mkdtempSync(join(tmpdir(), "publication-suite-"));
  const guardPath = join(scratch, "guard.json");
  const reportPath = join(scratch, "report.json");
  const suiteEnv = { ...env, AGENTDEALS_API_URL: "http://tests-start-their-own-api.invalid", AGENTDEALS_REFERRAL_HEALTH: "off", AGENTDEALS_DATA_GUARD_STATUS: guardPath };
  delete suiteEnv.TEST_SHARD;
  delete suiteEnv.NODE_TEST_CONTEXT;
  try {
    const result = spawnSync(process.execPath, [
      join(tooling, "with-unchanged-data.js"), process.execPath, "--test", "--test-concurrency", "4",
      "--test-reporter=spec", "--test-reporter-destination=stdout",
      `--test-reporter=${join(tooling, "reporters/publication-failures.js")}`,
      `--test-reporter-destination=${reportPath}`, ...files,
    ], { cwd: resolve(cwd), env: suiteEnv, stdio: "inherit" });
    if (result.error || result.signal) throw new Error("Publication suite did not finish normally.");
    function readJson(path) {
      try { return JSON.parse(readFileSync(path, "utf8")); } catch { return undefined; }
    }
    return { exitStatus: result.status, guard: readJson(guardPath), report: readJson(reportPath) };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
