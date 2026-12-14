import { randomUUID } from "node:crypto";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { AiErrorCode, AiMessageSchema, AiRole, SelfEditCommandPurpose, SelfEditEventKind as E, SelfEditPhase as P, selfEditTerminal, selfEditCallerOf, SelfEditParentMetadata, SELF_EDIT_CONFIGURATION_DIGEST_METADATA } from "@agent-harness/core";
import type { SelfEditEvent, SelfEditJob } from "@agent-harness/core";
import { AiTurnOutcome, BuiltinTool, aiHarnessCapabilities, aiHarnessEnd, aiToolCompleted, aiToolFailedWith, AiToolErrorKind } from "@agent-harness/agent";
import type { AiAgent, AiHarnessEnd, IAiHarness } from "@agent-harness/agent";
import { Approval, AiToolAuthorizationRefused, appendMessages, authorizePendingTool, startAuthorizedTool, finishAuthorizedTool, finishHarness } from "@agent-harness/agent/ToolAuthorization";
import type { AiPendingToolAuthorization } from "@agent-harness/agent/ToolAuthorization";
import { isBuiltAgent } from "@agent-harness/sessions";
import type { IAgentSource } from "@agent-harness/sessions";
import { SelfEditJobsService, startTurn, executeTurn } from "@agent-harness/sessions/services";
import type { SessionEnv } from "@agent-harness/sessions/services";
import { SelfEditRuns, SelfEditRunRole } from "@agent-harness/sessions/selfedit/Runs";
import type { SelfEditChildRunReceipt } from "@agent-harness/sessions/selfedit/Runs";
import { readSelfEditUsage } from "@agent-harness/sessions/selfedit/Usage";
import { SelfEditBindings, selfEditParentRef } from "@agent-harness/sessions/selfedit/Bindings";
import { selfEditProcessIdentity } from "@agent-harness/sessions/selfedit/Process";
import type { CapturedPreparation, SelfEditPreparationAdapter, SelfEditPreparationRecovery } from "@agent-harness/sessions/selfedit";
import type { IHost } from "@agent-harness/host";
import type { IStorage } from "@agent-harness/storage";
import { SelfEditIntegrationAdapter, IntegrationPromotionRefused, IntegrationPromotionStep } from "./Integrate";
import { finalReviewReport } from "./Review";
import { NativePromotionFence, reserveSelfEditChild, canonicalSelfEditPath } from "./Lock";
import { NativeManagedOwner } from "./ManagedOwner";
import { reviewCandidateLog } from "./LogReview";
import type { ApprovalChannel } from "./Approval";
import type { SelfEditPolicy } from "./Policy";
import { SelfEditArtifactKind } from "./Artifacts";

export { SELF_EDIT_CONFIGURATION_DIGEST_METADATA } from "@agent-harness/core";
export const SelfEditSourceFailureCode = {
  DriverRefused: "source_driver_refused", ParentApprovalRefused: "source_parent_approval_refused", DelegateUnavailable: "source_delegate_unavailable",
  ParentInvocationUnavailable: "source_parent_invocation_unavailable", DelegateBindingRefused: "source_delegate_binding_refused", ParentCallUncommitted: "source_parent_call_uncommitted",
  ChildFenceStale: "source_child_fence_stale", ChildWorkspaceRefused: "source_child_workspace_refused", ChildProvenanceRefused: "source_child_provenance_refused",
  ToolUnavailable: "source_tool_unavailable", ToolDenied: "source_tool_denied", ToolNotLoaded: "source_tool_not_loaded", ToolUnserved: "source_tool_unserved", ToolNeedsApproval: "source_tool_needs_approval",
  ParentCaptureUnavailable: "source_parent_capture_unavailable", PreparationAuthorityRefused: "source_preparation_authority_refused", ParentTurnRefused: "source_parent_turn_refused",
  ParentHolderRefused: "source_parent_holder_refused", ParentProvenanceRefused: "source_parent_provenance_refused", CredentialRefused: "source_credential_refused", ParentPolicyRefused: "source_parent_policy_refused",
  BindingRedactorRefused: "source_binding_redactor_refused", BindingCurrentRefused: "source_binding_current_refused", BindingFrameRefused: "source_binding_frame_refused",
  BindingCredentialsRefused: "source_binding_credentials_refused", BindingPolicyRefused: "source_binding_policy_refused", BindingRecoveryRefused: "source_binding_recovery_refused", BindingGrantRefused: "source_binding_grant_refused",
  PromotionAttachRefused: "source_promotion_attach_refused", PromotionRefused: "source_promotion_refused",
  PromotionRootsMismatch: "source_promotion_roots_mismatch", PromotionRootsChanged: "source_promotion_roots_changed", PromotionLeaseChanged: "source_promotion_lease_changed",
  PromotionNativeRefused: "source_promotion_native_refused", PromotionFenceMismatch: "source_promotion_fence_mismatch", PromotionProofRefused: "source_promotion_proof_refused", PromotionGitScopeRefused: "source_promotion_git_scope_refused",
  PromotionDirtyCheckout: "source_promotion_dirty_checkout",
  PromotionFenceRefused: "source_promotion_fence_refused", PromotionLockRefused: "source_promotion_lock_refused", PromotionReadProofRefused: "source_promotion_read_proof_refused", PromotionPinRefused: "source_promotion_pin_refused", PromotionValidateRefused: "source_promotion_validate_refused", PromotionBaseRefused: "source_promotion_base_refused", PromotionPrepareRefused: "source_promotion_prepare_refused", PromotionAuthorizeRefused: "source_promotion_authorize_refused", PromotionConfirmRefused: "source_promotion_confirm_refused", PromotionExecuteRefused: "source_promotion_execute_refused", PromotionSettleRefused: "source_promotion_settle_refused",
} as const;
/** Only owner-defined constant refusals may cross into a canonical failure fact. Never return arbitrary diagnostics. */
export function selfEditSourceFailureCode(error: unknown): (typeof SelfEditSourceFailureCode)[keyof typeof SelfEditSourceFailureCode] {
  if (error instanceof AiToolAuthorizationRefused) return SelfEditSourceFailureCode.ParentApprovalRefused;
  if (error instanceof IntegrationPromotionRefused) {
    switch (error.step) {
      case IntegrationPromotionStep.Fence: return SelfEditSourceFailureCode.PromotionFenceRefused;
      case IntegrationPromotionStep.GoldenLock: return SelfEditSourceFailureCode.PromotionLockRefused;
      case IntegrationPromotionStep.Proof: return SelfEditSourceFailureCode.PromotionReadProofRefused;
      case IntegrationPromotionStep.Pin: return SelfEditSourceFailureCode.PromotionPinRefused;
      case IntegrationPromotionStep.Validate: return SelfEditSourceFailureCode.PromotionValidateRefused;
      case IntegrationPromotionStep.Base: return SelfEditSourceFailureCode.PromotionBaseRefused;
      case IntegrationPromotionStep.Prepare: return SelfEditSourceFailureCode.PromotionPrepareRefused;
      case IntegrationPromotionStep.Authorize: return SelfEditSourceFailureCode.PromotionAuthorizeRefused;
      case IntegrationPromotionStep.Confirm: return SelfEditSourceFailureCode.PromotionConfirmRefused;
      case IntegrationPromotionStep.Execute: return SelfEditSourceFailureCode.PromotionExecuteRefused;
      case IntegrationPromotionStep.Settle: return SelfEditSourceFailureCode.PromotionSettleRefused;
    }
  }
  if (!(error instanceof Error)) return SelfEditSourceFailureCode.DriverRefused;
  switch (error.message) {
    case "self_edit_promotion_attach_refused": return SelfEditSourceFailureCode.PromotionAttachRefused;
    case "self_edit_promotion_refused": return SelfEditSourceFailureCode.PromotionRefused;
    case "promotion_lease_roots_mismatch": return SelfEditSourceFailureCode.PromotionRootsMismatch;
    case "promotion_lease_roots_changed": return SelfEditSourceFailureCode.PromotionRootsChanged;
    case "promotion_lease_changed":
    case "promotion_lease_lost":
    case "managed_owner_lease_stale": return SelfEditSourceFailureCode.PromotionLeaseChanged;
    case "managed_owner_request_refused": return SelfEditSourceFailureCode.PromotionNativeRefused;
    case "integration_fence_mismatch": return SelfEditSourceFailureCode.PromotionFenceMismatch;
    case "integration_proof_missing":
    case "integration_stale_proof":
    case "integration_tampered_proof": return SelfEditSourceFailureCode.PromotionProofRefused;
    case "source_git_scope_invalid": return SelfEditSourceFailureCode.PromotionGitScopeRefused;
    case "integration_dirty_checkout": return SelfEditSourceFailureCode.PromotionDirtyCheckout;
    case "self_edit_binding_redactor_refused": return SelfEditSourceFailureCode.BindingRedactorRefused;
    case "self_edit_binding_current_refused": return SelfEditSourceFailureCode.BindingCurrentRefused;
    case "self_edit_binding_frame_refused": return SelfEditSourceFailureCode.BindingFrameRefused;
    case "self_edit_binding_credentials_refused": return SelfEditSourceFailureCode.BindingCredentialsRefused;
    case "self_edit_binding_policy_refused": return SelfEditSourceFailureCode.BindingPolicyRefused;
    case "self_edit_binding_recovery_refused": return SelfEditSourceFailureCode.BindingRecoveryRefused;
    case "self_edit_binding_grant_refused": return SelfEditSourceFailureCode.BindingGrantRefused;
    case "self_edit_original_delegate_unavailable": return SelfEditSourceFailureCode.DelegateUnavailable;
    case "self_edit_original_tool_unavailable": return SelfEditSourceFailureCode.ToolUnavailable;
    case "self_edit_original_tool_denied": return SelfEditSourceFailureCode.ToolDenied;
    case "self_edit_original_tool_not_loaded": return SelfEditSourceFailureCode.ToolNotLoaded;
    case "self_edit_original_tool_unserved": return SelfEditSourceFailureCode.ToolUnserved;
    case "self_edit_original_tool_needs_approval": return SelfEditSourceFailureCode.ToolNeedsApproval;
    case "Original parent invocation is unavailable for capture": return SelfEditSourceFailureCode.ParentCaptureUnavailable;
    case "Canonical preparation receipt or execution authority differs": return SelfEditSourceFailureCode.PreparationAuthorityRefused;
    case "Parent turn is not the recorded self-edit invocation": return SelfEditSourceFailureCode.ParentTurnRefused;
    case "Actual parent turn is not held by this worker": return SelfEditSourceFailureCode.ParentHolderRefused;
    case "Actual job parent provenance is unavailable": return SelfEditSourceFailureCode.ParentProvenanceRefused;
    case "Trusted credential materialization refused": return SelfEditSourceFailureCode.CredentialRefused;
    case "Original parent policy receipt is missing, invalid or altered": return SelfEditSourceFailureCode.ParentPolicyRefused;
    case "Actual parent invocation is unavailable for delegation": return SelfEditSourceFailureCode.ParentInvocationUnavailable;
    case "Configured parent delegate differs": return SelfEditSourceFailureCode.DelegateBindingRefused;
    case "Delegation must name its committed running parent call": return SelfEditSourceFailureCode.ParentCallUncommitted;
    case "Stale or unauthorized self-edit run": return SelfEditSourceFailureCode.ChildFenceStale;
    case "Job workspace receipt differs": return SelfEditSourceFailureCode.ChildWorkspaceRefused;
    case "Job parent/project/issue identity is unresolved": return SelfEditSourceFailureCode.ChildProvenanceRefused;
    default: return SelfEditSourceFailureCode.DriverRefused;
  }
}
/** Private installed configuration. None of these execution owners is accepted by the public job API. */
export type SelfEditSourceOptions = {
  readonly host: IHost; readonly jobId: string; readonly startAttempt: number;
  readonly preparation: SelfEditPreparationAdapter; readonly capture: CapturedPreparation;
  readonly recovery?: (job: SelfEditJob) => Promise<SelfEditPreparationRecovery>;
  readonly configurationDigest?: string;
  readonly validationStorage: IStorage;
  readonly watch: (jobId: string, changed: () => void) => () => void;
  readonly nativeBinary: string; readonly deploymentRoot: string; readonly proofRoot: string;
  readonly builder: string; readonly reviewer: string; readonly artifactRelativePath: string;
  readonly artifactKind: (typeof SelfEditArtifactKind)[keyof typeof SelfEditArtifactKind];
  readonly credentialNames: Readonly<Record<string, readonly string[]>>;
  readonly policy: SelfEditPolicy; readonly approval: ApprovalChannel;
  readonly resources: { readonly kind: "managed"; readonly owner: NativeManagedOwner } | { readonly kind: "disposable_direct" };
};

/** Runs the source part in one real claimed parent turn; supervisor ownership starts at canonical Handoff. */
export async function runSelfEditSource(options: SelfEditSourceOptions): Promise<SelfEditJob> {
  const saved = { ...options, capture: structuredClone(options.capture), policy: structuredClone(options.policy),
    credentialNames: Object.fromEntries(Object.entries(options.credentialNames).map(([key, names]) => [key, [...names]])), resources: { ...options.resources } };
  if (saved.configurationDigest !== undefined && !/^[a-f0-9]{64}$/.test(saved.configurationDigest)) throw new Error("self_edit_configuration_digest_invalid");
  const host = saved.host;
  const read = () => host.withEnv(async env => {
    const job = await env.uow.selfEditJobs.get(host.tenant, saved.jobId);
    if (!job) throw new Error("self_edit_job_not_found");
    return new SelfEditJobsService({ uow: env.uow, tenant: host.tenant, access: env.access }).get(selfEditCallerOf(job), job.jobId);
  });
  const first = await read(), caller = selfEditCallerOf(first);
  if (saved.capture.jobId !== first.jobId || !Number.isSafeInteger(saved.startAttempt) || saved.startAttempt < 1 || saved.startAttempt > first.attempt) throw new Error("self_edit_source_identity_invalid");
  if (isAbsolute(saved.artifactRelativePath) || relative(".", saved.artifactRelativePath).startsWith("..")) throw new Error("self_edit_artifact_scope_invalid");
  await host.withEnv(async parentEnv => {
    if (!parentEnv.agents || first.issueId === null) throw new Error("self_edit_source_configuration_unavailable");
    const issue = await parentEnv.uow.issues.get(first.tenant, first.issueId);
    if (!issue || issue.sessionId !== first.sessionId) throw new Error("self_edit_issue_unavailable");
    const original = parentEnv.agents;
    let parentTurnId: string | null = null;
    let task: string | null = null;
    const agents: IAgentSource = { async agentFor(session, config, input) {
      const made = await original.agentFor(session, config, input);
      if (session.id !== first.sessionId || input.services?.turnId !== parentTurnId) return made;
      const agent = isBuiltAgent(made) ? made.agent : made;
      if (task === null) throw new Error("self_edit_parent_task_unavailable");
      const harness = sourceHarness(saved, agent, parentTurnId!, issue.number, task, read);
      const wrapped = agent.withHarness(harness);
      return isBuiltAgent(made) ? { ...made, agent: wrapped } : wrapped;
    } };
    const env = Object.create(parentEnv, { agents: { value: agents, enumerable: true } }) as SessionEnv;
    const started = await startTurn(env, { caller, sessionId: first.sessionId, externalRef: selfEditParentRef(first.jobId, saved.startAttempt), message: issue.body || issue.title,
      metadata: { [SelfEditParentMetadata.JobId]: first.jobId, [SelfEditParentMetadata.StartAttempt]: String(saved.startAttempt),
        ...(saved.configurationDigest === undefined ? {} : { [SELF_EDIT_CONFIGURATION_DIGEST_METADATA]: saved.configurationDigest }) } });
    parentTurnId = started.turn.id;
    const requestCaller = started.turn.request["caller"];
    if (typeof requestCaller !== "object" || requestCaller === null || !("id" in requestCaller) || requestCaller.id !== caller.id || !("kind" in requestCaller) || requestCaller.kind !== caller.kind ||
      started.turn.metadata[SelfEditParentMetadata.JobId] !== first.jobId || started.turn.metadata[SelfEditParentMetadata.StartAttempt] !== String(saved.startAttempt) ||
      started.turn.metadata[SELF_EDIT_CONFIGURATION_DIGEST_METADATA] !== saved.configurationDigest || typeof started.turn.request["message"] !== "string") throw new Error("self_edit_parent_request_collision");
    task = started.turn.request["message"];
    // startTurn does not commit: executeTurn claims this same transaction before publishing it.
    // An ordinary pending-turn worker can never race an exposed unclaimed orchestration turn.
    await executeTurn(env, { turnId: parentTurnId, worker: env.worker });
  });
  return read();
}

function sourceHarness(options: SelfEditSourceOptions, agent: AiAgent, parentTurnId: string, issueNumber: number, task: string, read: () => Promise<SelfEditJob>): IAiHarness {
  return {
    name: "self_edit_source",
    capabilities: aiHarnessCapabilities({ approvals: "hold" }),
    async run(initial, step, end) {
      let context = initial, pendingId = "";
      const approval = [...agent.graph.nodes.values()].find(node => node instanceof Approval);
      if (!(approval instanceof Approval)) throw new Error("self_edit_original_approval_unavailable");
      const frame = (): AiPendingToolAuthorization => ({ step, context, toolUseId: pendingId, approval });
      const stage = async (name: string, input: Readonly<Record<string, unknown>>) => {
        if (!step.toolset.specs.has(name)) {
          if (step.toolset.withheld[name] === "denied") throw new Error("self_edit_original_tool_denied");
          if (step.toolset.withheld[name] !== undefined) throw new Error("self_edit_original_tool_needs_approval");
          if (step.toolset.catalog.has(name)) throw new Error("self_edit_original_tool_not_loaded");
          if (step.toolset.unserved.includes(name)) throw new Error("self_edit_original_tool_unserved");
          throw new Error("self_edit_original_tool_unavailable");
        }
        pendingId = randomUUID();
        context = await appendMessages(context, [AiMessageSchema.parse({ role: AiRole.ASSISTANT, content: [{ kind: "tool_use", toolUseId: pendingId, name, input }] })], step);
      };
      let ending: AiHarnessEnd = aiHarnessEnd(AiTurnOutcome.Completed);
      try {
        await options.host.withEnv(async env => {
          const currentCaller = selfEditCallerOf(await read());
          const service = new SelfEditJobsService({ uow: env.uow, tenant: options.host.tenant, access: env.access });
          const apply = async (event: SelfEditEvent) => { const next = await service.apply(event); await env.uow.commit(); return next; };
          const identity = selfEditProcessIdentity();
          let binding: SelfEditBindings | undefined;
          let jobRoot: string | undefined;
          const reserve = async () => {
            if (!jobRoot) throw new Error("self_edit_job_reservation_unavailable");
            const current = await read();
            return reserveSelfEditChild(options.nativeBinary, jobRoot, { jobId: current.jobId, attempt: current.attempt, deploymentId: current.target.deploymentId });
          };
          const prepared = new SelfEditRuns(env, currentCaller, { tenant: options.host.tenant, processIdentity: identity, preparation: options.preparation,
            turns: { startTurn, executeTurn }, reserveChild: reserve, watch: options.watch,
            read: work => options.host.withEnv(scope => work(scope.uow)),
            confirmConsumersStopped: (child, operations) => { if (!binding) throw new Error("self_edit_child_binding_unavailable"); return binding.confirmConsumersStopped(child, operations); } });
          let job = await read();
          job = await service.bindUsageParent(job, { parentTurnId, startAttempt: options.startAttempt, worker: env.worker,
            process: { pid: identity.processId, createdAt: identity.creationTime } });
          await env.uow.commit();
          const recovery = await options.recovery?.(job);
          const receipt = recovery?.receipt ?? await prepared.prepare(job, options.capture);
          jobRoot = canonicalSelfEditPath(dirname(receipt.rootPath));
          binding = await SelfEditBindings.open({ env, caller: currentCaller, tenant: options.host.tenant,
            parent: { sessionId: job.sessionId, turnId: parentTurnId, startAttempt: options.startAttempt, agent, pending: frame, acceptContext: value => { context = value; } },
            capture: options.capture, receipt, processIdentity: identity, credentialNames: options.credentialNames, reservePolicy: reserve,
            unitOfWork: () => options.validationStorage.unitOfWork(), watch: options.watch, errorCount: text => reviewCandidateLog(text.split(/\r?\n/)).errors.length,
            ...(recovery ? { recovery } : {}) });
          const owner = binding, runs = owner.runs({ preparation: options.preparation, turns: { startTurn, executeTurn }, reserveChild: reserve });
          const delegate = async (name: string, task: string, role: SelfEditRunRole): Promise<SelfEditChildRunReceipt> => {
            const configured = agent.configuredDelegates.find(one => one.name === name);
            if (!configured) throw new Error("self_edit_original_delegate_unavailable");
            // The owned runner awaits the child and resolves catalog agentId itself. Background
            // describes ordinary tool dispatch; retain that original descriptor and its authority.
            await stage(name, { task, issue: issueNumber });
            const authorized = await authorizePendingTool(frame()); context = await startAuthorizedTool(frame(), authorized);
            const id = pendingId;
            try {
              const active = await read();
              const common = { fence: active, capture: options.capture, parentTurnId, parentPermissions: step.permissions ?? {},
                delegate: { delegate: configured, task, issue: issueNumber, callId: id, caller: currentCaller, approver: agent.approver, signal: undefined, instructions: configured.instructions, budget: { maxSteps: configured.maxSteps, maxSeconds: configured.maxSeconds } } };
              let result: SelfEditChildRunReceipt;
              if (role === SelfEditRunRole.Builder) result = await runs.run({ ...common, role, receipt, credentialNames: options.credentialNames });
              else {
                const workspace = active.phase === P.Reviewing ? active.candidate.workspace : active.phase === P.Proving ? active.integration.trialWorkspace : null;
                if (!workspace) throw new Error("self_edit_review_scope_changed");
                result = await runs.run({ ...common, role, workspace });
              }
              context = await finishAuthorizedTool({ step, context, toolUseId: id }, aiToolCompleted(JSON.stringify(result))); return result;
            } catch (error) {
              context = await finishAuthorizedTool({ step, context, toolUseId: id }, aiToolFailedWith(AiToolErrorKind.Target, AiErrorCode.SelfEditConflict, "The owned self-edit child did not complete")); throw error;
            }
          };
          const integration = new SelfEditIntegrationAdapter({ read, apply, trialRoot: options.capture.workspacesRoot, proofRoot: options.proofRoot, deploymentRoot: options.deploymentRoot,
            usage: expected => owner.read(unit => readSelfEditUsage(unit, expected, { parentTurnId, startAttempt: options.startAttempt, worker: env.worker })),
            policy: () => structuredClone(options.policy), approval: options.approval,
            artifact: scope => {
              const path = resolve(scope.rootPath, options.artifactRelativePath);
              if (relative(scope.rootPath, path).startsWith("..") || isAbsolute(relative(scope.rootPath, path))) throw new Error("self_edit_artifact_scope_invalid"); return { kind: options.artifactKind, path };
            },
            run: async (command, scope) => { await stage(BuiltinTool.Bash, { command: command.argv.join(" "), workdir: scope.rootPath }); return owner.runGate(command, scope); },
            review: async (pins) => finalReviewReport(await delegate(options.reviewer, JSON.stringify({ role: SelfEditRunRole.Reviewer,
              job_id: pins.jobId, attempt: pins.attempt, base_sha: pins.baseSha, candidate_sha: pins.candidateSha, merge_sha: pins.mergeSha, tree_sha: pins.treeSha, artifact_digest: pins.artifactDigest,
              report_fields: ["job_id", "attempt", "base_sha", "candidate_sha", "merge_sha", "tree_sha", "artifact_digest", "accepted", "unresolved_findings"] }), SelfEditRunRole.Reviewer), pins),
          });
          const fences: NativePromotionFence[] = [];
          try {
            for (let rounds = 0; rounds < 32; rounds++) {
              job = await read();
              if (step.cancellation.requested !== null) throw new Error("self_edit_parent_cancelled");
              switch (job.phase) {
                case P.Editing:
                  await delegate(options.builder, JSON.stringify({ task, job_id: job.jobId, attempt: job.attempt,
                    authorized_commands: job.authorization.commands.filter(command => command.purpose === SelfEditCommandPurpose.Candidate), required_result: "clean_descendant_commit" }), SelfEditRunRole.Builder); break;
                case P.Verifying: await integration.verifyCandidate(); break;
                case P.Reviewing:
                  await integration.acceptCandidateReview(await delegate(options.reviewer, JSON.stringify({ role: SelfEditRunRole.Reviewer, job_id: job.jobId, attempt: job.attempt, candidate_sha: job.candidate.candidateSha,
                    report_fields: ["job_id", "attempt", "candidate_sha", "accepted", "unresolved_findings"] }), SelfEditRunRole.Reviewer)); break;
                case P.Integrating: await integration.prove(); break;
                case P.AwaitingPromotion: {
                  const key = { jobId: job.jobId, attempt: job.attempt, deploymentId: job.target.deploymentId };
                  let fence: NativePromotionFence;
                  try {
                    fence = options.resources.kind === "managed"
                      ? await NativePromotionFence.attachManaged(options.resources.owner, job.target.repoIdentity, options.deploymentRoot, key, AbortSignal.timeout(10000))
                      : await NativePromotionFence.acquire(options.nativeBinary, job.target.repoIdentity, options.deploymentRoot, key);
                  } catch (error) {
                    if (selfEditSourceFailureCode(error) !== SelfEditSourceFailureCode.DriverRefused) throw error;
                    throw new Error("self_edit_promotion_attach_refused");
                  }
                  fences.push(fence);
                  try { await integration.promote(fence); }
                  catch (error) {
                    if (selfEditSourceFailureCode(error) !== SelfEditSourceFailureCode.DriverRefused) throw error;
                    throw new Error("self_edit_promotion_refused");
                  }
                  break;
                }
                case P.Handoff: return;
                default: throw new Error("self_edit_source_requires_reconciliation");
              }
            }
            throw new Error("self_edit_source_budget_exhausted");
          } finally {
            // Managed resource custody belongs to the surviving controller, never to the turn closer.
            if (options.resources.kind === "disposable_direct") for (const fence of fences) await fence.release();
            await owner.read(async () => undefined);
            if (!owner.confirmGatesStopped()) throw new Error("self_edit_gates_stop_unconfirmed");
          }
        });
      } catch (error) {
        // The original Approval may already have appended denial/suspension records. Close that same updated transcript.
        if (error instanceof AiToolAuthorizationRefused) context = error.context;
        ending = step.cancellation.requested === null ? aiHarnessEnd(AiTurnOutcome.Failed) : aiHarnessEnd(AiTurnOutcome.Canceled);
        await options.host.withEnv(async env => {
          const job = await env.uow.selfEditJobs.get(options.host.tenant, options.jobId);
          if (!job || selfEditTerminal(job.phase) || [P.Blocked, P.Cancelling, P.Promoting, P.Handoff].some(phase => phase === job.phase)) return;
          await new SelfEditJobsService({ uow: env.uow, tenant: options.host.tenant, access: env.access }).apply({ jobId: job.jobId, eventId: randomUUID(), attempt: job.attempt,
            expectedRevision: job.revision, leaseGeneration: job.leaseGeneration, occurredAt: env.clock.now().toISOString(), kind: E.StepFailed, payload: { failureCode: selfEditSourceFailureCode(error) } });
        });
      }
      return finishHarness(context, step, "self_edit_source", ending, end.closer);
    },
  };
}
