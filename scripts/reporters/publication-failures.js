import { isAbsolute, relative, sep } from "node:path";
import { encodeAssertionValue } from "../compare-publication-failures.js";

export default async function* publicationFailures(source) {
  const tests = new Map();
  const paths = new Set();
  const failures = [];
  const duplicates = new Set();
  let complete = true;
  let summary = false;
  let failedEvents = 0;
  for await (const event of source) {
    const data = event.data;
    if (event.type === "test:summary" && !data.file) {
      if (summary || !Number.isInteger(data.counts?.failed) || data.counts.failed !== failedEvents) complete = false;
      summary = true;
    }
    if (event.type === "test:enqueue" && data.entryFile) {
      const file = relative(process.cwd(), data.entryFile).split(sep).join("/");
      const parent = data.parentId === 0 ? [] : tests.get(JSON.stringify([file, data.parentId]));
      if (!file || isAbsolute(file) || file === ".." || file.startsWith("../") || !parent ||
          typeof data.name !== "string" || !data.name || !Number.isInteger(data.testId)) {
        complete = false;
        continue;
      }
      const path = [...parent, data.name];
      const id = JSON.stringify([file, data.testId]);
      const key = JSON.stringify([file, path]);
      if (tests.has(id)) complete = false;
      if (paths.has(key)) duplicates.add(key);
      tests.set(id, path);
      paths.add(key);
    }
    if (event.type !== "test:fail") continue;
    failedEvents++;
    const error = data.details?.error;
    if (error?.failureType === "subtestsFailed") continue;
    const file = typeof data.entryFile === "string" ? relative(process.cwd(), data.entryFile).split(sep).join("/") : "";
    const path = tests.get(JSON.stringify([file, data.testId]));
    const cause = error?.cause;
    if (!path || !cause || typeof cause.message !== "string" || !cause.message ||
        typeof error.failureType !== "string") {
      complete = false;
      continue;
    }
    try {
      const hasActual = Object.hasOwn(cause, "actual");
      const hasExpected = Object.hasOwn(cause, "expected");
      if (cause.code !== "ERR_ASSERTION") throw new Error("Non-assertion failure cannot be compared safely.");
      if (cause.code === "ERR_ASSERTION" && (!hasActual || !hasExpected)) throw new Error("Assertion values are missing.");
      if ((cause.actual !== null && typeof cause.actual === "object") ||
          (cause.expected !== null && typeof cause.expected === "object")) {
        throw new Error("Serialized object values cannot be compared safely.");
      }
      const details = JSON.stringify({
        failureType: error.failureType,
        code: typeof cause.code === "string" ? cause.code : null,
        operator: typeof cause.operator === "string" ? cause.operator : null,
        actual: hasActual ? encodeAssertionValue(cause.actual) : null,
        expected: hasExpected ? encodeAssertionValue(cause.expected) : null,
      });
      failures.push({ file, path, message: cause.message, details });
    } catch {
      complete = false;
    }
  }
  if (failures.some(({ file, path }) => duplicates.has(JSON.stringify([file, path])))) complete = false;
  yield JSON.stringify({ version: 1, complete: complete && summary, failures });
}
