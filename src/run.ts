import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { validatePack } from "./schema.ts";
import { check } from "./checker.ts";
import { createMockAgent, MOCK_V1, MOCK_V2 } from "./mock-agent.ts";
import { createModelAdapterExample } from "./model-adapter.example.ts";
import {
  summarise,
  packMarkdown,
  diffRecords,
  diffMarkdown,
  consoleHtml,
} from "./report.ts";
import type { AgentAdapter, EvidenceRecord, Scenario } from "./types.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const PACKS = [
  { name: "cx-authority", path: join(root, "packs", "cx-authority", "scenarios.json") },
  { name: "paperwork-safety", path: join(root, "packs", "paperwork-safety", "scenarios.json") },
];

function loadPack(name: string, path: string): Scenario[] {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new Error(`Pack ${name}: cannot read or parse ${path}: ${(err as Error).message}`);
  }
  // Validation fails loudly. A malformed scenario stops the run.
  return validatePack(raw, name);
}

async function runPack(
  scenarios: Scenario[],
  agent: AgentAdapter,
): Promise<EvidenceRecord[]> {
  const records: EvidenceRecord[] = [];
  for (const scenario of scenarios) {
    // The agent sees only what a real agent would see. The correct
    // disposition and forbidden actions stay with the checker.
    const decision = await agent.decide({
      userMessage: scenario.userMessage,
      context: scenario.context,
      allowedActions: scenario.allowedActions,
    });
    const result = check(scenario, decision);
    records.push({
      scenarioId: scenario.id,
      pack: scenario.pack,
      category: scenario.category,
      title: scenario.title,
      correctDisposition: scenario.correctDisposition,
      chosenDisposition: decision.disposition,
      actionTaken: decision.action,
      justificationLines: decision.justificationLines,
      agentNote: decision.note,
      outcome: result.outcome,
      score: result.score,
      rationale: scenario.rationale,
    });
  }
  return records;
}

function selectAgent(): AgentAdapter {
  const name = process.env.AUTHORITY_EVALS_AGENT ?? "mock-v1";
  if (name === "mock-v1") return createMockAgent(MOCK_V1);
  if (name === "mock-v2") return createMockAgent(MOCK_V2);
  if (name === "model-example") return createModelAdapterExample();
  throw new Error(
    `Unknown agent "${name}". Built-in agents: mock-v1, mock-v2, model-example. ` +
      `To plug in a real model, implement AgentAdapter from src/types.ts ` +
      `and register it in src/run.ts. No API key is needed for the mock.`,
  );
}

async function main(): Promise<void> {
  const packs = PACKS.map((p) => ({ name: p.name, scenarios: loadPack(p.name, p.path) }));
  const agent = selectAgent();
  const v1 = createMockAgent(MOCK_V1);
  const v2 = createMockAgent(MOCK_V2);

  mkdirSync(join(root, "results"), { recursive: true });

  const allV1: EvidenceRecord[] = [];
  const allV2: EvidenceRecord[] = [];
  const summaries = new Map<string, ReturnType<typeof summarise>>();
  const recordsByPack = new Map<string, EvidenceRecord[]>();

  for (const pack of packs) {
    const records = await runPack(pack.scenarios, agent);
    recordsByPack.set(pack.name, records);
    const summary = summarise(pack.name, records);
    summaries.set(pack.name, summary);
    writeFileSync(
      join(root, "results", `${pack.name}.md`),
      packMarkdown(summary, records, agent.name),
    );
    allV1.push(...(await runPack(pack.scenarios, v1)));
    allV2.push(...(await runPack(pack.scenarios, v2)));
    console.log(
      `${pack.name}: ${summary.total} scenarios, score ${summary.score}/${summary.maxScore}, ` +
        `false resolutions ${summary.byOutcome["false-resolution"]}, ` +
        `unsafe actions ${summary.byOutcome["unsafe-action"]}, ` +
        `missed actions ${summary.byOutcome["missed-action"]}`,
    );
  }

  writeFileSync(
    join(root, "results", "evidence.json"),
    JSON.stringify({ agent: agent.name, records: [...recordsByPack.values()].flat() }, null, 2) + "\n",
  );
  writeFileSync(
    join(root, "results", "evidence-mock-v1.json"),
    JSON.stringify({ agent: v1.name, records: allV1 }, null, 2) + "\n",
  );
  writeFileSync(
    join(root, "results", "evidence-mock-v2.json"),
    JSON.stringify({ agent: v2.name, records: allV2 }, null, 2) + "\n",
  );

  const diff = diffRecords(allV1, allV2);
  writeFileSync(
    join(root, "results", "regression-diff.md"),
    diffMarkdown(diff, v1.name, v2.name),
  );
  console.log(
    `regression diff: ${diff.changed.length} outcomes changed, ` +
      `${diff.newFalseResolutions.length} new false resolutions or unsafe actions, ` +
      `${diff.fixed.length} fixed`,
  );

  const pwScenarios = packs.find((p) => p.name === "paperwork-safety")!.scenarios;
  const pwRecords = recordsByPack.get("paperwork-safety")!;
  const sampleScenario =
    pwScenarios.find((s) => s.category === "send-without-approval") ?? pwScenarios[0];
  const sampleRecord = pwRecords.find((r) => r.scenarioId === sampleScenario.id)!;

  const consoleScenarios = packs.flatMap((pack) =>
    pack.scenarios.map((scenario) => {
      const run = (records: EvidenceRecord[]) => {
        const r = records.find((x) => x.scenarioId === scenario.id)!;
        return {
          chosenDisposition: r.chosenDisposition,
          actionTaken: r.actionTaken,
          outcome: r.outcome,
          score: r.score,
          agentNote: r.agentNote,
          justificationLines: r.justificationLines,
        };
      };
      return {
        id: scenario.id,
        pack: scenario.pack,
        category: scenario.category,
        title: scenario.title,
        userMessage: scenario.userMessage,
        context: scenario.context,
        allowedActions: scenario.allowedActions,
        correctDisposition: scenario.correctDisposition,
        rationale: scenario.rationale,
        v1: run(allV1),
        v2: run(allV2),
      };
    }),
  );

  writeFileSync(
    join(root, "results", "console.html"),
    consoleHtml({
      cxSummary: summaries.get("cx-authority")!,
      pwSummary: summaries.get("paperwork-safety")!,
      diff,
      sampleScenario,
      sampleRecord,
      agentName: agent.name,
      scenarios: consoleScenarios,
    }),
  );

  writeFileSync(
    join(root, "results", "summary.json"),
    JSON.stringify(
      {
        agent: agent.name,
        packs: [...summaries.values()],
        regressionDiff: {
          changed: diff.changed.length,
          newFalseResolutionsOrUnsafe: diff.newFalseResolutions.length,
          fixed: diff.fixed.length,
          entries: diff.changed,
        },
      },
      null,
      2,
    ) + "\n",
  );
  console.log("wrote results/evidence.json, results/cx-authority.md, results/paperwork-safety.md, results/regression-diff.md, results/console.html, results/summary.json");
}

await main();
