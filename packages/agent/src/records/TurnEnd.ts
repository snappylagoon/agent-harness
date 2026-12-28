import { assertNever } from "@agent-harness/protocol/Never";
import type { AiCallError } from "@agent-harness/core/Authoring";
import type { AiTurnCause } from "./Cause";
import { missingCause } from "./Cause";
import { AiBudgetDimension } from "./Context";
import type { AiBudgetDimension as AiBudgetDimensionType } from "./Context";
import { AiTurnOutcome } from "./Outcome";
import type { AiSuspension } from "./Suspension";

export type AiTurnCompleted = {
  readonly status: typeof AiTurnOutcome.Completed;
  readonly error: null;
  readonly exhaustedBy: null;
  readonly reason: null;
  readonly cause: null;
  readonly suspension: null;
};
export type AiTurnSuspended = {
  readonly status: typeof AiTurnOutcome.Suspended;
  readonly error: null;
  readonly exhaustedBy: null;
  readonly reason: string;
  readonly cause: null;
  readonly suspension: AiSuspension;
};
export type AiTurnFailed = {
  readonly status: typeof AiTurnOutcome.Failed;
  readonly error: AiCallError;
  readonly exhaustedBy: null;
  readonly reason: string | null;
  readonly cause: AiTurnCause;
  readonly suspension: null;
};
export type AiTurnCanceled = {
  readonly status: typeof AiTurnOutcome.Canceled;
  readonly error: null;
  readonly exhaustedBy: null;
  readonly reason: string;
  readonly cause: AiTurnCause;
  readonly suspension: null;
};
export type AiTurnExhausted = {
  readonly status: typeof AiTurnOutcome.Exhausted;
  readonly error: null;
  readonly exhaustedBy: AiBudgetDimensionType;
  readonly reason: string;
  readonly cause: AiTurnCause;
  readonly suspension: null;
};
export type AiTurnEnd = AiTurnCompleted | AiTurnSuspended | AiTurnFailed | AiTurnCanceled | AiTurnExhausted;

const COMPLETED: AiTurnCompleted = Object.freeze({
  status: AiTurnOutcome.Completed,
  error: null,
  exhaustedBy: null,
  reason: null,
  cause: null,
  suspension: null,
});

export const AiTurnEnd = {
  completed: (): AiTurnCompleted => COMPLETED,
  suspended: (suspension: AiSuspension, reason: string): AiTurnSuspended => ({
    status: AiTurnOutcome.Suspended,
    error: null,
    exhaustedBy: null,
    reason,
    cause: null,
    suspension,
  }),
  failed: (error: AiCallError, options: { reason?: string | null; cause?: AiTurnCause | null } = {}): AiTurnFailed => ({
    status: AiTurnOutcome.Failed,
    error,
    exhaustedBy: null,
    reason: options.reason ?? null,
    cause: options.cause ?? missingCause("turn_end.failed"),
    suspension: null,
  }),
  canceled: (reason: string, options: { cause?: AiTurnCause | null } = {}): AiTurnCanceled => ({
    status: AiTurnOutcome.Canceled,
    error: null,
    exhaustedBy: null,
    reason,
    cause: options.cause ?? missingCause("turn_end.canceled"),
    suspension: null,
  }),
  exhausted: (exhaustedBy: AiBudgetDimensionType, options: { reason?: string | null; cause?: AiTurnCause | null } = {}): AiTurnExhausted => ({
    status: AiTurnOutcome.Exhausted,
    error: null,
    exhaustedBy,
    reason: options.reason ?? `${exhaustedBy} spent`,
    cause: options.cause ?? missingCause("turn_end.exhausted"),
    suspension: null,
  }),
} as const;

export type AiTurnEndParts = {
  readonly error?: AiCallError | null;
  readonly exhaustedBy?: AiBudgetDimensionType | null;
  readonly reason?: string | null;
  readonly cause?: AiTurnCause | null;
  readonly suspension?: AiSuspension | null;
};

export function aiTurnEndOf(status: AiTurnOutcome, parts: AiTurnEndParts = {}): AiTurnEnd {
  switch (status) {
    case AiTurnOutcome.Completed:
      return AiTurnEnd.completed();
    case AiTurnOutcome.Suspended: {
      if (parts.suspension === undefined || parts.suspension === null) {
        throw new Error("a suspended turn end carries its suspension");
      }
      return AiTurnEnd.suspended(parts.suspension, parts.reason ?? "suspended");
    }
    case AiTurnOutcome.Failed: {
      if (parts.error === undefined || parts.error === null) {
        throw new Error("a failed turn end carries its error");
      }
      return AiTurnEnd.failed(parts.error, { reason: parts.reason ?? null, cause: parts.cause ?? null });
    }
    case AiTurnOutcome.Canceled:
      return AiTurnEnd.canceled(parts.reason || "canceled", { cause: parts.cause ?? null });
    case AiTurnOutcome.Exhausted: {
      const exhaustedBy = parts.exhaustedBy ?? AiBudgetDimension.Steps;
      return AiTurnEnd.exhausted(exhaustedBy, { reason: parts.reason ?? null, cause: parts.cause ?? null });
    }
    default:
      return assertNever(status, "turn outcome");
  }
}
