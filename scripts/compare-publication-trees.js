import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDataOnlyCandidate } from "./publication-candidate-scope.js";
import { comparePublicationSuiteResults, validatePublicationSuiteRun } from "./publication-suite-result.js";
import { publicationSuiteMatches, runPublicationSuite } from "./run-publication-suite.js";

function run(command, args, cwd, env) {
  const result = spawnSync(command, args, { cwd, env, stdio: "inherit" });
  if (result.error || result.signal || result.status !== 0) throw new Error(`${command} failed during publication suite execution.`);
}

function requireTree(cwd, expected, env) {
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd, env, encoding: "utf8" });
  const status = spawnSync("git", ["status", "--porcelain", "--untracked-files=no"], { cwd, env, encoding: "utf8" });
  if (head.error || head.status !== 0 || head.stdout.trim() !== expected ||
      status.error || status.status !== 0 || status.stdout !== "") {
    throw new Error("Publication suite tree is not the expected clean commit.");
  }
}

export function comparePublicationTrees(candidateDir, base, candidate, env, files) {
  requireTree(candidateDir, candidate, env);
  if (!files && !publicationSuiteMatches(candidateDir)) {
    const suiteEnv = { ...env };
    delete suiteEnv.TEST_SHARD;
    delete suiteEnv.NODE_TEST_CONTEXT;
    run("npm", ["test"], candidateDir, suiteEnv);
    requireTree(candidateDir, candidate, env);
    return [];
  }
  const dataOnly = isDataOnlyCandidate(candidateDir, base, candidate);
  const candidateResult = runPublicationSuite(candidateDir, env, files);
  requireTree(candidateDir, candidate, env);
  validatePublicationSuiteRun("Candidate", candidateResult);
  if (candidateResult.guard.childStatus === 0) return [];

  const scratch = mkdtempSync(join(tmpdir(), "publication-base-"));
  const baseDir = join(scratch, "work");
  let added = false;
  try {
    run("git", ["worktree", "add", "--detach", baseDir, base], candidateDir, env);
    added = true;
    run("npm", ["ci"], baseDir, env);
    run("npm", ["run", "build"], baseDir, env);
    requireTree(baseDir, base, env);
    const baseResult = runPublicationSuite(baseDir, env, files);
    requireTree(baseDir, base, env);
    return comparePublicationSuiteResults(candidateResult, baseResult, { dataOnly });
  } finally {
    try {
      if (added) run("git", ["worktree", "remove", "--force", baseDir], candidateDir, env);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }
}
