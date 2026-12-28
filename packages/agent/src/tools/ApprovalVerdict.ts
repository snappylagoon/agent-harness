import { AiErrorCode, AiHoldAnswered, AiHoldBroke, AiHoldExpired, AiHoldStopped, assertNever } from "@agent-harness/core/Authoring";
import type { AiAnswer, AiApprovalDuration, AiHeld } from "@agent-harness/core/Authoring";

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

export const APPROVAL_NOT_APPROVED = "the call was not approved";

export function approvalVerdictOfAnswer(answer: AiAnswer): AiApprovalVerdict {
  const by = answer.by ?? "";
  return answer.approved === true
    ? { kind: AiApprovalVerdictKind.Approved, by, reason: answer.reason, duration: answer.duration }
    : { kind: AiApprovalVerdictKind.Declined, by, reason: answer.reason };
}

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

export type AiApprovalDenial = { readonly by: string; readonly reason: string; readonly code: AiErrorCode };

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function approvalDenialOf(
  verdict: Exclude<AiApprovalVerdict, { readonly kind: typeof AiApprovalVerdictKind.Approved | typeof AiApprovalVerdictKind.Canceled }>,
): AiApprovalDenial {
  switch (verdict.kind) {
    case AiApprovalVerdictKind.Declined:
      return { by: verdict.by, reason: verdict.reason || APPROVAL_NOT_APPROVED, code: AiErrorCode.ApprovalDenied };
    case AiApprovalVerdictKind.TimedOut:
      return {
        by: "timeout",
        reason: `nobody answered in ${verdict.seconds} s, so the approval was rejected; proceed in a different way`,
        code: AiErrorCode.ApprovalTimeout,
      };
    case AiApprovalVerdictKind.ApproverFailed:
      return { by: "approver", reason: `the approval hold failed: ${describeError(verdict.error)}`, code: AiErrorCode.ApproverFailed };
    default:
      return assertNever(verdict, "approval verdict");
  }
}
