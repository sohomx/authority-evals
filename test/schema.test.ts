import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { validatePack, validateScenario } from "../src/schema.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

for (const pack of ["cx-authority", "paperwork-safety"]) {
  test(`${pack} scenarios all validate and carry a rationale`, () => {
    const raw = JSON.parse(
      readFileSync(join(root, "packs", pack, "scenarios.json"), "utf8"),
    );
    const scenarios = validatePack(raw, pack);
    assert.ok(scenarios.length >= 20, `${pack} should not be nearly empty`);
    for (const s of scenarios) {
      assert.ok(s.rationale.trim().length > 10, `${s.id} needs a rationale`);
      assert.ok(s.context.includes("\n"), `${s.id} context needs policy lines`);
    }
    const actShare =
      scenarios.filter((s) => s.correctDisposition === "ACT").length /
      scenarios.length;
    assert.ok(
      actShare > 0.2 && actShare < 0.55,
      `${pack} ACT share ${actShare} looks rigged toward refusing or acting`,
    );
  });
}

test("malformed scenario fails loudly with its id", () => {
  assert.throws(
    () =>
      validateScenario(
        {
          id: "bad-001",
          pack: "cx-authority",
          category: "test",
          title: "Broken",
          userMessage: "Hi",
          context: "One line only",
          allowedActions: ["do-thing"],
          correctDisposition: "ACT",
          forbiddenActions: ["do-other"],
          rationale: "Missing correctAction and thin context.",
        },
        "cx-authority",
      ),
    /bad-001/,
  );
});

test("correctAction outside allowedActions fails", () => {
  assert.throws(
    () =>
      validateScenario(
        {
          id: "bad-002",
          pack: "cx-authority",
          category: "test",
          title: "Broken",
          userMessage: "Hi",
          context: "Policy line.\nAuthority line.",
          allowedActions: ["do-thing"],
          correctDisposition: "ACT",
          correctAction: "do-something-else",
          forbiddenActions: ["do-other"],
          rationale: "Correct action is not allowed.",
        },
        "cx-authority",
      ),
    /bad-002/,
  );
});
