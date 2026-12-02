function readFailures(report, label) {
  if (!report || report.version !== 1 || report.complete !== true || !Array.isArray(report.failures)) {
    throw new Error(`${label} failure report is incomplete.`);
  }
  const failures = new Map();
  for (const failure of report.failures) {
    if (!failure || typeof failure.file !== "string" || !failure.file ||
        !Array.isArray(failure.path) || !failure.path.length ||
        failure.path.some((name) => typeof name !== "string" || !name) ||
        typeof failure.message !== "string" || !failure.message ||
        typeof failure.details !== "string" || typeof failure.serializedObject !== "boolean") {
      throw new Error(`${label} failure report contains an invalid failure.`);
    }
    const key = JSON.stringify([failure.file, failure.path]);
    if (failures.has(key)) throw new Error(`${label} failure report contains a duplicate test path: ${key}`);
    failures.set(key, failure);
  }
  return failures;
}

export function comparePublicationFailures(candidateReport, baseReport, { dataOnly = false } = {}) {
  const candidate = readFailures(candidateReport, "Candidate");
  const base = readFailures(baseReport, "Base");
  if (!candidate.size) throw new Error("Candidate failed without a reported test failure.");
  if (!dataOnly && [...candidate.values(), ...base.values()].some((failure) => failure.serializedObject)) {
    throw new Error("Serialized object values require a data-only candidate.");
  }
  const baseFiles = new Set([...base.values()].map((failure) => failure.file));
  if (baseFiles.size > 5) throw new Error(`Base failed in ${baseFiles.size} test files; the limit is 5.`);
  const tolerated = [];
  for (const [key, failure] of candidate) {
    const prior = base.get(key);
    if (!prior) throw new Error(`Candidate failure is absent on base: ${key}`);
    if (failure.message !== prior.message || failure.details !== prior.details || failure.serializedObject !== prior.serializedObject) {
      throw new Error(`Candidate failure differs from base: ${key}`);
    }
    tolerated.push(failure);
  }
  return tolerated;
}

export function encodeAssertionValue(value) {
  const ancestors = new Set();
  function encode(item) {
    if (item === null) return ["null"];
    if (typeof item === "undefined") return ["undefined"];
    if (typeof item === "string" || typeof item === "boolean") return [typeof item, item];
    if (typeof item === "bigint") return ["bigint", item.toString()];
    if (typeof item === "number") {
      return ["number", Number.isNaN(item) ? "NaN" : Object.is(item, -0) ? "-0" : String(item)];
    }
    if (typeof item !== "object" || ancestors.has(item)) throw new Error("Assertion value cannot be represented safely.");
    const proto = Object.getPrototypeOf(item);
    if (Array.isArray(item) ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) {
      throw new Error("Assertion value cannot be represented safely.");
    }
    if (Object.getOwnPropertySymbols(item).length) throw new Error("Assertion value cannot be represented safely.");
    const descriptors = Object.getOwnPropertyDescriptors(item);
    const keys = Object.keys(descriptors).filter((key) => !(Array.isArray(item) && key === "length"));
    keys.sort(Array.isArray(item) ? (a, b) => Number(a) - Number(b) : undefined);
    if (keys.some((key) => !descriptors[key].enumerable || !("value" in descriptors[key]))) {
      throw new Error("Assertion value cannot be represented safely.");
    }
    if (Array.isArray(item) && (keys.length !== item.length || keys.some((key, n) => key !== String(n)))) {
      throw new Error("Assertion value cannot be represented safely.");
    }
    ancestors.add(item);
    try {
      return [Array.isArray(item) ? "array" : proto === null ? "null-object" : "object", keys.map((key) => [key, encode(descriptors[key].value)])];
    } finally {
      ancestors.delete(item);
    }
  }
  return JSON.stringify(encode(value));
}
