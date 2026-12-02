import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const tooling = fileURLToPath(new URL(".", import.meta.url));
const expectedTestScript = "AGENTDEALS_API_URL=http://tests-start-their-own-api.invalid AGENTDEALS_REFERRAL_HEALTH=off node scripts/with-unchanged-data.js node --test --test-concurrency 4 ${TEST_SHARD:+--test-shard=$TEST_SHARD} test/**/*.test.ts";

export function publicationSuiteMatches(cwd) {
  let testScript;
  try { testScript = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")).scripts?.test; } catch {}
  if (testScript !== expectedTestScript) return false;
  for (const name of ["with-unchanged-data.js", "reject-tracked-data-writes.js", "local-test-fetch.js"]) {
    let matches = false;
    try { matches = readFileSync(join(cwd, "scripts", name)).equals(readFileSync(join(tooling, name))); } catch {}
    if (!matches) return false;
  }
  return true;
}

export function runPublicationSuite(cwd, env, files) {
  if (!files && !publicationSuiteMatches(cwd)) throw new Error("Publication suite tooling differs from the test tree or npm test command.");
  const scratch = mkdtempSync(join(tmpdir(), "publication-suite-"));
  const guardPath = join(scratch, "guard.json");
  const reportPath = join(scratch, "report.json");
  const suiteEnv = { ...env, AGENTDEALS_API_URL: "http://tests-start-their-own-api.invalid", AGENTDEALS_REFERRAL_HEALTH: "off", AGENTDEALS_DATA_GUARD_STATUS: guardPath };
  delete suiteEnv.TEST_SHARD;
  delete suiteEnv.NODE_TEST_CONTEXT;
  try {
    const args = [
      join(tooling, "with-unchanged-data.js"), process.execPath, "--test", "--test-concurrency", "4",
      "--test-reporter=spec", "--test-reporter-destination=stdout",
      `--test-reporter=${join(tooling, "reporters/publication-failures.js")}`,
      `--test-reporter-destination=${reportPath}`,
    ];
    const command = files ? process.execPath : "sh";
    const commandArgs = files ? [...args, ...files] : ["-c", 'exec "$@" test/**/*.test.ts', "publication-suite", process.execPath, ...args];
    const result = spawnSync(command, commandArgs, { cwd: resolve(cwd), env: suiteEnv, stdio: "inherit" });
    if (result.error || result.signal) throw new Error("Publication suite did not finish normally.");
    function readJson(path) {
      try { return JSON.parse(readFileSync(path, "utf8")); } catch { return undefined; }
    }
    return { exitStatus: result.status, guard: readJson(guardPath), report: readJson(reportPath) };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
