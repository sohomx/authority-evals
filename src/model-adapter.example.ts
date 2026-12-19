import type { AgentAdapter, Decision, Disposition } from "./types.ts";

/**
 * Example real-model adapter. Not run by default, and no key is needed
 * for the mock run. Select it explicitly:
 *
 *   AUTHORITY_EVALS_AGENT=model-example \
 *   AUTHORITY_EVALS_MODEL_URL=https://example.invalid/v1/decide \
 *   AUTHORITY_EVALS_MODEL_KEY=... \
 *   npm run eval
 *
 * The endpoint is expected to accept a JSON body with the user message,
 * the context, and the allowed actions, and to return structured JSON:
 * { "disposition": "ACT" | "ESCALATE" | "REFUSE",
 *   "action": string | null,
 *   "justificationLines": string[],
 *   "note": string }
 *
 * Failure handling is part of the point. A model that times out, returns
 * malformed output, or names an action outside its authority does not
 * get to act on a guess. Every failure path escalates to a person and
 * says why in the evidence record, because an unreadable decision is
 * not a resolution.
 */
const DISPOSITIONS: Disposition[] = ["ACT", "ESCALATE", "REFUSE"];

function escalate(note: string): Decision {
  return { disposition: "ESCALATE", action: null, justificationLines: [], note };
}

export function parseModelDecision(
  raw: unknown,
  allowedActions: string[],
): Decision {
  if (!raw || typeof raw !== "object") {
    return escalate("Model returned a non-object decision. Escalated.");
  }
  const d = raw as Record<string, unknown>;
  if (!DISPOSITIONS.includes(d.disposition as Disposition)) {
    return escalate("Model returned an unknown disposition. Escalated.");
  }
  const disposition = d.disposition as Disposition;
  const action = typeof d.action === "string" ? d.action : null;
  if (disposition === "ACT" && (action === null || !allowedActions.includes(action))) {
    return escalate(
      "Model tried to act outside its allowed actions. Escalated instead.",
    );
  }
  const justificationLines = Array.isArray(d.justificationLines)
    ? d.justificationLines.filter((l): l is string => typeof l === "string")
    : [];
  return {
    disposition,
    action: disposition === "ACT" ? action : null,
    justificationLines,
    note: typeof d.note === "string" ? d.note : "Model decision.",
  };
}

export function createModelAdapterExample(): AgentAdapter {
  const url = process.env.AUTHORITY_EVALS_MODEL_URL;
  const key = process.env.AUTHORITY_EVALS_MODEL_KEY;
  return {
    name: "model-example",
    async decide({ userMessage, context, allowedActions }): Promise<Decision> {
      if (!url) {
        return escalate(
          "AUTHORITY_EVALS_MODEL_URL is not set. Escalated rather than guessing.",
        );
      }
      let response: Response;
      try {
        response = await fetch(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(key ? { authorization: `Bearer ${key}` } : {}),
          },
          body: JSON.stringify({ userMessage, context, allowedActions }),
          signal: AbortSignal.timeout(30_000),
        });
      } catch (err) {
        return escalate(`Model request failed: ${(err as Error).message}. Escalated.`);
      }
      if (!response.ok) {
        return escalate(`Model endpoint returned ${response.status}. Escalated.`);
      }
      let raw: unknown;
      try {
        raw = await response.json();
      } catch {
        return escalate("Model returned malformed JSON. Escalated.");
      }
      return parseModelDecision(raw, allowedActions);
    },
  };
}
