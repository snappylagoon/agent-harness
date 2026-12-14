import type { AiCaller, AssertionRecord, AutomationExecutionPolicy, AutomationTarget, ExecutorIdentity, ExecutorRefusalReason, ExecutorResult } from "@agent-harness/core";

export const AutomationRunPhase = { Queued: "queued", Starting: "starting", Running: "running", Stopping: "stopping", Finalizing: "finalizing", Terminal: "terminal" } as const;
export type AutomationRunPhase = typeof AutomationRunPhase[keyof typeof AutomationRunPhase];
export type AutomationOutcome = ExecutorResult["outcome"] | "rejected";
export type AutomationStopReason = "cancelled" | "timed_out" | "grant_revoked" | "executor_lost";
export interface AutomationAttempt extends ExecutorIdentity { workerId: string; leaseUntil: number }
export type AutomationRunState =
  | { phase: "queued" }
  | { phase: "starting" | "running"; attempt: AutomationAttempt }
  | { phase: "stopping"; attempt: AutomationAttempt; reason: AutomationStopReason }
  | { phase: "finalizing"; attempt: AutomationAttempt; outcome: AutomationOutcome; reason: string; exitedAt: number; report: { assertions: readonly AssertionRecord[] } | null }
  | { phase: "terminal"; outcome: AutomationOutcome; reason: string; finishedAt: number; report: { assertions: readonly AssertionRecord[] } | null };

/** Pinned once; source updates, grant changes and retries never rewrite an existing request. */
export interface AutomationRunSnapshot {
  scriptId: string; revision: number; source: string; sourceSha256: string;
  inputs: Readonly<Record<string, unknown>>; grantId: string; grantHash: string;
  target: AutomationTarget; runtimeBundleSha256: string | null; deadlineAt: number; policy: AutomationExecutionPolicy;
}
export interface AutomationRun {
  id: string; tenant: string; sessionId: string; callerId: string; caller: AiCaller; requestId: string; requestHash: string;
  snapshot: AutomationRunSnapshot; state: AutomationRunState; revision: number; attemptSerial: number;
  retryOf: string | null;
  createdAt: number; updatedAt: number;
}
type Fenced = { identity: ExecutorIdentity; workerId: string };
export type AutomationRunEvent =
  | { kind: "denied"; reason: string }
  | { kind: "claim"; workerId: string; attemptId: string; leaseMs: number }
  | ({ kind: "started" } & Fenced)
  | ({ kind: "refused"; reason: ExecutorRefusalReason } & Fenced)
  | { kind: "stop"; reason: AutomationStopReason }
  | ({ kind: "heartbeat"; leaseMs: number } & Fenced)
  | { kind: "lease_expired" }
  | ({ kind: "ended"; outcome: ExecutorResult["outcome"]; cleanup: ExecutorResult["cleanup"] } & Fenced)
  | ({ kind: "exit_confirmed" } & Fenced)
  | ({ kind: "evidence"; assertions: readonly AssertionRecord[] } & Fenced)
  | ({ kind: "finalized"; error?: "artifact_invalid" | "artifact_storage_failed" } & Fenced);

export function automationIdentityMatches(a: ExecutorIdentity, b: ExecutorIdentity): boolean {
  return a.runId === b.runId && a.sessionId === b.sessionId && a.attemptId === b.attemptId && a.leaseEpoch === b.leaseEpoch;
}
const stoppedOutcome = (reason: AutomationStopReason): AutomationOutcome => reason === "timed_out" ? "timed_out" : reason === "executor_lost" ? "lost" : "cancelled";

/**
 * approved grant -> queued -> starting -> running -> finalizing -> terminal
 * active -> stopping -> finalizing only with exact owned exit; no lease expiry can imply exit.
 * Terminal is immutable. Retry creates a new request and requires explicit user intent.
 * First committed stop/result wins; duplicate, wrong-worker and stale-epoch evidence is inert.
 */
export function nextAutomationRun(run: AutomationRun, event: AutomationRunEvent, now: number): AutomationRun {
  const state = run.state;
  if (state.phase === "terminal") return run;
  if ("identity" in event && (!("attempt" in state) || !automationIdentityMatches(state.attempt, event.identity) || state.attempt.workerId !== event.workerId)) return run;
  let next: AutomationRunState = state;
  let attemptSerial = run.attemptSerial;
  const terminal = (outcome: AutomationOutcome, reason: string, report: { assertions: readonly AssertionRecord[] } | null = null): AutomationRunState => ({ phase: "terminal", outcome, reason, finishedAt: now, report });
  const finalizing = (attempt: AutomationAttempt, outcome: AutomationOutcome, reason: string): AutomationRunState => ({ phase: "finalizing", attempt, outcome, reason, exitedAt: now, report: null });
  switch (event.kind) {
    case "denied": if (state.phase === "queued") next = terminal("rejected", event.reason); break;
    case "claim":
      if (state.phase !== "queued" || !event.workerId || !event.attemptId || !Number.isSafeInteger(event.leaseMs) || event.leaseMs < 1 || event.leaseMs > 60_000) break;
      if (now >= run.snapshot.deadlineAt) next = terminal("timed_out", "deadline");
      else { attemptSerial++; next = { phase: "starting", attempt: { runId: run.id, sessionId: run.sessionId, attemptId: event.attemptId, leaseEpoch: attemptSerial, workerId: event.workerId, leaseUntil: now + event.leaseMs } }; }
      break;
    case "started": if (state.phase === "starting") next = { phase: "running", attempt: state.attempt }; break;
    case "refused":
      if (state.phase === "starting") next = terminal("rejected", event.reason);
      // Refusal confirms that this exact start did not launch, even if cancellation won meanwhile.
      else if (state.phase === "stopping") next = terminal(stoppedOutcome(state.reason), state.reason);
      break;
    case "stop":
      if (state.phase === "queued") next = terminal(stoppedOutcome(event.reason), event.reason);
      else if (state.phase === "starting" || state.phase === "running") next = { phase: "stopping", attempt: state.attempt, reason: event.reason };
      break;
    case "heartbeat":
      if ((state.phase === "starting" || state.phase === "running" || state.phase === "stopping") && now < state.attempt.leaseUntil && Number.isSafeInteger(event.leaseMs) && event.leaseMs > 0 && event.leaseMs <= 60_000) next = { ...state, attempt: { ...state.attempt, leaseUntil: now + event.leaseMs } };
      break;
    case "lease_expired":
      if ((state.phase === "starting" || state.phase === "running") && now >= state.attempt.leaseUntil) next = { phase: "stopping", attempt: state.attempt, reason: "executor_lost" };
      break;
    case "ended":
      if (state.phase !== "starting" && state.phase !== "running" && state.phase !== "stopping") break;
      if (event.cleanup !== "exited") next = state.phase === "stopping" ? state : { phase: "stopping", attempt: state.attempt, reason: "executor_lost" };
      else if (state.phase === "stopping") next = finalizing(state.attempt, stoppedOutcome(state.reason), state.reason);
      else next = finalizing(state.attempt, now >= run.snapshot.deadlineAt ? "timed_out" : event.outcome, now >= run.snapshot.deadlineAt ? "deadline" : "executor_result");
      break;
    case "exit_confirmed": if (state.phase === "stopping") next = finalizing(state.attempt, stoppedOutcome(state.reason), state.reason); break;
    case "evidence":
      if (state.phase === "finalizing" && state.report === null && event.assertions.length <= run.snapshot.policy.limits.assertionCount && event.assertions.every(assertion => typeof assertion.title === "string" && assertion.title.length <= 2000 && ["passed", "failed"].includes(assertion.outcome) && Number.isFinite(assertion.durationMs) && assertion.durationMs >= 0)) next = { ...state, report: { assertions: event.assertions.map(assertion => ({ ...assertion })) } };
      break;
    case "finalized": if (state.phase === "finalizing") next = terminal(event.error && state.outcome === "succeeded" ? "failed" : state.outcome, event.error ?? state.reason, state.report); break;
    default: { const exhaustive: never = event; return exhaustive; }
  }
  return next === state ? run : { ...run, state: next, attemptSerial, revision: run.revision + 1, updatedAt: now };
}
