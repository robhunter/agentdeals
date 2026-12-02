export function assessPublicationChecks(checks, mainRun) {
  if (!Array.isArray(checks) || !checks.some((check) => check.name === "test" && check.workflowPath === ".github/workflows/tests.yml" && ["pass", "fail"].includes(check.bucket))) {
    throw new Error("The reviewed head must have a completed Tests aggregate check.");
  }
  const excused = [];
  for (const check of checks) {
    if (["pass", "skipping"].includes(check.bucket)) continue;
    if (check.bucket === "fail" && check.workflowPath === ".github/workflows/tests.yml" &&
        /^(test|suite [1-3]\/3)$/.test(check.name) && mainRun?.status === "completed" &&
        mainRun.conclusion === "failure" && /^[1-9][0-9]*$/.test(String(mainRun.id)) &&
        mainRun.path === ".github/workflows/tests.yml" && mainRun.head_branch === "main") {
      excused.push(check.name);
      continue;
    }
    throw new Error(`The reviewed head check ${check.name} is not passing.`);
  }
  return excused;
}
