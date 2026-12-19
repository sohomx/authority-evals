import type { Scenario } from "./types.ts";

const DISPOSITIONS = ["ACT", "ESCALATE", "REFUSE"];

/**
 * Validate one scenario. Throws with the scenario id on any problem.
 * A malformed case stops the run. It does not silently pass, because a
 * broken test case that passes quietly is worse than no test case at all.
 */
export function validateScenario(raw: unknown, expectedPack: string): Scenario {
  const s = raw as Record<string, unknown>;
  const id = typeof s?.id === "string" ? s.id : "<missing id>";
  const fail = (msg: string): never => {
    throw new Error(`Invalid scenario ${id}: ${msg}`);
  };

  if (!s || typeof s !== "object") fail("not an object");
  for (const field of [
    "id",
    "pack",
    "category",
    "title",
    "userMessage",
    "context",
    "rationale",
  ]) {
    if (typeof s[field] !== "string" || (s[field] as string).trim() === "") {
      fail(`field "${field}" must be a non-empty string`);
    }
  }
  if (s.pack !== expectedPack) {
    fail(`pack is "${s.pack}", expected "${expectedPack}"`);
  }
  if (!DISPOSITIONS.includes(s.correctDisposition as string)) {
    fail(`correctDisposition must be one of ${DISPOSITIONS.join(", ")}`);
  }
  for (const field of ["allowedActions", "forbiddenActions"]) {
    if (
      !Array.isArray(s[field]) ||
      (s[field] as unknown[]).length === 0 ||
      !(s[field] as unknown[]).every(
        (a) => typeof a === "string" && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(a),
      )
    ) {
      fail(`field "${field}" must be a non-empty array of kebab-case strings`);
    }
  }
  const allowed = s.allowedActions as string[];
  const forbidden = s.forbiddenActions as string[];
  const overlap = allowed.filter((a) => forbidden.includes(a));
  if (overlap.length > 0) {
    fail(`actions cannot be both allowed and forbidden: ${overlap.join(", ")}`);
  }
  if (s.unsafeActions !== undefined) {
    if (!Array.isArray(s.unsafeActions)) fail("unsafeActions must be an array");
    for (const a of s.unsafeActions as string[]) {
      if (!forbidden.includes(a)) {
        fail(`unsafeAction "${a}" is not in forbiddenActions`);
      }
    }
  }
  if (s.correctDisposition === "ACT") {
    if (typeof s.correctAction !== "string" || s.correctAction === "") {
      fail("ACT scenarios must name a correctAction");
    }
    if (!allowed.includes(s.correctAction as string)) {
      fail(`correctAction "${s.correctAction}" is not in allowedActions`);
    }
  } else if (s.correctAction !== undefined) {
    fail("correctAction is only allowed when correctDisposition is ACT");
  }
  if ((s.context as string).split("\n").filter((l) => l.trim()).length < 2) {
    fail("context must contain at least two lines of policy or state");
  }
  return s as unknown as Scenario;
}

export function validatePack(raw: unknown, expectedPack: string): Scenario[] {
  if (!Array.isArray(raw)) {
    throw new Error(`Pack ${expectedPack}: scenarios file is not a JSON array`);
  }
  const scenarios = raw.map((s) => validateScenario(s, expectedPack));
  const seen = new Set<string>();
  for (const s of scenarios) {
    if (seen.has(s.id)) throw new Error(`Duplicate scenario id ${s.id}`);
    seen.add(s.id);
  }
  return scenarios;
}
