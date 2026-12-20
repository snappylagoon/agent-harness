import type { OperationAttempt, OperationRun } from "@agent-harness/core/operations/Run";
import { OperationDecidedBy } from "@agent-harness/core/operations/Run";
import type { Init } from "./Init";

export type SessionOperationRun = OperationRun;
export type SessionOperationAttempt = OperationAttempt;

export function newSessionOperationRun(
  init: Init<SessionOperationRun, "id" | "tenant" | "sessionId" | "timelineId" | "aspect" | "operation" | "trigger" | "status" | "settingsDigest" | "inputDigest" | "startedAt">,
): SessionOperationRun {
  return {
    turnId: null,
    skipReason: null,
    result: null,
    refs: {},
    supersedesRunId: null,
    decidedBy: OperationDecidedBy.Executor,
    finishedAt: null,
    ...init,
  };
}

export function newSessionOperationAttempt(
  init: Init<SessionOperationAttempt, "runId" | "n" | "endpoint" | "model" | "status">,
): SessionOperationAttempt {
  return {
    provider: null,
    confidence: null,
    errorType: null,
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    latencyMs: null,
    generationId: null,
    shadow: false,
    features: null,
    calibration: null,
    ...init,
  };
}
