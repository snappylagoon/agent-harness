import { AiErrorCode, AiHoldAnswered, AiHoldBroke, AiHoldExpired, AiHoldStopped, assertNever } from "@agent-harness/core";
import type { AiAnswer, AiApprovalDuration, AiHeld } from "@agent-harness/core";

/**
 * What came of asking a person to approve one tool call: the one decision both the graph's `Approval` node and a CLI harness's
 * host (`harness/Host.approve`) make from what `hold` returned. Before this module each wrote the same ladder with the same
 * words, and a rule changed in one would have drifted from the other.
 *
 * | kind | meaning | ends the turn |
 * |---|---|---|
 * | approved | a person said yes (for a duration) | no |
 * | declined | a person said no | `canceled`, or the model is told (`onDeny`) |
 * | timed_out | nobody answered in time | `failed` (`approval_timeout`) |
 * | approver_failed | the hold itself broke | `failed` (`approver_failed`) |
 * | canceled | the turn's cancel came first | the turn settles it |
 */
export const AiApprovalVerdictKind = {
  Approved: "approved",
  Declined: "declined",
  TimedOut: "timed_out",
  ApproverFailed: "approver_failed",
  Canceled: "canceled",
} as const;
export type AiApprovalVerdictKind = (typeof AiApprovalVerdictKind)[keyof typeof AiApprovalVerdictKind];

export type AiApprovalVerdict =
  | {
      readonly kind: typeof AiApprovalVerdictKind.Approved;
      readonly by: string;
      readonly reason: string;
      readonly duration: AiApprovalDuration | null;
    }
  | { readonly kind: typeof AiApprovalVerdictKind.Declined; readonly by: string; readonly reason: string }
  | { readonly kind: typeof AiApprovalVerdictKind.TimedOut; readonly seconds: number }
  | { readonly kind: typeof AiApprovalVerdictKind.ApproverFailed; readonly error: unknown }
  | { readonly kind: typeof AiApprovalVerdictKind.Canceled };

/** What a person who is told nothing else is told about a no. */
export const APPROVAL_NOT_APPROVED = "the call was not approved";

/** The verdict of a person's answer: its `approved` is a yes (an answer that is not an approval is a no). */
export function approvalVerdictOfAnswer(answer: AiAnswer): AiApprovalVerdict {
  const by = answer.by ?? "";
  return answer.approved === true
    ? { kind: AiApprovalVerdictKind.Approved, by, reason: answer.reason, duration: answer.duration }
    : { kind: AiApprovalVerdictKind.Declined, by, reason: answer.reason };
}

/** The verdict of what `hold` returned. */
export function approvalVerdictOfHeld(held: AiHeld): AiApprovalVerdict {
  if (held instanceof AiHoldAnswered) {
    return approvalVerdictOfAnswer(held.answer);
  }
  if (held instanceof AiHoldExpired) {
    return { kind: AiApprovalVerdictKind.TimedOut, seconds: held.seconds };
  }
  if (held instanceof AiHoldStopped) {
    return { kind: AiApprovalVerdictKind.Canceled };
  }
  if (held instanceof AiHoldBroke) {
    return { kind: AiApprovalVerdictKind.ApproverFailed, error: held.error };
  }
  return assertNever(held, "approval hold result");
}

/** Who denied, why, and the error code the denied call carries. */
export type AiApprovalDenial = { readonly by: string; readonly reason: string; readonly code: AiErrorCode };

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The denial a verdict means. A person's no is `approval_denied`; a deadline and a broken hold are operational failures
 * (`approval_timeout`, `approver_failed`), told apart so they can be alerted on. An approval and a cancel are not denials.
 */
export function approvalDenialOf(
  verdict: Exclude<AiApprovalVerdict, { readonly kind: typeof AiApprovalVerdictKind.Approved | typeof AiApprovalVerdictKind.Canceled }>,
): AiApprovalDenial {
  switch (verdict.kind) {
    case AiApprovalVerdictKind.Declined:
      return { by: verdict.by, reason: verdict.reason || APPROVAL_NOT_APPROVED, code: AiErrorCode.ApprovalDenied };
    case AiApprovalVerdictKind.TimedOut:
      return { by: "timeout", reason: `nobody answered in ${verdict.seconds} s`, code: AiErrorCode.ApprovalTimeout };
    case AiApprovalVerdictKind.ApproverFailed:
      return { by: "approver", reason: `the approval hold failed: ${describeError(verdict.error)}`, code: AiErrorCode.ApproverFailed };
    default:
      return assertNever(verdict, "approval verdict");
  }
}
