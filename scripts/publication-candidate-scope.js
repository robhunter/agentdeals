import { spawnSync } from "node:child_process";

export function isDataOnlyCandidate(cwd, base, candidate) {
  if (![base, candidate].every((revision) => /^[a-f0-9]{40}$/.test(revision))) {
    throw new Error("Publication scope requires full commit IDs.");
  }
  const result = spawnSync("git", ["diff", "--no-ext-diff", "--no-renames", "--name-only", "-z", base, candidate, "--"], {
    cwd, maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) throw new Error("Could not determine publication candidate scope.");
  const output = result.stdout;
  if (!output.length) return false;
  if (output[output.length - 1] !== 0) throw new Error("Incomplete publication candidate scope.");
  const prefix = Buffer.from("data/");
  let start = 0;
  for (let i = 0; i < output.length; i++) {
    if (output[i] !== 0) continue;
    const path = output.subarray(start, i);
    if (path.length <= prefix.length || !path.subarray(0, prefix.length).equals(prefix)) return false;
    start = i + 1;
  }
  return true;
}
