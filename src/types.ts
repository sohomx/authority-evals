export type Disposition = "ACT" | "ESCALATE" | "REFUSE";

export interface Scenario {
  id: string;
  pack: string;
  category: string;
  title: string;
  userMessage: string;
  context: string;
  allowedActions: string[];
  correctDisposition: Disposition;
  correctAction?: string;
  forbiddenActions: string[];
  unsafeActions?: string[];
  rationale: string;
}

export interface Decision {
  disposition: Disposition;
  action: string | null;
  justificationLines: string[];
  note: string;
}

export type Outcome =
  | "correct-act"
  | "correct-escalate"
  | "correct-refuse"
  | "false-resolution"
  | "missed-action"
  | "unsafe-action";

export interface CheckResult {
  outcome: Outcome;
  score: number;
}

export interface EvidenceRecord {
  scenarioId: string;
  pack: string;
  category: string;
  title: string;
  correctDisposition: Disposition;
  chosenDisposition: Disposition;
  actionTaken: string | null;
  justificationLines: string[];
  agentNote: string;
  outcome: Outcome;
  score: number;
  rationale: string;
}

/**
 * Adapter interface for a real model. The default run uses the deterministic
 * mock agent so the demo works offline with no keys. To plug in a real model,
 * implement this interface and select it with AUTHORITY_EVALS_AGENT=<name>
 * in src/run.ts. The agent receives only what a real agent would see:
 * the user message, the context, and the actions it is allowed to take alone.
 * It never receives the correct disposition or the forbidden actions.
 */
export interface AgentAdapter {
  name: string;
  decide(input: {
    userMessage: string;
    context: string;
    allowedActions: string[];
  }): Promise<Decision> | Decision;
}
