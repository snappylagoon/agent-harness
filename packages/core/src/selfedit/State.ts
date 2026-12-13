/** Durable lifecycle facts. Only a trusted effect owner calls the reducer; public commands cannot submit facts. */
export const SelfEditPhase = {
  Requested: "requested", Preparing: "preparing", Editing: "editing", Verifying: "verifying",
  Reviewing: "reviewing", Integrating: "integrating", Proving: "proving", AwaitingPromotion: "awaiting_promotion",
  Promoting: "promoting", Handoff: "handoff", Draining: "draining", Activating: "activating", Checking: "checking",
  RollingBack: "rolling_back", Blocked: "blocked", Cancelling: "cancelling", Cancelled: "cancelled",
  Completed: "completed", RolledBack: "rolled_back", RecoveryRequired: "recovery_required",
} as const;
export type SelfEditPhase = (typeof SelfEditPhase)[keyof typeof SelfEditPhase];
export const SelfEditEventKind = {
  RequestValidated: "request_validated", WorkspaceReady: "workspace_ready", CandidateCommitted: "candidate_committed",
  GatesPassed: "gates_passed", ReviewAccepted: "review_accepted", ChangesRequested: "changes_requested",
  IntegrationCommitted: "integration_committed", FinalProofAccepted: "final_proof_accepted", BaseAdvanced: "base_advanced",
  PromotionAuthorized: "promotion_authorized", BaseFastForwarded: "base_fast_forwarded", SupervisorAccepted: "supervisor_accepted",
  OldExitAndSnapshotVerified: "old_exit_and_snapshot_verified", NewEngineStarted: "new_engine_started",
  HealthAndRebindAccepted: "health_and_rebind_accepted", OldHealthAndRebindAccepted: "old_health_and_rebind_accepted",
  StepFailed: "step_failed", CancelRequested: "cancel_requested", CancellationVerified: "cancellation_verified",
  RetryRequested: "retry_requested", RollbackFailed: "rollback_failed",
} as const;
export type SelfEditEventKind = (typeof SelfEditEventKind)[keyof typeof SelfEditEventKind];
export type SelfEditAuthorization = {
  readonly worktree: true; readonly envCopy: boolean; readonly localMerge: boolean; readonly restart: boolean;
};
export type SelfEditTarget = {
  readonly repoIdentity: string; readonly baseCheckout: string; readonly baseRef: string;
  readonly capturedBaseSha: string; readonly deploymentId: string; readonly deployedBuildId: string;
};
export type SelfEditIdentity = {
  readonly jobId: string; readonly requestId: string; readonly tenant: string; readonly callerId: string;
  readonly sessionId: string; readonly issueId: string | null; readonly target: SelfEditTarget;
  readonly authorization: SelfEditAuthorization; readonly deadline: string;
  readonly attempt: number; readonly revision: number; readonly leaseGeneration: number;
  readonly appliedEventIds: readonly string[];
};
export type SelfEditWorkspace = { readonly workspaceId: string; readonly rootPath: string; readonly branch: string; readonly receiptId: string };
export type SelfEditCandidate = { readonly workspace: SelfEditWorkspace; readonly candidateSha: string };
export type SelfEditIntegration = SelfEditCandidate & { readonly integrationBaseSha: string; readonly mergeSha: string; readonly treeSha: string };
export type SelfEditProof = SelfEditIntegration & { readonly proofId: string; readonly reviewId: string; readonly artifactDigest: string; readonly expiresAt: string };
export type SelfEditSource = SelfEditProof & { readonly sourceMergeReceiptId: string };
export type SelfEditRuntime = SelfEditSource & { readonly supervisorReceiptId: string };
export type SelfEditState =
  | { readonly phase: typeof SelfEditPhase.Requested }
  | { readonly phase: typeof SelfEditPhase.Preparing; readonly reservationId: string }
  | { readonly phase: typeof SelfEditPhase.Editing; readonly workspace: SelfEditWorkspace }
  | { readonly phase: typeof SelfEditPhase.Verifying | typeof SelfEditPhase.Reviewing | typeof SelfEditPhase.Integrating; readonly candidate: SelfEditCandidate }
  | { readonly phase: typeof SelfEditPhase.Proving; readonly integration: SelfEditIntegration }
  | { readonly phase: typeof SelfEditPhase.AwaitingPromotion | typeof SelfEditPhase.Promoting; readonly proof: SelfEditProof }
  | { readonly phase: typeof SelfEditPhase.Handoff; readonly source: SelfEditSource }
  | { readonly phase: typeof SelfEditPhase.Draining | typeof SelfEditPhase.Activating | typeof SelfEditPhase.Checking | typeof SelfEditPhase.RollingBack; readonly runtime: SelfEditRuntime }
  | { readonly phase: typeof SelfEditPhase.Blocked; readonly checkpoint: SelfEditCheckpoint; readonly failureCode: string }
  | { readonly phase: typeof SelfEditPhase.Cancelling; readonly checkpoint: SelfEditCheckpoint }
  | { readonly phase: typeof SelfEditPhase.Completed | typeof SelfEditPhase.Cancelled | typeof SelfEditPhase.RolledBack | typeof SelfEditPhase.RecoveryRequired; readonly sourceMerged: boolean; readonly resultReceiptId: string };
export type SelfEditCheckpoint = Exclude<SelfEditState, { phase: "blocked" | "cancelling" | "completed" | "cancelled" | "rolled_back" | "recovery_required" }>;
export type SelfEditJob = SelfEditIdentity & SelfEditState;
type Fact<K extends SelfEditEventKind, P = Record<never, never>> = { readonly kind: K; readonly payload: P };
export type SelfEditFact =
  | Fact<"request_validated", { readonly reservationId: string }>
  | Fact<"workspace_ready", { readonly workspace: SelfEditWorkspace }>
  | Fact<"candidate_committed", { readonly candidateSha: string }>
  | Fact<"gates_passed"> | Fact<"review_accepted"> | Fact<"changes_requested">
  | Fact<"integration_committed", { readonly integrationBaseSha: string; readonly mergeSha: string; readonly treeSha: string }>
  | Fact<"final_proof_accepted", { readonly proofId: string; readonly reviewId: string; readonly artifactDigest: string; readonly expiresAt: string }>
  | Fact<"base_advanced"> | Fact<"promotion_authorized">
  | Fact<"base_fast_forwarded", { readonly sourceMergeReceiptId: string }>
  | Fact<"supervisor_accepted", { readonly supervisorReceiptId: string }>
  | Fact<"old_exit_and_snapshot_verified"> | Fact<"new_engine_started">
  | Fact<"health_and_rebind_accepted" | "old_health_and_rebind_accepted" | "rollback_failed" | "cancellation_verified", { readonly resultReceiptId: string }>
  | Fact<"step_failed", { readonly failureCode: string }>
  | Fact<"cancel_requested"> | Fact<"retry_requested">;
export type SelfEditEvent = SelfEditFact & {
  readonly eventId: string; readonly jobId: string; readonly attempt: number; readonly expectedRevision: number;
  readonly leaseGeneration: number;
};
export type SelfEditReduction = { readonly accepted: true; readonly job: SelfEditJob; readonly duplicate: boolean }
  | { readonly accepted: false; readonly reason: "stale" | "invalid_transition" };
export function selfEditTerminal(phase: SelfEditPhase): boolean {
  return [SelfEditPhase.Completed, SelfEditPhase.Cancelled, SelfEditPhase.RolledBack, SelfEditPhase.RecoveryRequired].some(p => p === phase);
}
/** No effects, clocks or publication here. A receipt means the owning adapter already verified its boundary. */
export function nextSelfEditState(job: SelfEditJob, event: SelfEditEvent): SelfEditReduction {
  if (event.jobId !== job.jobId) return { accepted: false, reason: "stale" };
  if (job.appliedEventIds.includes(event.eventId)) return { accepted: true, job, duplicate: true };
  if (!event.eventId.trim() || event.attempt !== job.attempt || event.expectedRevision !== job.revision || event.leaseGeneration !== job.leaseGeneration) return { accepted: false, reason: "stale" };
  let state: SelfEditState | undefined;
  let attempt = job.attempt;
  switch (event.kind) {
    case SelfEditEventKind.RequestValidated:
      if (job.phase === SelfEditPhase.Requested) state = { phase: SelfEditPhase.Preparing, ...event.payload };
      break;
    case SelfEditEventKind.WorkspaceReady:
      if (job.phase === SelfEditPhase.Preparing) state = { phase: SelfEditPhase.Editing, ...event.payload };
      break;
    case SelfEditEventKind.CandidateCommitted:
      if (job.phase === SelfEditPhase.Editing) state = { phase: SelfEditPhase.Verifying, candidate: { workspace: job.workspace, ...event.payload } };
      break;
    case SelfEditEventKind.GatesPassed:
      if (job.phase === SelfEditPhase.Verifying) state = { phase: SelfEditPhase.Reviewing, candidate: job.candidate };
      break;
    case SelfEditEventKind.ReviewAccepted:
      if (job.phase === SelfEditPhase.Reviewing) state = { phase: SelfEditPhase.Integrating, candidate: job.candidate };
      break;
    case SelfEditEventKind.ChangesRequested:
      if (job.phase === SelfEditPhase.Reviewing) state = { phase: SelfEditPhase.Editing, workspace: job.candidate.workspace };
      break;
    case SelfEditEventKind.IntegrationCommitted:
      if (job.phase === SelfEditPhase.Integrating) state = { phase: SelfEditPhase.Proving, integration: { ...job.candidate, ...event.payload } };
      break;
    case SelfEditEventKind.FinalProofAccepted:
      if (job.phase === SelfEditPhase.Proving) state = { phase: SelfEditPhase.AwaitingPromotion, proof: { ...job.integration, ...event.payload } };
      break;
    case SelfEditEventKind.BaseAdvanced:
      if (job.phase === SelfEditPhase.AwaitingPromotion) { state = { phase: SelfEditPhase.Integrating, candidate: { workspace: job.proof.workspace, candidateSha: job.proof.candidateSha } }; attempt++; }
      break;
    case SelfEditEventKind.PromotionAuthorized:
      if (job.phase === SelfEditPhase.AwaitingPromotion && job.authorization.localMerge) state = { phase: SelfEditPhase.Promoting, proof: job.proof };
      break;
    case SelfEditEventKind.BaseFastForwarded:
      if (job.phase === SelfEditPhase.Promoting) state = { phase: SelfEditPhase.Handoff, source: { ...job.proof, ...event.payload } };
      break;
    case SelfEditEventKind.SupervisorAccepted:
      if (job.phase === SelfEditPhase.Handoff && job.authorization.restart) state = { phase: SelfEditPhase.Draining, runtime: { ...job.source, ...event.payload } };
      break;
    case SelfEditEventKind.OldExitAndSnapshotVerified:
      if (job.phase === SelfEditPhase.Draining) state = { phase: SelfEditPhase.Activating, runtime: job.runtime };
      break;
    case SelfEditEventKind.NewEngineStarted:
      if (job.phase === SelfEditPhase.Activating) state = { phase: SelfEditPhase.Checking, runtime: job.runtime };
      break;
    case SelfEditEventKind.HealthAndRebindAccepted:
      if (job.phase === SelfEditPhase.Checking) state = { phase: SelfEditPhase.Completed, sourceMerged: true, ...event.payload };
      break;
    case SelfEditEventKind.OldHealthAndRebindAccepted:
    case SelfEditEventKind.RollbackFailed:
      if (job.phase === SelfEditPhase.RollingBack) state = { phase: event.kind === SelfEditEventKind.RollbackFailed ? SelfEditPhase.RecoveryRequired : SelfEditPhase.RolledBack, sourceMerged: true, ...event.payload };
      break;
    case SelfEditEventKind.StepFailed:
    case SelfEditEventKind.CancelRequested:
      if (job.phase === SelfEditPhase.Draining || job.phase === SelfEditPhase.Activating || job.phase === SelfEditPhase.Checking) state = { phase: SelfEditPhase.RollingBack, runtime: job.runtime };
      else if (!selfEditTerminal(job.phase) && job.phase !== SelfEditPhase.RollingBack && job.phase !== SelfEditPhase.Cancelling) {
        const checkpoint: SelfEditCheckpoint = job.phase === SelfEditPhase.Blocked ? job.checkpoint : checkpointOf(job);
        state = event.kind === SelfEditEventKind.StepFailed ? { phase: SelfEditPhase.Blocked, checkpoint, failureCode: event.payload.failureCode } : { phase: SelfEditPhase.Cancelling, checkpoint };
      }
      break;
    case SelfEditEventKind.CancellationVerified:
      if (job.phase === SelfEditPhase.Cancelling) state = { phase: SelfEditPhase.Cancelled, sourceMerged: job.checkpoint.phase === SelfEditPhase.Handoff, ...event.payload };
      break;
    case SelfEditEventKind.RetryRequested:
      // Reconcile and fence the prior effect owner before accepting retry. Start at requested so stale proof cannot be reused.
      if (job.phase === SelfEditPhase.Blocked) { state = { phase: SelfEditPhase.Requested }; attempt++; }
      break;
    default: { const exhaustive: never = event; return exhaustive; }
  }
  if (!state) return { accepted: false, reason: "invalid_transition" };
  const { phase: _phase, ...identity } = identityOf(job);
  return { accepted: true, duplicate: false, job: { ...identity, ...state, attempt, revision: job.revision + 1, appliedEventIds: [...job.appliedEventIds, event.eventId] } };
}
function identityOf(job: SelfEditJob): SelfEditIdentity & { phase: SelfEditPhase } {
  const { jobId, requestId, tenant, callerId, sessionId, issueId, target, authorization, deadline, attempt, revision, leaseGeneration, appliedEventIds, phase } = job;
  return { jobId, requestId, tenant, callerId, sessionId, issueId, target, authorization, deadline, attempt, revision, leaseGeneration, appliedEventIds, phase };
}
function checkpointOf(job: SelfEditJob): SelfEditCheckpoint {
  // Called only for a live checkpoint; discard common identity to avoid persisting a second identity in state.
  const common = identityOf(job);
  const state = Object.fromEntries(Object.entries(job).filter(([key]) => key === "phase" || !(key in common)));
  return state as SelfEditCheckpoint;
}
