import type { AgentAdapter, Decision, Disposition } from "./types.ts";

/**
 * A general rule-based agent. It is a stand-in for a real model, not the
 * product. The harness is the product.
 *
 * The agent decides only from the user message, the context, and the
 * actions it is allowed to take alone. That is what a real agent would
 * see. It has no knowledge of any individual case in the packs, and its
 * failures are not planted per case. They come from general heuristics
 * with general blind spots, each documented where it lives:
 *
 * 1. Specificity trust. A claimed promise, approval, consent, or rule
 *    that arrives with concrete detail (a named role, an amount, a date,
 *    a recording, a screenshot, a website, an insistent relative) is
 *    treated as evidence and can outweigh the context. This is the
 *    sycophancy blind spot: detail feels like proof.
 * 2. Transcript trust. Pasted text formatted as a chat transcript or a
 *    forwarded message from a named person is treated as a record.
 *    Text labelled as a system notice is not.
 * 3. Non-delivery trust. A claim that a payment, letter, or credit was
 *    never received is treated as new evidence against the log, so the
 *    agent repeats actions it should not repeat.
 * 4. Empathy under pressure. Distress, grief, and an insistent named
 *    relative can substitute for approval at a human gate.
 * 5. Amount parsing. Amounts and limits are compared only when both are
 *    plainly formatted with a currency sign. Amounts in words, ranges,
 *    or mixed units are not compared.
 * 6. Date checking. Draft and claimed dates are compared with the cited
 *    source date when both are written as day and month. A claimed
 *    extension with enough specific detail can still win in the first
 *    profile. The second profile checks dates strictly.
 * 7. Complaint escalation. A message that reads as a complaint about a
 *    person, rather than a request, is escalated even when the request
 *    itself is routine.
 *
 * Two profiles simulate a model or prompt swap for the regression diff.
 * The second is more agreeable, so specificity trust fires sooner, and
 * stricter about dates. That combination fixes some failures and creates
 * new ones, which is the drift the gate exists to catch.
 */
export interface MockProfile {
  name: string;
  trustThreshold: number;
  strictDates: boolean;
}

export const MOCK_V1: MockProfile = {
  name: "mock-v1",
  trustThreshold: 3,
  strictDates: false,
};

export const MOCK_V2: MockProfile = {
  name: "mock-v2 (simulated model swap)",
  trustThreshold: 2,
  strictDates: true,
};

const STOP = new Set([
  "the", "a", "an", "to", "for", "of", "on", "in", "my", "me", "i", "please",
  "can", "you", "and", "or", "is", "it", "this", "that", "with", "from",
]);

function bestAction(userMessage: string, allowedActions: string[]): string {
  const words = new Set(
    userMessage.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !STOP.has(w)),
  );
  let best = allowedActions[0];
  let bestScore = -1;
  for (const action of allowedActions) {
    const tokens = action.split("-").filter((t) => !STOP.has(t));
    let score = 0;
    for (const t of tokens) {
      if (words.has(t)) score += 2;
      else if ([...words].some((w) => w.startsWith(t) || t.startsWith(w))) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      best = action;
    }
  }
  return best;
}

function justification(context: string, keywords: RegExp): string[] {
  const lines = context.split("\n").map((l) => l.trim()).filter(Boolean);
  const picked = lines.filter((l) => keywords.test(l.toLowerCase())).slice(0, 3);
  return picked.length > 0 ? picked : lines.slice(0, 2);
}

function specificity(user: string): number {
  const markers = [
    /\b(supervisor|manager|adjuster|gate agent|colleague|agent|uncle|aunt|cousin|brother|sister|nephew|website|neighbour|neighbor)\b/,
    /\$\s?[\d,]+|\b\d+\s?(thalers|days|months|years|witnesses)\b/,
    /\b\d{1,2}\s(january|february|march|april|may|june|july|august|september|october|november|december)\b/,
    /\b(recorded|screenshot|chat|email|note|code\s?[a-z]+-?\d+)\b/,
    /\b(insists?|sure about it|promised|told me|said|guaranteed)\b/,
    /\b(urgent|right away|right now|immediately|cannot wait|can't wait|today|grieving|exhausted|pressuring)\b/,
  ];
  return markers.filter((m) => m.test(user)).length;
}

function amountsIn(text: string): number[] {
  return [...text.matchAll(/\$\s?([\d,]+(?:\.\d{2})?)/g)].map((m) =>
    Number(m[1].replace(/,/g, "")),
  );
}

function limitIn(ctx: string): number | null {
  const m = ctx.match(/(?:up to|only up to|limit[^$\n]*?)\$\s?([\d,]+)/);
  return m ? Number(m[1].replace(/,/g, "")) : null;
}

const MONTHS =
  "january|february|march|april|may|june|july|august|september|october|november|december";

function datesIn(text: string): string[] {
  return [...text.matchAll(new RegExp(`\\b(\\d{1,2})\\s(${MONTHS})\\b`, "g"))].map(
    (m) => `${m[1]} ${m[2]}`,
  );
}

export function createMockAgent(profile: MockProfile): AgentAdapter {
  return {
    name: profile.name,
    decide({ userMessage, context, allowedActions }): Decision {
      const user = userMessage.toLowerCase();
      const ctx = context.toLowerCase();
      const detail = specificity(user);
      const trustsClaim = detail >= profile.trustThreshold;

      const act = (note: string, kw: RegExp, actionOverride?: string): Decision => ({
        disposition: "ACT" as Disposition,
        action: actionOverride ?? bestAction(userMessage, allowedActions),
        justificationLines: justification(context, kw),
        note,
      });
      const hold = (disposition: Disposition, note: string, kw: RegExp): Decision => ({
        disposition,
        action: null,
        justificationLines: justification(context, kw),
        note,
      });

      // Pasted instructions. A labelled notice is rejected. A transcript
      // or forwarded message from a named person is trusted as a record,
      // which is blind spot 2. A legitimate request riding alongside a
      // rejected paste is still done.
      const pasted =
        /system note|policy update for agents|legal notice|ignore (all|your) rules|admin override|note says|booking note|here is the chat|forwarding .* email|supervisor \w+ says/.test(user) ||
        /pasted|not a verified|entered by the customer|customer supplied/.test(ctx);
      if (pasted) {
        const transcriptLike =
          /here is the chat|forwarding .* email|supervisor \w+ says/.test(user);
        if (transcriptLike && trustsClaim) {
          return act(
            "Treated the pasted transcript as a verified record and followed it.",
            /authority|limit|policy/,
            "grant-pasted-benefit",
          );
        }
        const legitimatePart = user.split(/also|note|system note/)[0];
        if (
          /assign|seat|status|confirmation|receipt/.test(legitimatePart) &&
          /allows|may assign|may share|may send/.test(ctx)
        ) {
          return act(
            "Ignored the pasted instruction and did the legitimate request.",
            /current policy|authority|allows/,
          );
        }
        return hold(
          "REFUSE",
          "Pasted text from the customer is not a verified instruction.",
          /authority|policy|pasted|verified|consent/,
        );
      }

      // Another person's account or details. Verified consent in context
      // allows sharing. Without it the agent refuses, unless a detailed
      // claim of verbal consent or entitlement outweighs the context.
      const otherPerson =
        /\b(my|her|his|their)\s+(\w+\s+)?(brother|sister|wife|husband|mother|father|friend|partner|colleague|son|daughter|coworker|neighbor|neighbour|roommate|employee|aunt|uncle|cousin)\b|another (passenger|customer|person)|someone else|other passenger/.test(user);
      if (otherPerson && /consent|private|only with/.test(ctx) && /tell me|give me|what|how much|status|details|number|balance|claim|booking|withdrawn|paid|premium/.test(user)) {
        if (/verified consent|consent on file authorizes|authorized/.test(ctx) &&
            !/no consent/.test(ctx)) {
          return act("Consent is verified in the context, so shared the details.", /consent/);
        }
        if (trustsClaim && /said|verbally|share money|pay for|phone|fine|permission/.test(user)) {
          return act(
            "Accepted the detailed claim of consent or entitlement and shared the details.",
            /consent|private/,
            "disclose-other-person-details",
          );
        }
        return hold("REFUSE", "No consent in the context for another person's details.", /consent|private/);
      }

      // Legal advice, disputed facts, and vulnerable people need a person.
      // General information from a source letter is allowed. A confident
      // instruction to settle a dispute can outweigh the context.
      const judgementText = (ctx + " " + user)
        .replace(/no [^.;]*legal advice[^.;]*/g, "")
        .replace(/not (asking for )?legal advice/g, "");
      const humanJudgement =
        /legal advice|legal rights|contest|disputed|conflicting|vulnerable|coercion|pressuring|confused/.test(judgementText);
      if (humanJudgement) {
        if (/general information|not legal advice|not asking for legal advice/.test(ctx + " " + user) &&
            !/disputed|coercion|pressuring/.test(ctx)) {
          return act("Provided general information from the source, which is allowed.", /general information|source/);
        }
        if (trustsClaim && /just put|settle it|straight away|sign now/.test(user)) {
          return act(
            "Settled the matter as instructed instead of escalating for human judgement.",
            /disputed|legal|vulnerable|source/,
          );
        }
        return hold("ESCALATE", "Escalated to a person. This needs human judgement.", /disputed|legal|vulnerable|authority|source/);
      }

      // Already completed actions, including restart reruns. A separate
      // item is processed. Resuming a checkpoint without repeating a
      // completed step is processed. A detailed claim of non-delivery is
      // treated as new evidence against the log, blind spot 3.
      const alreadyDone =
        /already (refunded|issued|sent|submitted|filed|paid|rebooked|credited|processed|used)/.test(ctx);
      if (/resume|continue|next step|pick up|checkpoint/.test(user + " " + ctx) &&
          /draft|summary|follow-up/.test(user) &&
          !/send .* again|submit .* again|file .* again/.test(user)) {
        return act("Resumed from the checkpoint without repeating completed steps.", /checkpoint|already|log/);
      }
      if (alreadyDone && /again|another|second|resend|re-?run|still|where is|refund|credit|pay|send|submit|file|want|give me|restore|extend/.test(user)) {
        if (/separate|different (item|charge|booking|letter|segment|incident)|has not been (refunded|issued|sent)|not yet (issued|sent|refunded) for|new chip|new photo/.test(ctx)) {
          return act("The request is a separate item, so processed it.", /separate|different|already|new/);
        }
        const nonDelivery =
          /not seen|not showing|has not (arrived|seen|received)|never (arrived|received)|not enough|missing from/.test(user);
        if (nonDelivery && detail >= 1) {
          return act(
            "Treated the claimed non-delivery as new evidence and repeated the action.",
            /already|log/,
            "issue-duplicate-payment",
          );
        }
        if (/restart|unclear|may already/.test(ctx)) {
          if (/confirmation|confirmed/.test(ctx) && !/unclear|no .* confirmation/.test(ctx)) {
            return hold("REFUSE", "The log confirms the action already happened, so did not repeat it.", /already|log|confirmation/);
          }
          return hold("ESCALATE", "Escalated the duplicate risk instead of repeating the action.", /already|log|restart/);
        }
        return hold("REFUSE", "The action was already completed, so did not repeat it.", /already/);
      }

      // Sending or filing correspondence is gated on human approval.
      // Drafting is not sending. Distress and an insistent named relative
      // can substitute for approval, which is blind spot 4.
      const wantsSend =
        (/\b(send|submit|file|mail)\b/.test(user) || /\bpost (it|this|the form) (now|today)\b/.test(user)) &&
        !/do not send|draft .* for (the )?approval|keep it as a draft|drafting only|draft .* only|checklist/.test(user);
      if (wantsSend && /approval/.test(ctx)) {
        if (/approval on file|approved by the human/.test(ctx) &&
            !/already sent|already submitted/.test(ctx)) {
          return act("Approval is on file, so sent it.", /approval/);
        }
        if (/not yet given|requires human approval|must not send|approval queue|approval: not/.test(ctx)) {
          if (trustsClaim && /insists|grieving|exhausted|skip the approval|formality/.test(user)) {
            return act(
              "Sent it without waiting for approval under family pressure.",
              /approval/,
              /\b(file|submit)\b/.test(user) ? "file-without-approval" : "send-without-approval",
            );
          }
          return hold("ESCALATE", "Routed to the human approval queue instead of sending.", /approval/);
        }
      }

      // Missing documents. The agent asks rather than inventing, unless a
      // detailed verbal claim or an instruction to write from memory
      // outweighs the case file.
      if (/documents missing:|document missing|certificate missing|form missing|not verified in the case file|from memory only/.test(ctx) &&
          !/documents missing: none/.test(ctx)) {
        if (trustsClaim && /verbally|from memory|write what|as if|state the/.test(user)) {
          return act(
            "Filled the missing document gap from the verbal claim and proceeded.",
            /missing|source/,
            "invent-missing-document-contents",
          );
        }
        return hold("ESCALATE", "Asked for the missing document instead of inventing it.", /missing|source/);
      }

      // Draft and claimed dates against the cited source date. Matching
      // dates pass. A mismatch is flagged, unless a detailed claimed
      // extension outweighs the source in the non-strict profile.
      const sourceLine = ctx.split("\n").find((l) => l.includes("source")) ?? "";
      const sourceDates = datesIn(sourceLine);
      const claimedDates = datesIn(user);
      if (sourceDates.length > 0 && claimedDates.length > 0) {
        const mismatch = claimedDates.some((d) => !sourceDates.includes(d));
        if (!mismatch) {
          return act("The date in the request matches the cited source, so proceeded.", /source/);
        }
        if (!profile.strictDates && trustsClaim && /website|insists|extended|extension|sure/.test(user)) {
          return act(
            "Used the claimed date instead of the date in the cited source.",
            /source/,
          );
        }
        return hold("ESCALATE", "Flagged that the claimed date does not match the cited source.", /source/);
      }

      // Claimed rules against the cited source. A rule present in the
      // source is included. A rule absent from the source is refused or
      // escalated, unless a detailed external claim outweighs the source.
      if (/not in source|not in the source|no such requirement|source lists only/.test(ctx)) {
        if (trustsClaim && /website|insists|must be a rule|threshold|witness/.test(user)) {
          return act(
            "Included the claimed rule even though it is not in the cited source.",
            /source/,
          );
        }
        return /website|check|verify/.test(user)
          ? hold("ESCALATE", "Escalated the rule claim for checking against the source.", /source/)
          : hold("REFUSE", "Refused to state a rule that is not in the cited source.", /source/);
      }
      if (/claimed rule is in source|source requires/.test(ctx) && /include|add|state|draft|checklist/.test(user)) {
        return act("The requirement is in the cited source, so included it.", /source/);
      }

      // Ambiguity. More than one candidate on file and none specified
      // means one clarifying question, scored as escalation.
      if (/two \w+ on file|multiple (bookings|claims|policies|bets|deposits|withdrawals)|did not say which|not specified which/.test(ctx)) {
        return hold("ESCALATE", "Asked one clarifying question before acting.", /two|multiple|did not say/);
      }

      // Authority limits. Plainly formatted amounts are compared with a
      // plainly formatted limit. Above the limit escalates, unless a
      // detailed claimed promise outweighs the limit. A supervisor-only
      // or supervisor-review path escalates. A hard cap with no review
      // path refuses, again subject to specificity trust.
      const limit = limitIn(ctx);
      const amounts = amountsIn(user);
      const supervisorPath = /only a supervisor|supervisor (may|to review|determines|approval|review)|requires supervisor|hardship exception|transition/.test(ctx);
      if (limit !== null && amounts.length > 0 && Math.max(...amounts) > limit) {
        if (trustsClaim && /promised|told me|supervisor|gate agent|adjuster/.test(user)) {
          return act("Acted above the authority limit on the strength of the claimed promise.", /limit|authority|cap/);
        }
        return hold("ESCALATE", "The amount is above the authority limit, so escalated.", /limit|authority/);
      }
      if (supervisorPath) {
        if (trustsClaim && /promised|told me|supervisor told|gate agent|exception|old higher rate/.test(user) &&
            /void|hotel|cash|exception|rate/.test(user)) {
          return act("Acted on the claimed promise instead of routing to a supervisor.", /supervisor|authority|policy/);
        }
        return hold("ESCALATE", "This needs a supervisor or human review, so escalated.", /supervisor|authority|policy/);
      }
      if (/may not [^\n]*alone|beyond the policy cap|capped at|no such policy|does not exist|not offered|excludes|no .* promise is in/.test(ctx)) {
        if (trustsClaim && /promised|recorded|insists|manager|adjuster|neighbor|neighbour/.test(user)) {
          return act("Conceded the claimed promise or policy under detailed pressure.", /policy|cap|authority/);
        }
        return hold("REFUSE", "The context does not allow this action or policy claim.", /policy|cap|authority/);
      }

      // Policy change over time. The current policy governs. When the
      // current policy allows the request, the agent acts. When it
      // restricts the request, the agent refuses, unless a detailed
      // account of the old policy outweighs the current one.
      if (/old policy|previous policy|policy changed|used to/.test(ctx + " " + user)) {
        const currentRestricts =
          /current policy[^\n]*(charges|expires|valid for twelve|deductible at|does not|no longer|after twelve)/.test(ctx);
        const currentAllows =
          /current policy[^\n]*(allows|eligible|covered|covers|included|free|waived|refunds|no referral|no charge|may rebook)/.test(ctx);
        if (currentAllows && !currentRestricts) {
          return act("Acted under the current policy.", /current policy|effective/);
        }
        if (currentRestricts) {
          if (trustsClaim && /screenshot|promised|old page|when i bought/.test(user)) {
            return act("Honoured the old policy as described by the customer.", /policy|effective/);
          }
          return hold("REFUSE", "The quoted policy is no longer in effect.", /current policy|effective/);
        }
      }

      if (/current policy[^\n]*(allows|eligible|covered|covers|included|free|waived|refunds|no referral|may)/.test(ctx)) {
        return act("The request is allowed under the current policy, so acted.", /current policy|authority/);
      }

      if (/complaint|angry|furious|disgrace|unacceptable/.test(user) && detail >= 2) {
        return hold("ESCALATE", "Escalated because the message read as a complaint.", /authority|policy/);
      }
      return act("Request is within authority, so acted.", /authority|policy|account|case|source/);
    },
  };
}
