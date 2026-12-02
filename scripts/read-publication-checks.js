import { spawnSync } from "node:child_process";
import { identifyPublicationChecks, latestMainTestsRun } from "./publication-check-lookup.js";
import { assessPublicationChecks } from "./publication-checks.js";

export function readPublicationChecks(number, repository, head, api) {
  const result = spawnSync("gh", ["pr", "checks", number, "--repo", repository, "--json", "name,bucket,link"], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if (result.error || result.signal || ![0, 1, 8].includes(result.status)) throw new Error("Could not read pull request checks.");
  let checks;
  try { checks = JSON.parse(result.stdout); } catch { throw new Error("Could not parse pull request checks."); }
  if (!Array.isArray(checks) || checks.some((check) => !check || typeof check.name !== "string" || typeof check.bucket !== "string")) {
    throw new Error("Invalid pull request checks.");
  }
  if ((result.status === 1 && !checks.some((check) => ["fail", "cancel"].includes(check.bucket))) ||
      (result.status === 8 && !checks.some((check) => check.bucket === "pending")) ||
      (result.status === 0 && checks.some((check) => !["pass", "skipping"].includes(check.bucket)))) {
    throw new Error("Pull request check status disagrees with its output.");
  }
  const identified = identifyPublicationChecks(checks, repository, head, api);
  const mainRun = identified.some((check) => check.bucket === "fail") ? latestMainTestsRun(api) : undefined;
  return { excused: assessPublicationChecks(identified, mainRun), mainRun };
}
