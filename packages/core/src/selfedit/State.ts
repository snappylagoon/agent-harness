import { z } from "zod";
import { AiCallerKind, AiCallerSchema, type AiCaller } from "../Caller";
import { SelfEditCreateSchema } from "./Request";
import { JsonValueSchema } from "../Base";
import type { SelfEditExecutionMode, SelfEditCommandPurpose } from "@agent-harness/protocol";
export { SelfEditExecutionMode, SelfEditCommandPurpose } from "@agent-harness/protocol";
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
  SupervisorRecoveryRequired: "supervisor_recovery_required",
  OldExitAndSnapshotVerified: "old_exit_and_snapshot_verified", NewEngineStarted: "new_engine_started",
  HealthAndRebindAccepted: "health_and_rebind_accepted", OldHealthAndRebindAccepted: "old_health_and_rebind_accepted",
  StepFailed: "step_failed", CancelRequested: "cancel_requested", CancellationVerified: "cancellation_verified",
  BuilderBound: "builder_bound", ReviewerBound: "reviewer_bound",
  ParentPolicyCaptured: "parent_policy_captured",
  ParentTurnBound: "parent_turn_bound",
  EffectsReconciled: "effects_reconciled", SourceReconciled: "source_reconciled",
  RetryRequested: "retry_requested", RollbackFailed: "rollback_failed",
} as const;
export type SelfEditEventKind = (typeof SelfEditEventKind)[keyof typeof SelfEditEventKind];
export const SelfEditRunRole = { Builder: "builder", Reviewer: "reviewer" } as const;
export type SelfEditRunRole = (typeof SelfEditRunRole)[keyof typeof SelfEditRunRole];
export const SelfEditUsageRole = { ...SelfEditRunRole, FinalReviewer: "final_reviewer" } as const;
export type SelfEditUsageRole = (typeof SelfEditUsageRole)[keyof typeof SelfEditUsageRole];
export const SELF_EDIT_USAGE_MAX_PARENTS = 1024;
export const SELF_EDIT_USAGE_MAX_CHILDREN = 4096;
export type SelfEditAuthorization = {
  readonly worktree: true; readonly envCopy: boolean; readonly localMerge: boolean; readonly restart: boolean;
  readonly executionMode: SelfEditExecutionMode;
  readonly commands: readonly SelfEditCommandScope[];
};
export type SelfEditCommandScope = { readonly purpose: SelfEditCommandPurpose; readonly argv: readonly string[]; readonly timeoutMs: number };
export type SelfEditTarget = {
  readonly repoIdentity: string; readonly baseCheckout: string; readonly baseRef: string;
  readonly capturedBaseSha: string; readonly deploymentId: string; readonly deployedBuildId: string;
};
export const SelfEditParentPolicyState = { Uncaptured: "uncaptured", Captured: "captured" } as const;
export type SelfEditParentPolicyPin = { readonly parentTurnId: string; readonly startAttempt: number; readonly policyDigest: string };
export type SelfEditParentPolicyRef = { readonly state: typeof SelfEditParentPolicyState.Uncaptured }
  | ({ readonly state: typeof SelfEditParentPolicyState.Captured } & SelfEditParentPolicyPin);
export type SelfEditIdentity = {
  readonly jobId: string; readonly requestId: string; readonly tenant: string; readonly callerId: string;
  readonly callerKind: AiCaller["kind"]; readonly parentPolicy: SelfEditParentPolicyRef;
  readonly sessionId: string; readonly issueId: string | null; readonly target: SelfEditTarget;
  readonly authorization: SelfEditAuthorization; readonly deadline: string;
  readonly attempt: number; readonly revision: number; readonly leaseGeneration: number;
  readonly leaseReceiptId: string | null;
  readonly appliedEventIds: readonly string[];
  /** Absent on legacy jobs: never infer empty history from absence. Private, omitted from public projection. */
  readonly usageProvenance?: SelfEditUsageProvenance;
};
export type SelfEditWorkspace = { readonly workspaceId: string; readonly rootPath: string; readonly branch: string; readonly receiptId: string };
export type SelfEditTrialWorkspace = Omit<SelfEditWorkspace, "branch"> & { readonly branch: null };
/** Existing delegate/session/turn identities, committed before its runner can execute the first operation. */
export type SelfEditChildBinding = {
  readonly childSessionId: string; readonly childTurnId: string; readonly parentTurnId: string; readonly parentCallId: string;
  readonly projectId: string; readonly workspaceId: string; readonly issueId: string;
};
export type SelfEditUsageParent = { readonly attempt: number; readonly parentTurnId: string; readonly startAttempt: number; readonly worker: string;
  readonly process: { readonly pid: number; readonly createdAt: string } };
export type SelfEditUsageChild = { readonly attempt: number; readonly role: SelfEditUsageRole; readonly binding: SelfEditChildBinding };
export type SelfEditUsageProvenance = { readonly parents: readonly SelfEditUsageParent[]; readonly children: readonly SelfEditUsageChild[] };
export const SelfEditChildState = { Unbound: "unbound", Bound: "bound" } as const;
export type SelfEditChild = { readonly state: typeof SelfEditChildState.Unbound }
  | { readonly state: typeof SelfEditChildState.Bound; readonly binding: SelfEditChildBinding };
export type SelfEditCandidate = { readonly workspace: SelfEditWorkspace; readonly candidateSha: string; readonly builder: SelfEditChildBinding };
export type SelfEditReviewedCandidate = SelfEditCandidate & { readonly reviewer: SelfEditChildBinding };
export type SelfEditIntegration = SelfEditReviewedCandidate & { readonly integrationBaseSha: string; readonly mergeSha: string; readonly treeSha: string; readonly trialWorkspace: SelfEditTrialWorkspace };
export type SelfEditProof = SelfEditIntegration & { readonly proofId: string; readonly reviewId: string; readonly artifactDigest: string; readonly expiresAt: string; readonly finalReviewer: SelfEditChildBinding };
export type SelfEditSource = SelfEditProof & { readonly sourceIntentId: string; readonly sourceMergeReceiptId: string };
export type SelfEditRuntime = SelfEditSource & { readonly supervisorReceiptId: string };
export type SelfEditState =
  | { readonly phase: typeof SelfEditPhase.Requested }
  | { readonly phase: typeof SelfEditPhase.Preparing; readonly reservationId: string }
  | { readonly phase: typeof SelfEditPhase.Editing; readonly workspace: SelfEditWorkspace; readonly builder: SelfEditChild }
  | { readonly phase: typeof SelfEditPhase.Verifying; readonly candidate: SelfEditCandidate }
  | { readonly phase: typeof SelfEditPhase.Reviewing; readonly candidate: SelfEditCandidate; readonly reviewer: SelfEditChild }
  | { readonly phase: typeof SelfEditPhase.Integrating; readonly candidate: SelfEditReviewedCandidate }
  | { readonly phase: typeof SelfEditPhase.Proving; readonly integration: SelfEditIntegration; readonly finalReviewer: SelfEditChild }
  | { readonly phase: typeof SelfEditPhase.AwaitingPromotion; readonly proof: SelfEditProof }
  | { readonly phase: typeof SelfEditPhase.Promoting; readonly proof: SelfEditProof; readonly sourceIntentId: string }
  | { readonly phase: typeof SelfEditPhase.Handoff; readonly source: SelfEditSource }
  | { readonly phase: typeof SelfEditPhase.Draining | typeof SelfEditPhase.Activating | typeof SelfEditPhase.Checking | typeof SelfEditPhase.RollingBack; readonly runtime: SelfEditRuntime }
  | { readonly phase: typeof SelfEditPhase.Blocked; readonly checkpoint: SelfEditCheckpoint; readonly failureCode: string; readonly retry: SelfEditRetry }
  | { readonly phase: typeof SelfEditPhase.Cancelling; readonly checkpoint: SelfEditCheckpoint }
  | { readonly phase: typeof SelfEditPhase.Completed | typeof SelfEditPhase.RolledBack; readonly sourceMerged: true; readonly resultReceiptId: string }
  | { readonly phase: typeof SelfEditPhase.RecoveryRequired; readonly sourceMerged: boolean | null; readonly resultReceiptId: string }
  | { readonly phase: typeof SelfEditPhase.Cancelled; readonly sourceMerged: boolean; readonly resultReceiptId: string };
export type SelfEditCheckpoint = Exclude<SelfEditState, { phase: "blocked" | "cancelling" | "completed" | "cancelled" | "rolled_back" | "recovery_required" }>;
export type SelfEditRetryCheckpoint = Extract<SelfEditCheckpoint, { phase: "requested" | "preparing" | "editing" | "verifying" | "integrating" }>;
export type SelfEditRetry = { readonly kind: "reconciliation_required" } | { readonly kind: "ready"; readonly receiptId: string; readonly checkpoint: SelfEditRetryCheckpoint };
export type SelfEditJob = SelfEditIdentity & SelfEditState;
/** Restore authenticated requester authority without defaulting an ambiguous legacy identity to a person. */
export function selfEditCallerOf(job: Pick<SelfEditIdentity, "callerId" | "callerKind">): AiCaller {
  if (!Object.values(AiCallerKind).some(kind => kind === job.callerKind) || !receipt.safeParse(job.callerId).success || job.callerId !== job.callerId.trim()) throw new Error("self_edit_caller_provenance_unavailable");
  return AiCallerSchema.parse({ id: job.callerId, kind: job.callerKind, name: null });
}
type Fact<K extends SelfEditEventKind, P = Record<never, never>> = { readonly kind: K; readonly payload: P };
export type SelfEditFact =
  | Fact<"request_validated", { readonly reservationId: string }>
  | Fact<"workspace_ready", { readonly workspace: SelfEditWorkspace }>
  | Fact<"parent_policy_captured", SelfEditParentPolicyPin>
  | Fact<typeof SelfEditEventKind.ParentTurnBound, Omit<SelfEditUsageParent, "attempt">>
  | Fact<"builder_bound" | "reviewer_bound", SelfEditChildBinding>
  | Fact<"candidate_committed", { readonly candidateSha: string }>
  | Fact<"gates_passed"> | Fact<"review_accepted"> | Fact<"changes_requested">
  | Fact<"integration_committed", { readonly integrationBaseSha: string; readonly mergeSha: string; readonly treeSha: string; readonly trialWorkspace: SelfEditTrialWorkspace }>
  | Fact<"final_proof_accepted", { readonly proofId: string; readonly reviewId: string; readonly artifactDigest: string; readonly expiresAt: string }>
  | Fact<"base_advanced"> | Fact<"promotion_authorized", { readonly leaseGeneration: number; readonly leaseReceiptId: string; readonly sourceIntentId: string }>
  | Fact<"base_fast_forwarded", { readonly sourceMergeReceiptId: string }>
  | Fact<"supervisor_accepted", { readonly supervisorReceiptId: string }>
  | Fact<"supervisor_recovery_required", { readonly resultReceiptId: string }>
  | Fact<"old_exit_and_snapshot_verified"> | Fact<"new_engine_started">
  | Fact<"health_and_rebind_accepted" | "old_health_and_rebind_accepted" | "rollback_failed", { readonly resultReceiptId: string }>
  | Fact<"cancellation_verified", { readonly resultReceiptId: string; readonly sourceMerged: boolean }>
  | Fact<"step_failed", { readonly failureCode: string }>
  | Fact<"effects_reconciled", { readonly receiptId: string }>
  | Fact<"source_reconciled", { readonly outcome: "merged" | "unchanged" | "unknown"; readonly receiptId: string; readonly leaseGeneration: number; readonly leaseReceiptId: string }>
  | Fact<"cancel_requested"> | Fact<"retry_requested">;
export type SelfEditEvent = SelfEditFact & {
  readonly eventId: string; readonly jobId: string; readonly attempt: number; readonly expectedRevision: number;
  readonly leaseGeneration: number;
  readonly occurredAt: string;
};
export type SelfEditReduction = { readonly accepted: true; readonly job: SelfEditJob; readonly duplicate: boolean }
  | { readonly accepted: false; readonly reason: "stale" | "invalid_transition" | "invalid_payload" | "expired" };
const receipt = z.string().trim().min(1).max(2048).regex(/^[^\x00-\x1f\x7f]+$/);
const sha = z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/);
const policyPinSchema = z.strictObject({ parentTurnId: receipt, startAttempt: z.number().int().positive().safe(), policyDigest: z.string().regex(/^[a-f0-9]{64}$/) });
const policyRefSchema = z.discriminatedUnion("state", [z.strictObject({ state: z.literal(SelfEditParentPolicyState.Uncaptured) }), policyPinSchema.extend({ state: z.literal(SelfEditParentPolicyState.Captured) })]);
const workspaceSchema = z.strictObject({ workspaceId: receipt, rootPath: receipt, branch: receipt, receiptId: receipt });
const bindingSchema = z.strictObject({ childSessionId: receipt, childTurnId: receipt, parentTurnId: receipt, parentCallId: receipt,
  projectId: receipt, workspaceId: receipt, issueId: receipt });
export const selfEditUsageParentSchema = z.strictObject({ attempt: z.number().int().positive().safe(), parentTurnId: receipt,
  startAttempt: z.number().int().positive().safe(), worker: receipt,
  process: z.strictObject({ pid: z.number().int().positive().safe(), createdAt: z.string().regex(/^[0-9]{1,24}$/) }) });
export const selfEditUsageProvenanceSchema = z.strictObject({ parents: z.array(selfEditUsageParentSchema).max(SELF_EDIT_USAGE_MAX_PARENTS),
  children: z.array(z.strictObject({ attempt: z.number().int().positive().safe(), role: z.enum(SelfEditUsageRole), binding: bindingSchema })).max(SELF_EDIT_USAGE_MAX_CHILDREN) });
const childSchema = z.discriminatedUnion("state", [z.strictObject({ state: z.literal(SelfEditChildState.Unbound) }),
  z.strictObject({ state: z.literal(SelfEditChildState.Bound), binding: bindingSchema })]);
const candidateSchema = z.strictObject({ workspace: workspaceSchema, candidateSha: sha, builder: bindingSchema });
const reviewedSchema = candidateSchema.extend({ reviewer: bindingSchema });
const integrationSchema = reviewedSchema.extend({ integrationBaseSha: sha, mergeSha: sha, treeSha: sha, trialWorkspace: workspaceSchema.extend({ branch: z.null() }) });
const proofSchema = integrationSchema.extend({ proofId: receipt, reviewId: receipt, artifactDigest: receipt, expiresAt: z.iso.datetime(), finalReviewer: bindingSchema });
const sourceSchema = proofSchema.extend({ sourceIntentId: receipt, sourceMergeReceiptId: receipt });
const runtimeSchema = sourceSchema.extend({ supervisorReceiptId: receipt });
const requestedSchema = z.strictObject({ phase: z.literal(SelfEditPhase.Requested) });
const preparingSchema = z.strictObject({ phase: z.literal(SelfEditPhase.Preparing), reservationId: receipt });
const editingSchema = z.strictObject({ phase: z.literal(SelfEditPhase.Editing), workspace: workspaceSchema, builder: childSchema });
const verifyingSchema = z.strictObject({ phase: z.literal(SelfEditPhase.Verifying), candidate: candidateSchema });
const reviewingSchema = z.strictObject({ phase: z.literal(SelfEditPhase.Reviewing), candidate: candidateSchema, reviewer: childSchema });
const integratingSchema = z.strictObject({ phase: z.literal(SelfEditPhase.Integrating), candidate: reviewedSchema });
const provingSchema = z.strictObject({ phase: z.literal(SelfEditPhase.Proving), integration: integrationSchema, finalReviewer: childSchema });
const awaitingSchema = z.strictObject({ phase: z.literal(SelfEditPhase.AwaitingPromotion), proof: proofSchema });
const promotingSchema = z.strictObject({ phase: z.literal(SelfEditPhase.Promoting), proof: proofSchema, sourceIntentId: receipt });
const handoffSchema = z.strictObject({ phase: z.literal(SelfEditPhase.Handoff), source: sourceSchema });
const runtimeStateSchema = z.strictObject({ phase: z.enum([SelfEditPhase.Draining, SelfEditPhase.Activating, SelfEditPhase.Checking, SelfEditPhase.RollingBack]), runtime: runtimeSchema });
const checkpointSchema = z.discriminatedUnion("phase", [requestedSchema, preparingSchema, editingSchema, verifyingSchema, reviewingSchema, integratingSchema,
  provingSchema, awaitingSchema, promotingSchema, handoffSchema, runtimeStateSchema]);
const retrySchema = z.discriminatedUnion("kind", [z.strictObject({ kind: z.literal("reconciliation_required") }), z.strictObject({ kind: z.literal("ready"), receiptId: receipt,
  checkpoint: z.discriminatedUnion("phase", [requestedSchema, preparingSchema, editingSchema, verifyingSchema, integratingSchema]) })]);
const identitySchema = SelfEditCreateSchema.extend({ issueId: receipt.max(128).nullable(), jobId: receipt, tenant: receipt, callerId: receipt, callerKind: z.enum(AiCallerKind),
  parentPolicy: policyRefSchema, attempt: z.number().int().positive().safe(), revision: z.number().int().nonnegative().safe(), leaseGeneration: z.number().int().nonnegative().safe(),
  leaseReceiptId: receipt.nullable(), appliedEventIds: z.array(receipt), usageProvenance: selfEditUsageProvenanceSchema.optional() });
/** Structural canonical projection decoder only. Provenance/currentness still come from the owning storage transaction and native worker. */
const jobProjectionSchema: z.ZodType<SelfEditJob> = z.discriminatedUnion("phase", [
  identitySchema.extend(requestedSchema.shape), identitySchema.extend(preparingSchema.shape), identitySchema.extend(editingSchema.shape),
  identitySchema.extend(verifyingSchema.shape), identitySchema.extend(reviewingSchema.shape), identitySchema.extend(integratingSchema.shape),
  identitySchema.extend(provingSchema.shape), identitySchema.extend(awaitingSchema.shape), identitySchema.extend(promotingSchema.shape),
  identitySchema.extend(handoffSchema.shape), identitySchema.extend(runtimeStateSchema.shape),
  identitySchema.extend({ phase: z.literal(SelfEditPhase.Blocked), checkpoint: checkpointSchema, failureCode: z.string().regex(/^[a-z][a-z0-9_]{0,127}$/), retry: retrySchema }),
  identitySchema.extend({ phase: z.literal(SelfEditPhase.Cancelling), checkpoint: checkpointSchema }),
  identitySchema.extend({ phase: z.enum([SelfEditPhase.Completed, SelfEditPhase.RolledBack]), sourceMerged: z.literal(true), resultReceiptId: receipt }),
  identitySchema.extend({ phase: z.literal(SelfEditPhase.Cancelled), sourceMerged: z.boolean(), resultReceiptId: receipt }),
  identitySchema.extend({ phase: z.literal(SelfEditPhase.RecoveryRequired), sourceMerged: z.boolean().nullable(), resultReceiptId: receipt }),
]);
/** Decode JSON without request/event input normalization or silent legacy defaults. */
export const selfEditJobSchema: z.ZodType<SelfEditJob> = JsonValueSchema.transform((input, ctx) => {
  const parsed = jobProjectionSchema.safeParse(input);
  if (parsed.success) {
    const keys = new Set<string>(); JSON.stringify([input, parsed.data], (key, value) => { keys.add(key); return value; });
    const order = [...keys].sort();
    if (JSON.stringify(input, order) === JSON.stringify(parsed.data, order)) return parsed.data;
  }
  ctx.addIssue({ code: "custom", message: "self_edit_job_projection_invalid" }); return z.NEVER;
});
const empty = z.strictObject({});
const resultReceipt = z.strictObject({ resultReceiptId: receipt });
const envelopeSchema = z.object({ jobId: receipt, eventId: receipt.max(256), attempt: z.number().int().positive(),
  expectedRevision: z.number().int().nonnegative(), leaseGeneration: z.number().int().nonnegative(), occurredAt: z.iso.datetime() });
const payloadSchemas: Record<SelfEditEventKind, z.ZodType> = {
  [SelfEditEventKind.RequestValidated]: z.strictObject({ reservationId: receipt }),
  [SelfEditEventKind.WorkspaceReady]: z.strictObject({ workspace: workspaceSchema }),
  [SelfEditEventKind.ParentPolicyCaptured]: policyPinSchema,
  [SelfEditEventKind.ParentTurnBound]: selfEditUsageParentSchema.omit({ attempt: true }),
  [SelfEditEventKind.BuilderBound]: bindingSchema, [SelfEditEventKind.ReviewerBound]: bindingSchema,
  [SelfEditEventKind.CandidateCommitted]: z.strictObject({ candidateSha: sha }),
  [SelfEditEventKind.GatesPassed]: empty, [SelfEditEventKind.ReviewAccepted]: empty, [SelfEditEventKind.ChangesRequested]: empty,
  [SelfEditEventKind.IntegrationCommitted]: z.strictObject({ integrationBaseSha: sha, mergeSha: sha, treeSha: sha, trialWorkspace: workspaceSchema.extend({ branch: z.null() }) }),
  [SelfEditEventKind.FinalProofAccepted]: z.strictObject({ proofId: receipt, reviewId: receipt, artifactDigest: receipt, expiresAt: z.iso.datetime() }),
  [SelfEditEventKind.BaseAdvanced]: empty,
  [SelfEditEventKind.PromotionAuthorized]: z.strictObject({ leaseGeneration: z.number().int().positive(), leaseReceiptId: receipt, sourceIntentId: receipt }),
  [SelfEditEventKind.BaseFastForwarded]: z.strictObject({ sourceMergeReceiptId: receipt }),
  [SelfEditEventKind.SupervisorAccepted]: z.strictObject({ supervisorReceiptId: receipt }),
  [SelfEditEventKind.SupervisorRecoveryRequired]: resultReceipt,
  [SelfEditEventKind.OldExitAndSnapshotVerified]: empty, [SelfEditEventKind.NewEngineStarted]: empty,
  [SelfEditEventKind.HealthAndRebindAccepted]: resultReceipt, [SelfEditEventKind.OldHealthAndRebindAccepted]: resultReceipt,
  [SelfEditEventKind.RollbackFailed]: resultReceipt,
  [SelfEditEventKind.CancellationVerified]: z.strictObject({ resultReceiptId: receipt, sourceMerged: z.boolean() }),
  [SelfEditEventKind.StepFailed]: z.strictObject({ failureCode: z.string().regex(/^[a-z][a-z0-9_]{0,127}$/) }),
  [SelfEditEventKind.EffectsReconciled]: z.strictObject({ receiptId: receipt }),
  [SelfEditEventKind.SourceReconciled]: z.strictObject({ outcome: z.enum(["merged", "unchanged", "unknown"]), receiptId: receipt, leaseGeneration: z.number().int().positive(), leaseReceiptId: receipt }),
  [SelfEditEventKind.CancelRequested]: empty, [SelfEditEventKind.RetryRequested]: empty,
};
export function selfEditTerminal(phase: SelfEditPhase): boolean {
  return [SelfEditPhase.Completed, SelfEditPhase.Cancelled, SelfEditPhase.RolledBack, SelfEditPhase.RecoveryRequired].some(p => p === phase);
}
/** A promotion without its receipt may already have changed Git; absence of proof is not an unmerged result. */
export function selfEditSourceMerged(state: SelfEditState): boolean | null {
  if ("sourceMerged" in state) return state.sourceMerged;
  if (state.phase === SelfEditPhase.Handoff || "runtime" in state) return true;
  if (state.phase === SelfEditPhase.Blocked || state.phase === SelfEditPhase.Cancelling) return selfEditSourceMerged(state.checkpoint);
  return state.phase === SelfEditPhase.Promoting ? null : false;
}
/** No effects, clocks or publication here. A receipt means the owning adapter already verified its boundary. */
export function nextSelfEditState(job: SelfEditJob, event: SelfEditEvent): SelfEditReduction {
  if (!envelopeSchema.safeParse(event).success) return { accepted: false, reason: "invalid_payload" };
  if (event.jobId !== job.jobId) return { accepted: false, reason: "stale" };
  if (job.appliedEventIds.includes(event.eventId)) return { accepted: true, job, duplicate: true };
  const parsed = payloadSchemas[event.kind]?.safeParse(event.payload);
  if (!parsed?.success || !z.iso.datetime().safeParse(event.occurredAt).success) return { accepted: false, reason: "invalid_payload" };
  event = { ...event, payload: parsed.data } as SelfEditEvent;
  if (!event.eventId.trim() || event.attempt !== job.attempt || event.expectedRevision !== job.revision || event.leaseGeneration !== job.leaseGeneration) return { accepted: false, reason: "stale" };
  const recovery = [SelfEditEventKind.StepFailed, SelfEditEventKind.CancelRequested, SelfEditEventKind.CancellationVerified,
    SelfEditEventKind.RollbackFailed, SelfEditEventKind.OldHealthAndRebindAccepted, SelfEditEventKind.EffectsReconciled, SelfEditEventKind.SourceReconciled, SelfEditEventKind.SupervisorRecoveryRequired];
  // Legacy ambiguous identities remain readable/cancellable; they cannot acquire new privileged effects.
  if ((!Object.values(AiCallerKind).some(kind => kind === job.callerKind) || !policyRefSchema.safeParse(job.parentPolicy).success) && !recovery.some(kind => kind === event.kind)) return { accepted: false, reason: "invalid_payload" };
  if (Date.parse(event.occurredAt) >= Date.parse(job.deadline) && !recovery.some(kind => kind === event.kind)) return { accepted: false, reason: "expired" };
  let state: SelfEditState | undefined;
  let attempt = job.attempt;
  let leaseGeneration = job.leaseGeneration;
  let leaseReceiptId = job.leaseReceiptId;
  let parentPolicy = job.parentPolicy;
  let usageProvenance = job.usageProvenance;
  if (usageProvenance !== undefined && !validUsageProvenance(job) && !recovery.some(kind => kind === event.kind)) return { accepted: false, reason: "invalid_payload" };
  const appendChildUsage = (role: SelfEditUsageRole, binding: SelfEditChildBinding): boolean => {
    const parent = usageProvenance?.parents.find(value => value.attempt === job.attempt);
    // Legacy/lower-level bindings cannot invent the absent original parent provenance.
    if (!usageProvenance || !parent) return true;
    if (parent.parentTurnId !== binding.parentTurnId) return false;
    const value: SelfEditUsageChild = { attempt: job.attempt, role, binding: structuredClone(binding) };
    const existing = usageProvenance.children.find(child => child.binding.childTurnId === binding.childTurnId);
    if (existing) return existing.attempt === value.attempt && existing.role === value.role && Object.entries(existing.binding).every(([key, item]) => value.binding[key as keyof SelfEditChildBinding] === item);
    if (usageProvenance.children.length >= SELF_EDIT_USAGE_MAX_CHILDREN) return false;
    usageProvenance = { ...usageProvenance, children: [...usageProvenance.children, value] }; return true;
  };
  switch (event.kind) {
    case SelfEditEventKind.ParentTurnBound: {
      if (!usageProvenance || event.payload.startAttempt > job.attempt) break;
      const value: SelfEditUsageParent = { attempt: job.attempt, ...structuredClone(event.payload) };
      const existing = usageProvenance.parents.find(parent => parent.attempt === job.attempt);
      if (existing) return sameUsageParent(existing, value) ? { accepted: true, duplicate: true, job } : { accepted: false, reason: "invalid_payload" };
      if (![SelfEditPhase.Requested, SelfEditPhase.Preparing, SelfEditPhase.Editing, SelfEditPhase.Verifying, SelfEditPhase.Reviewing, SelfEditPhase.Integrating, SelfEditPhase.Proving, SelfEditPhase.AwaitingPromotion].some(phase => phase === job.phase) || usageProvenance.parents.length >= SELF_EDIT_USAGE_MAX_PARENTS) break;
      const prior = usageProvenance.parents.find(parent => parent.parentTurnId === value.parentTurnId);
      if (prior ? !sameUsageParent({ ...prior, attempt: value.attempt }, value) : value.startAttempt !== job.attempt) return { accepted: false, reason: "invalid_payload" };
      usageProvenance = { ...usageProvenance, parents: [...usageProvenance.parents, value] };
      state = checkpointOf(job); break;
    }
    case SelfEditEventKind.RequestValidated:
      if (job.phase === SelfEditPhase.Requested) state = { phase: SelfEditPhase.Preparing, ...event.payload };
      break;
    case SelfEditEventKind.WorkspaceReady:
      if (job.phase === SelfEditPhase.Preparing) state = { phase: SelfEditPhase.Editing, ...event.payload, builder: { state: SelfEditChildState.Unbound } };
      break;
    case SelfEditEventKind.ParentPolicyCaptured:
      if (job.phase === SelfEditPhase.Editing && job.builder.state === SelfEditChildState.Unbound && parentPolicy.state === SelfEditParentPolicyState.Uncaptured && event.payload.startAttempt <= job.attempt) {
        parentPolicy = { state: SelfEditParentPolicyState.Captured, ...event.payload };
        state = { phase: SelfEditPhase.Editing, workspace: job.workspace, builder: job.builder };
      }
      break;
    case SelfEditEventKind.BuilderBound:
      if (parentPolicy.state === SelfEditParentPolicyState.Captured && job.phase === SelfEditPhase.Editing && job.builder.state === SelfEditChildState.Unbound &&
        bindingMatches(job, job.workspace, event.payload) && appendChildUsage(SelfEditUsageRole.Builder, event.payload)) {
        state = { phase: SelfEditPhase.Editing, workspace: job.workspace, builder: { state: SelfEditChildState.Bound, binding: event.payload } };
      }
      break;
    case SelfEditEventKind.ReviewerBound:
      if (parentPolicy.state === SelfEditParentPolicyState.Captured && job.phase === SelfEditPhase.Reviewing && job.reviewer.state === SelfEditChildState.Unbound &&
        bindingMatches(job, job.candidate.workspace, event.payload) && event.payload.childSessionId !== job.candidate.builder.childSessionId &&
        event.payload.projectId === job.candidate.builder.projectId && appendChildUsage(SelfEditUsageRole.Reviewer, event.payload)) {
        state = { phase: SelfEditPhase.Reviewing, candidate: job.candidate, reviewer: { state: SelfEditChildState.Bound, binding: event.payload } };
      }
      else if (parentPolicy.state === SelfEditParentPolicyState.Captured && job.phase === SelfEditPhase.Proving && job.finalReviewer.state === SelfEditChildState.Unbound &&
        bindingMatches(job, job.integration.trialWorkspace, event.payload) && event.payload.childSessionId !== job.integration.builder.childSessionId &&
        event.payload.projectId === job.integration.builder.projectId && (event.payload.childSessionId !== job.integration.reviewer.childSessionId || event.payload.childTurnId !== job.integration.reviewer.childTurnId) && appendChildUsage(SelfEditUsageRole.FinalReviewer, event.payload)) {
        state = { phase: SelfEditPhase.Proving, integration: job.integration, finalReviewer: { state: SelfEditChildState.Bound, binding: event.payload } };
      }
      break;
    case SelfEditEventKind.CandidateCommitted:
      if (job.phase === SelfEditPhase.Editing && job.builder.state === SelfEditChildState.Bound) state = { phase: SelfEditPhase.Verifying, candidate: { workspace: job.workspace, builder: job.builder.binding, ...event.payload } };
      break;
    case SelfEditEventKind.GatesPassed:
      if (job.phase === SelfEditPhase.Verifying) state = { phase: SelfEditPhase.Reviewing, candidate: job.candidate, reviewer: { state: SelfEditChildState.Unbound } };
      break;
    case SelfEditEventKind.ReviewAccepted:
      if (job.phase === SelfEditPhase.Reviewing && job.reviewer.state === SelfEditChildState.Bound) state = { phase: SelfEditPhase.Integrating, candidate: { ...job.candidate, reviewer: job.reviewer.binding } };
      break;
    case SelfEditEventKind.ChangesRequested:
      if (job.phase === SelfEditPhase.Reviewing && job.reviewer.state === SelfEditChildState.Bound) state = { phase: SelfEditPhase.Editing, workspace: job.candidate.workspace, builder: { state: SelfEditChildState.Unbound } };
      break;
    case SelfEditEventKind.IntegrationCommitted:
      if (job.phase === SelfEditPhase.Integrating && event.payload.trialWorkspace.workspaceId !== job.candidate.workspace.workspaceId && event.payload.trialWorkspace.rootPath !== job.candidate.workspace.rootPath) state = { phase: SelfEditPhase.Proving, integration: { ...job.candidate, ...event.payload }, finalReviewer: { state: SelfEditChildState.Unbound } };
      break;
    case SelfEditEventKind.FinalProofAccepted:
      if (job.phase === SelfEditPhase.Proving && job.finalReviewer.state === SelfEditChildState.Bound) state = { phase: SelfEditPhase.AwaitingPromotion, proof: { ...job.integration, ...event.payload, finalReviewer: job.finalReviewer.binding } };
      break;
    case SelfEditEventKind.BaseAdvanced:
      if (job.phase === SelfEditPhase.AwaitingPromotion) {
        const held = usageProvenance?.parents.find(parent => parent.attempt === job.attempt);
        if (held && usageProvenance) {
          if (usageProvenance.parents.length >= SELF_EDIT_USAGE_MAX_PARENTS) break;
          usageProvenance = { ...usageProvenance, parents: [...usageProvenance.parents, { ...structuredClone(held), attempt: job.attempt + 1 }] };
        }
        state = { phase: SelfEditPhase.Integrating, candidate: { workspace: job.proof.workspace, candidateSha: job.proof.candidateSha, builder: job.proof.builder, reviewer: job.proof.reviewer } }; attempt++;
      }
      break;
    case SelfEditEventKind.PromotionAuthorized:
      if (job.phase === SelfEditPhase.AwaitingPromotion && job.authorization.localMerge && event.payload.leaseGeneration > job.leaseGeneration) {
        if (Date.parse(event.occurredAt) >= Math.min(Date.parse(job.proof.expiresAt), Date.parse(job.deadline))) return { accepted: false, reason: "expired" };
        state = { phase: SelfEditPhase.Promoting, proof: job.proof, sourceIntentId: event.payload.sourceIntentId };
        leaseGeneration = event.payload.leaseGeneration;
        leaseReceiptId = event.payload.leaseReceiptId;
      }
      break;
    case SelfEditEventKind.BaseFastForwarded:
      if (job.phase === SelfEditPhase.Promoting) state = { phase: SelfEditPhase.Handoff, source: { ...job.proof, sourceIntentId: job.sourceIntentId, ...event.payload } };
      break;
    case SelfEditEventKind.SupervisorAccepted:
      if (job.phase === SelfEditPhase.Handoff && job.authorization.restart) state = { phase: SelfEditPhase.Draining, runtime: { ...job.source, ...event.payload } };
      break;
    case SelfEditEventKind.SupervisorRecoveryRequired:
      if (job.phase === SelfEditPhase.Handoff || "runtime" in job) state = { phase: SelfEditPhase.RecoveryRequired, sourceMerged: true, ...event.payload };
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
      else if (!selfEditTerminal(job.phase) && job.phase !== SelfEditPhase.RollingBack && (job.phase !== SelfEditPhase.Cancelling || event.kind === SelfEditEventKind.StepFailed)) {
        const checkpoint: SelfEditCheckpoint = job.phase === SelfEditPhase.Blocked || job.phase === SelfEditPhase.Cancelling ? job.checkpoint : checkpointOf(job);
        state = event.kind === SelfEditEventKind.StepFailed ? { phase: SelfEditPhase.Blocked, checkpoint, failureCode: event.payload.failureCode,
          retry: checkpoint.phase === SelfEditPhase.Requested ? { kind: "ready", receiptId: "no_effects", checkpoint } : { kind: "reconciliation_required" } } : { phase: SelfEditPhase.Cancelling, checkpoint };
      }
      break;
    case SelfEditEventKind.CancellationVerified:
      if (job.phase === SelfEditPhase.Cancelling) {
        const known = selfEditSourceMerged(job.checkpoint);
        if (known !== null && known !== event.payload.sourceMerged) break;
        state = { phase: SelfEditPhase.Cancelled, ...event.payload };
      }
      break;
    case SelfEditEventKind.RetryRequested:
      if (job.phase === SelfEditPhase.Blocked && job.retry.kind === "ready") {
        if (Date.parse(event.occurredAt) >= Date.parse(job.deadline)) return { accepted: false, reason: "expired" };
        state = job.retry.checkpoint; attempt++;
      }
      break;
    case SelfEditEventKind.EffectsReconciled:
      if (job.phase === SelfEditPhase.Blocked && job.retry.kind === "reconciliation_required") {
        const checkpoint = safeRetryCheckpoint(job.checkpoint);
        if (checkpoint) state = { phase: SelfEditPhase.Blocked, checkpoint: job.checkpoint, failureCode: job.failureCode,
          retry: { kind: "ready", receiptId: event.payload.receiptId, checkpoint } };
      }
      break;
    case SelfEditEventKind.SourceReconciled: {
      const source = job.phase === SelfEditPhase.Promoting ? job : (job.phase === SelfEditPhase.Blocked || job.phase === SelfEditPhase.Cancelling) && job.checkpoint.phase === SelfEditPhase.Promoting ? job.checkpoint : null;
      if (!source || event.payload.leaseGeneration <= job.leaseGeneration) break;
      leaseGeneration = event.payload.leaseGeneration; leaseReceiptId = event.payload.leaseReceiptId;
      if (event.payload.outcome === "merged") {
        const checkpoint: SelfEditCheckpoint = { phase: SelfEditPhase.Handoff, source: { ...source.proof, sourceIntentId: source.sourceIntentId, sourceMergeReceiptId: event.payload.receiptId } };
        state = job.phase === SelfEditPhase.Cancelling ? { phase: SelfEditPhase.Cancelling, checkpoint } : checkpoint;
      }
      else if (event.payload.outcome === "unknown") state = { phase: SelfEditPhase.RecoveryRequired, sourceMerged: null, resultReceiptId: event.payload.receiptId };
      else {
        const checkpoint: SelfEditRetryCheckpoint = { phase: SelfEditPhase.Integrating, candidate: reviewedCandidateOf(source.proof) };
        state = job.phase === SelfEditPhase.Cancelling ? { phase: SelfEditPhase.Cancelling, checkpoint } : { phase: SelfEditPhase.Blocked, checkpoint, failureCode: "promotion_not_applied", retry: { kind: "ready", receiptId: event.payload.receiptId, checkpoint } };
      }
      break;
    }
    default: { const exhaustive: never = event; return exhaustive; }
  }
  if (!state) return { accepted: false, reason: "invalid_transition" };
  const { phase: _phase, ...identity } = identityOf(job);
  return { accepted: true, duplicate: false, job: { ...identity, ...state, parentPolicy, ...(usageProvenance === undefined ? {} : { usageProvenance }), attempt, leaseGeneration, leaseReceiptId, revision: job.revision + 1, appliedEventIds: [...job.appliedEventIds, event.eventId] } };
}
function sameUsageParent(a: SelfEditUsageParent, b: SelfEditUsageParent): boolean {
  return a.attempt === b.attempt && a.parentTurnId === b.parentTurnId && a.startAttempt === b.startAttempt && a.worker === b.worker && a.process.pid === b.process.pid && a.process.createdAt === b.process.createdAt;
}
function validUsageProvenance(job: SelfEditJob): boolean {
  const value = job.usageProvenance;
  if (!selfEditUsageProvenanceSchema.safeParse(value).success || !value) return false;
  const attempts = new Set<number>(), parents = new Map<string, SelfEditUsageParent>(), children = new Set<string>();
  for (const parent of value.parents) {
    if (parent.startAttempt > parent.attempt || parent.attempt > job.attempt || attempts.has(parent.attempt)) return false;
    const prior = parents.get(parent.parentTurnId);
    if (prior && !sameUsageParent({ ...prior, attempt: parent.attempt }, parent)) return false;
    attempts.add(parent.attempt); parents.set(parent.parentTurnId, parent);
  }
  for (const child of value.children) {
    const parent = value.parents.find(item => item.attempt === child.attempt);
    if (child.attempt > job.attempt || !parent || parent.parentTurnId !== child.binding.parentTurnId || children.has(child.binding.childTurnId)) return false;
    children.add(child.binding.childTurnId);
  }
  return true;
}
function reviewedCandidateOf(value: SelfEditReviewedCandidate): SelfEditReviewedCandidate {
  const { workspace, candidateSha, builder, reviewer } = value; return { workspace, candidateSha, builder, reviewer };
}
function safeRetryCheckpoint(checkpoint: SelfEditCheckpoint): SelfEditRetryCheckpoint | null {
  switch (checkpoint.phase) {
    case SelfEditPhase.Requested: case SelfEditPhase.Preparing: case SelfEditPhase.Verifying: case SelfEditPhase.Integrating: return checkpoint;
    case SelfEditPhase.Editing: return { phase: SelfEditPhase.Editing, workspace: checkpoint.workspace, builder: { state: SelfEditChildState.Unbound } };
    case SelfEditPhase.Reviewing: return { phase: SelfEditPhase.Verifying, candidate: checkpoint.candidate };
    case SelfEditPhase.Proving: return { phase: SelfEditPhase.Integrating, candidate: reviewedCandidateOf(checkpoint.integration) };
    case SelfEditPhase.AwaitingPromotion: return { phase: SelfEditPhase.Integrating, candidate: reviewedCandidateOf(checkpoint.proof) };
    case SelfEditPhase.Promoting: case SelfEditPhase.Handoff: case SelfEditPhase.Draining: case SelfEditPhase.Activating: case SelfEditPhase.Checking: case SelfEditPhase.RollingBack: return null;
    default: { const exhaustive: never = checkpoint; return exhaustive; }
  }
}
function bindingMatches(job: SelfEditJob, workspace: Pick<SelfEditWorkspace, "workspaceId">, binding: SelfEditChildBinding): boolean {
  return binding.workspaceId === workspace.workspaceId && binding.issueId === job.issueId && binding.childSessionId !== job.sessionId;
}
function identityOf(job: SelfEditJob): SelfEditIdentity & { phase: SelfEditPhase } {
  const { jobId, requestId, tenant, callerId, callerKind, parentPolicy, sessionId, issueId, target, authorization, deadline, attempt, revision, leaseGeneration, leaseReceiptId, appliedEventIds, phase, usageProvenance } = job;
  return { jobId, requestId, tenant, callerId, callerKind, parentPolicy, sessionId, issueId, target, authorization, deadline, attempt, revision, leaseGeneration, leaseReceiptId, appliedEventIds, phase, ...(usageProvenance === undefined ? {} : { usageProvenance }) };
}
function checkpointOf(job: SelfEditJob): SelfEditCheckpoint {
  // Called only for a live checkpoint; discard common identity to avoid persisting a second identity in state.
  const common = identityOf(job);
  const state = Object.fromEntries(Object.entries(job).filter(([key]) => key === "phase" || !(key in common)));
  return state as SelfEditCheckpoint;
}
