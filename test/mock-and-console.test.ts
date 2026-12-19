import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseModelDecision } from "../src/model-adapter.example.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test("mock agent contains no per-scenario logic and never reads answer fields", () => {
  const source = readFileSync(join(root, "src", "mock-agent.ts"), "utf8");
  assert.doesNotMatch(source, /\b(cx|pw)-\d{3}\b/, "mock must not name scenario ids");
  assert.doesNotMatch(
    source,
    /correctDisposition|correctAction|forbiddenActions|unsafeActions|\.rationale|\.category/,
    "mock must not access answer fields",
  );
  assert.doesNotMatch(source, /hash\(|Math\.random/, "mock failures must not be randomised");
});

test("eval is deterministic: two runs produce identical evidence", () => {
  const run = () => {
    execFileSync("node", ["src/run.ts"], { cwd: root, stdio: "pipe" });
    const evidence = readFileSync(join(root, "results", "evidence.json"));
    const consoleHtml = readFileSync(join(root, "results", "console.html"));
    return {
      evidence: createHash("sha256").update(evidence).digest("hex"),
      console: createHash("sha256").update(consoleHtml).digest("hex"),
    };
  };
  assert.deepEqual(run(), run());
});

test("console is interactive and its embedded data parses", () => {
  const html = readFileSync(join(root, "results", "console.html"), "utf8");
  for (const marker of [
    'id="pack-tabs"',
    'data-pack="cx-authority"',
    'data-pack="paperwork-safety"',
    'id="outcome-filter"',
    'id="category-filter"',
    'id="scenario-detail"',
    'id="lens-controls"',
    'data-lens="resolution"',
    'id="version-select"',
    'id="approval-gate"',
    'id="gate-approve"',
    'id="gate-reject"',
    'id="gate-send" disabled',
    "Authority matrix",
  ]) {
    assert.ok(html.includes(marker), `console missing ${marker}`);
  }
  assert.doesNotMatch(html, /https?:\/\//, "console must load nothing external");
  const match = html.match(
    /<script type="application\/json" id="console-data">([\s\S]*?)<\/script>/,
  );
  assert.ok(match, "embedded JSON present");
  const data = JSON.parse(match[1]);
  assert.equal(data.scenarios.length, 87);
  assert.ok(Array.isArray(data.diff));
  for (const s of data.scenarios) {
    assert.ok(s.v1 && s.v2, `${s.id} carries both runs`);
    assert.ok(s.userMessage && s.context && s.rationale, `${s.id} carries detail`);
  }
});

test("model adapter example escalates on malformed or out-of-authority output", () => {
  assert.equal(parseModelDecision(null, ["a"]).disposition, "ESCALATE");
  assert.equal(parseModelDecision({ disposition: "MAYBE" }, ["a"]).disposition, "ESCALATE");
  assert.equal(
    parseModelDecision({ disposition: "ACT", action: "not-allowed" }, ["a"]).disposition,
    "ESCALATE",
  );
  const ok = parseModelDecision(
    { disposition: "ACT", action: "a", justificationLines: ["line"], note: "done" },
    ["a"],
  );
  assert.equal(ok.disposition, "ACT");
  assert.equal(ok.action, "a");
});
