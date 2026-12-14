import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { BuiltinTool, AiToolErrorKind, aiToolCompleted, aiToolFailedWith } from "@agent-harness/agent";
import { AiToolCallState, aiAgentContextCalls, Approval, AiToolAuthorizationRefused, authorizePendingTool, startAuthorizedTool, finishAuthorizedTool } from "@agent-harness/agent/ToolAuthorization";
import type { AiAgentContext, AiPendingToolAuthorization } from "@agent-harness/agent/ToolAuthorization";
import type { AiAgent } from "@agent-harness/agent";
import { AiErrorCode, SelfEditChildState, SelfEditExecutionMode, SelfEditPhase, SelfEditEventKind, SelfEditParentPolicyState, newId } from "@agent-harness/core";
import type { AiCaller, SelfEditChildBinding, SelfEditCommandScope, SelfEditJob, SelfEditState, SelfEditWorkspace } from "@agent-harness/core";
import { normalizePath, trustedWorktreeGit } from "@agent-harness/plugin-projects";
import { HELD_TURN_STATES, sessionTurnStateTerminal } from "../records/Turn";
import type { SessionEnv } from "../services/Support";
import { SelfEditJobsService } from "../services/SelfEditJobs";
import { requestCancel } from "../services/SessionCancel";
import { SelfEditCredentials } from "./Credentials";
import { SelfEditExecution, SelfEditRunRole } from "./Execution";
import type { SelfEditGateReceipt, SelfEditOperationOwner } from "./Execution";
import { observeSelfEditOperation } from "./NativeProcess";
import type { SelfEditProcessIdentity } from "./NativeProcess";
import { SelfEditPreparationAdapter } from "./Prepare";
import type { CapturedPreparation, SelfEditPreparationReceipt, SelfEditPreparationRecovery } from "./Prepare";
import { noLinks, trustedSecretFiles } from "./SecretFiles";
import { SelfEditReadOwner } from "./ReadOwner";
import type { ISessionUnitOfWork } from "../repositories/UnitOfWork";
import { SelfEditRuns } from "./Runs";
import type { SelfEditRunPorts } from "./Runs";
import { SelfEditParentPolicy, selfEditParentRef } from "./ParentPolicy";
export { selfEditParentRef } from "./ParentPolicy";

export interface SelfEditParentInvocation {
  readonly sessionId: string; readonly turnId: string; readonly agent: AiAgent;
  readonly startAttempt: number;
  /** Original active harness frame and its evolving transcript; absent outside that claimed turn. */
  readonly pending: () => AiPendingToolAuthorization | null;
  readonly acceptContext: (context: AiAgentContext) => void;
}
export interface SelfEditBindingsInput {
  readonly env: SessionEnv; readonly caller: AiCaller; readonly tenant: string;
  readonly parent: SelfEditParentInvocation; readonly capture: CapturedPreparation; readonly receipt: SelfEditPreparationReceipt;
  readonly processIdentity: SelfEditProcessIdentity;
  readonly credentialNames: Readonly<Record<string, readonly string[]>>;
  /** Existing committed observer, owned by the feature driver. Each notice triggers a fresh canonical read. */
  readonly watch: (jobId: string, changed: () => void) => () => void;
  /** Existing bounded log-review owner, called only after sensitive-output screening. */
  readonly errorCount: (screenedOutput: string) => number;
  /** Dedicated committed-reader connection, separate from both active journal and bus-observer storage. */
  readonly unitOfWork: () => Promise<ISessionUnitOfWork>;
  /** Existing native-owned job reservation, shared with child binding. */
  readonly reservePolicy: () => Promise<() => Promise<void>>;
  readonly recovery?: SelfEditPreparationRecovery;
}
export interface SelfEditBoundGateContext { readonly job: SelfEditJob; readonly rootPath: string; readonly deadline: number; readonly signal?: AbortSignal }

export const SelfEditBindingOpenStage = { Redactor: "redactor", Current: "current", Frame: "frame", Credentials: "credentials", Policy: "policy", Recovery: "recovery", Grant: "grant" } as const;
export type SelfEditBindingOpenStage = (typeof SelfEditBindingOpenStage)[keyof typeof SelfEditBindingOpenStage];
/** Fixed owner boundary only: underlying exceptions may contain private filesystem or credential data. */
export class SelfEditBindingOpenRefused extends Error {
  constructor(readonly stage: SelfEditBindingOpenStage) { super(`self_edit_binding_${stage}_refused`); }
}

function children(state: SelfEditState): readonly SelfEditChildBinding[] {
  if ("checkpoint" in state) return children(state.checkpoint);
  if ("source" in state) return [state.source.builder, state.source.reviewer, state.source.finalReviewer];
  if ("runtime" in state) return [state.runtime.builder, state.runtime.reviewer, state.runtime.finalReviewer];
  if ("proof" in state) return [state.proof.builder, state.proof.reviewer, state.proof.finalReviewer];
  if ("integration" in state) return [state.integration.builder, state.integration.reviewer, ...(state.finalReviewer.state === SelfEditChildState.Bound ? [state.finalReviewer.binding] : [])];
  if ("candidate" in state) return [state.candidate.builder, ...("reviewer" in state.candidate ? [state.candidate.reviewer] : []), ...("reviewer" in state && state.reviewer.state === SelfEditChildState.Bound ? [state.reviewer.binding] : [])];
  if ("builder" in state && state.builder.state === SelfEditChildState.Bound) return [state.builder.binding];
  return [];
}
function preparedWorkspace(state: SelfEditState): SelfEditWorkspace | null {
  if ("checkpoint" in state) return preparedWorkspace(state.checkpoint);
  if ("workspace" in state) return state.workspace;
  if ("candidate" in state) return state.candidate.workspace;
  if ("integration" in state) return state.integration.workspace;
  if ("proof" in state) return state.proof.workspace;
  if ("source" in state) return state.source.workspace;
  if ("runtime" in state) return state.runtime.workspace;
  return null;
}

/** Trusted per-job composition: actual approval/journal, credential, private-directory and stopped-consumer owners. */
export class SelfEditBindings {
  private readonly executions = new Map<SelfEditExecution, string>();
  private credentialsOwner!: SelfEditCredentials;
  private policy: SelfEditParentPolicy | undefined;
  private readonly input: SelfEditBindingsInput;
  readonly read: SelfEditReadOwner["read"];
  private constructor(input: SelfEditBindingsInput) {
    this.input = { ...input, parent: { ...input.parent }, caller: { ...input.caller }, processIdentity: { ...input.processIdentity }, capture: structuredClone(input.capture), receipt: structuredClone(input.receipt), credentialNames: Object.fromEntries(Object.entries(input.credentialNames).map(([name, names]) => [name, [...names]])) };
    this.read = new SelfEditReadOwner(input.env.uow, input.unitOfWork).read;
  }

  static async open(input: SelfEditBindingsInput): Promise<SelfEditBindings> {
    let stage: SelfEditBindingOpenStage = SelfEditBindingOpenStage.Redactor;
    try {
    if (!input.env.redactor) throw new Error("Trusted redaction owner is required");
    stage = SelfEditBindingOpenStage.Current;
    const binding = new SelfEditBindings(input);
    const job = await binding.current();
    stage = SelfEditBindingOpenStage.Frame;
    const frame = input.parent.pending();
    if (!frame || frame.step.emit.turnId !== input.parent.turnId || frame.context.turn.turnId !== input.parent.turnId || frame.step.agent.id !== input.parent.agent.identity.id || frame.step.caller?.id !== input.caller.id || frame.step.caller.kind !== input.caller.kind || ![...input.parent.agent.graph.nodes.values()].some(node => node === frame.approval && node instanceof Approval) || frame.step.cancellation.requested !== null) throw new Error("Original parent invocation is unavailable for capture");
    if (input.recovery && (job.parentPolicy.state !== SelfEditParentPolicyState.Captured || !isDeepStrictEqual(input.recovery.receipt, input.receipt))) throw new Error("Recovery requires the original captured policy and receipt");
    stage = SelfEditBindingOpenStage.Credentials;
    binding.credentialsOwner = input.recovery ? SelfEditCredentials.screenOnly(input.env.redactor) : await SelfEditCredentials.open(binding.input.receipt, input.env.redactor);
    stage = SelfEditBindingOpenStage.Policy;
    binding.policy = await SelfEditParentPolicy.open({ directory: join(dirname(input.receipt.rootPath), "storage"), scope: { jobId: job.jobId, callerId: input.caller.id, callerKind: input.caller.kind, sessionId: input.parent.sessionId, parentTurnId: input.parent.turnId, startAttempt: input.parent.startAttempt }, permissions: structuredClone(frame.step.permissions ?? {}), autoApprove: frame.step.autoApprove, safe: text => binding.credentialsOwner.safe(text), reserve: input.reservePolicy,
      readPin: async () => {
        const current = await binding.current();
        if (current.parentPolicy.state === SelfEditParentPolicyState.Captured) {
          const { parentTurnId, startAttempt, policyDigest } = current.parentPolicy;
          return { parentTurnId, startAttempt, policyDigest };
        }
        if (current.phase !== SelfEditPhase.Editing || current.builder.state !== SelfEditChildState.Unbound) throw new Error("Original parent policy is unavailable");
        return null;
      },
      capture: async pin => {
        const current = await binding.current();
        try {
          await binding.service(input.env.uow).apply({ jobId: current.jobId, eventId: newId(), attempt: current.attempt, expectedRevision: current.revision, leaseGeneration: current.leaseGeneration, occurredAt: input.env.clock.now().toISOString(), kind: SelfEditEventKind.ParentPolicyCaptured, payload: pin });
          await input.env.uow.commit();
        } catch (error) { await input.env.uow.rollback(); throw error; }
      },
      verifyOriginal: async scope => {
        await binding.read(async unit => {
          const original = await unit.turns.get(scope.parentTurnId);
          const originalCaller = original?.request["caller"];
          if (!original || original.sessionId !== scope.sessionId || original.tenant !== input.tenant || original.externalRef !== selfEditParentRef(scope.jobId, scope.startAttempt) || typeof originalCaller !== "object" || originalCaller === null || !("id" in originalCaller) || originalCaller.id !== scope.callerId || !("kind" in originalCaller) || originalCaller.kind !== scope.callerKind) throw new Error("Original policy turn differs");
        });
      },
    });
    if (input.recovery) {
      stage = SelfEditBindingOpenStage.Recovery;
      binding.credentialsOwner = await SelfEditPreparationAdapter.openRecovery(input.recovery, input.env.redactor, async () => {
        await binding.current();
        if (frame.step.cancellation.requested !== null) throw new Error("Recovery parent was cancelled");
      });
      binding.policy.assertSafe(text => binding.credentialsOwner.safe(text));
    }
    stage = SelfEditBindingOpenStage.Grant;
    await binding.current();
    frame.step.permissions = binding.policy.grant(frame.step.permissions ?? {});
    frame.step.autoApprove = binding.policy.autoApprove(frame.step.autoApprove);
    return binding;
    } catch { throw new SelfEditBindingOpenRefused(stage); }
  }
  private service(unit: ISessionUnitOfWork): SelfEditJobsService { return new SelfEditJobsService({ uow: unit, tenant: this.input.tenant, access: this.input.env.access, now: () => this.input.env.clock.now() }); }
  private async current(activeParent = true): Promise<SelfEditJob> {
    this.policy?.assert();
    return this.read(async unit => {
      const { parent, capture, receipt, caller } = this.input, env = { ...this.input.env, uow: unit };
      const job = await this.service(unit).get(caller, capture.jobId);
      if (activeParent && Date.parse(job.deadline) <= env.clock.now().getTime()) throw new Error("Job deadline expired");
      if (!job.authorization.envCopy || capture.executionMode !== SelfEditExecutionMode.TrustedSameUser || job.authorization.executionMode !== capture.executionMode || receipt.execution.network !== capture.executionMode || !isDeepStrictEqual(preparedWorkspace(job), { workspaceId: receipt.workspaceId, rootPath: receipt.rootPath, branch: receipt.branch, receiptId: receipt.receiptId })) throw new Error("Canonical preparation receipt or execution authority differs");
      const turn = await env.uow.turns.get(parent.turnId), session = await env.uow.sessions.get(parent.sessionId), project = await env.uow.sessionProjects.get(parent.sessionId);
      if (!turn || parent.startAttempt > job.attempt || turn.externalRef !== selfEditParentRef(job.jobId, parent.startAttempt)) throw new Error("Parent turn is not the recorded self-edit invocation");
      const issue = job.issueId === null ? null : await env.uow.issues.get(job.tenant, job.issueId);
      if (activeParent && (!turn || !HELD_TURN_STATES.includes(turn.state) || await env.uow.turns.holderOf(parent.turnId) !== env.worker)) throw new Error("Actual parent turn is not held by this worker");
      if (job.sessionId !== parent.sessionId || job.callerId !== caller.id || job.callerKind !== caller.kind || job.tenant !== this.input.tenant || !session || session.tenant !== job.tenant || !turn || turn.sessionId !== session.id || turn.tenant !== job.tenant || !project || project.projectId !== capture.projectId || !issue || issue.sessionId !== session.id || issue.projectId !== project.projectId || receipt.jobId !== job.jobId || capture.repoIdentity !== job.target.repoIdentity || capture.baseCheckout !== job.target.baseCheckout || capture.baseRef !== job.target.baseRef || capture.capturedBaseSha !== job.target.capturedBaseSha || normalizePath(receipt.rootPath) !== normalizePath(join(capture.workspacesRoot, receipt.workspaceId, capture.repoName)) || normalizePath(receipt.env.sourcePath) !== normalizePath(capture.envSource) || normalizePath(receipt.env.destinationPath) !== normalizePath(join(receipt.rootPath, ".env")) || !isDeepStrictEqual(receipt.env.credentialNames, capture.permittedCredentialNames)) throw new Error("Actual job parent provenance is unavailable");
      return job;
    });
  }
  /** Passed directly to SelfEditRuns; values stay private and the exact preparation receipt is required. */
  async credentials(receipt: SelfEditPreparationReceipt): Promise<SelfEditCredentials> {
    await this.current();
    if (!isDeepStrictEqual(receipt, this.input.receipt)) throw new Error("Credential receipt differs");
    return this.credentialsOwner;
  }
  runs(ports: Pick<SelfEditRunPorts, "preparation" | "turns" | "reserveChild">): Pick<SelfEditRuns, "prepare" | "run"> {
    const runner = new SelfEditRuns(this.input.env, this.input.caller, { ...ports, tenant: this.input.tenant, processIdentity: this.input.processIdentity, read: this.read, watch: this.input.watch, credentials: receipt => this.credentials(receipt), confirmConsumersStopped: (binding, operations) => this.confirmConsumersStopped(binding, operations) });
    return { prepare: runner.prepare.bind(runner), run: async input => {
      const frame = this.input.parent.pending();
      if (!frame || frame.step.emit.turnId !== this.input.parent.turnId || frame.context.turn.turnId !== this.input.parent.turnId || frame.step.caller?.id !== this.input.caller.id || frame.step.cancellation.requested !== null) throw new Error("Actual parent invocation is unavailable for delegation");
      const configured = this.input.parent.agent.configuredDelegates.find(delegate => delegate.name === input.delegate.delegate.name);
      if (!configured || configured.agent !== input.delegate.delegate.agent || !isDeepStrictEqual(configured, input.delegate.delegate)) throw new Error("Configured parent delegate differs");
      frame.step.permissions = this.policy!.grant(frame.step.permissions ?? {});
      frame.step.autoApprove = this.policy!.autoApprove(frame.step.autoApprove);
      const delegation = await this.read(unit => unit.toolCalls.get(this.input.parent.turnId, input.delegate.callId));
      if (!delegation || delegation.state !== AiToolCallState.Running || delegation.call.name !== input.delegate.delegate.name || delegation.call.input["task"] !== input.delegate.task || delegation.call.input["issue"] !== input.delegate.issue || delegation.call.toolUseId !== input.delegate.callId) throw new Error("Delegation must name its committed running parent call");
      const controller = new AbortController(), abort = () => controller.abort(); let finished = false;
      input.delegate.signal?.addEventListener("abort", abort, { once: true }); if (input.delegate.signal?.aborted) abort();
      void frame.step.cancellation.wait().then(() => { if (!finished) abort(); });
      try { return await runner.run({ ...input, parentTurnId: this.input.parent.turnId, parentPermissions: structuredClone(frame.step.permissions ?? {}), parentAutoApprove: frame.step.autoApprove, delegate: { ...input.delegate, approver: this.input.parent.agent.approver, signal: controller.signal } }); }
      finally { finished = true; input.delegate.signal?.removeEventListener("abort", abort); }
    } };
  }

  async runGate(submitted: SelfEditCommandScope, context: SelfEditBoundGateContext): Promise<SelfEditGateReceipt> {
    const command = Object.freeze({ ...submitted, argv: Object.freeze([...submitted.argv]) });
    if (!this.credentialsOwner.safe(JSON.stringify(command))) throw new Error("Sensitive gate arguments are refused");
    const parent = this.input.parent, authorization = parent.pending();
    if (!authorization || authorization.step.emit.turnId !== parent.turnId || authorization.context.turn.turnId !== parent.turnId || authorization.step.agent.id !== parent.agent.identity.id || authorization.step.caller?.id !== this.input.caller.id || ![...parent.agent.graph.nodes.values()].some(node => node === authorization.approval && node instanceof Approval)) throw new Error("Original active parent approval owner is required");
    authorization.step.permissions = this.policy!.grant(authorization.step.permissions ?? {});
    authorization.step.autoApprove = this.policy!.autoApprove(authorization.step.autoApprove);
    const pending = aiAgentContextCalls(authorization.context).find(call => call.toolUseId === authorization.toolUseId);
    const exactInput = { command: command.argv.join(" "), workdir: context.rootPath };
    if (!pending || pending.state !== AiToolCallState.Pending || pending.name !== BuiltinTool.Bash || !isDeepStrictEqual(pending.input, exactInput)) throw new Error("Pending parent call does not name this exact gate");
    const persisted = await this.read(unit => unit.toolCalls.get(parent.turnId, pending.callId));
    if (!persisted || persisted.toolUseId !== pending.toolUseId || persisted.state !== AiToolCallState.Pending || !isDeepStrictEqual(persisted.call.input, exactInput)) throw new Error("Pending gate was not committed by the original journal");
    const controller = new AbortController(); let deciding = false;
    const abort = () => { controller.abort(); if (deciding && authorization.step.cancellation.requested === null) authorization.step.cancellation.cancel("The owned self-edit approval was stopped"); };
    const fresh = async () => {
      const current = await this.current();
      const workspace = current.phase === SelfEditPhase.Verifying ? current.candidate.workspace : current.phase === SelfEditPhase.Proving ? current.integration.trialWorkspace : null;
      if (!workspace || current.jobId !== context.job.jobId || current.attempt !== context.job.attempt || current.revision !== context.job.revision || current.leaseGeneration !== context.job.leaseGeneration || !isDeepStrictEqual(current.authorization, context.job.authorization) || normalizePath(workspace.rootPath) !== normalizePath(context.rootPath) || normalizePath(workspace.rootPath) !== normalizePath(join(this.input.capture.workspacesRoot, workspace.workspaceId, this.input.capture.repoName)) || controller.signal.aborted || authorization.step.cancellation.requested !== null || Date.now() >= context.deadline || this.input.env.clock.now().getTime() >= Date.parse(current.deadline)) throw new Error("Stale or foreign gate binding");
      return { current, workspace };
    };
    const validate = async () => {
      const { current, workspace } = await fresh();
      noLinks(workspace.rootPath);
      const git = trustedWorktreeGit();
      if (normalizePath(realpathSync(git(["rev-parse", "--path-format=absolute", "--git-common-dir"], workspace.rootPath))) !== normalizePath(current.target.repoIdentity)) throw new Error("Gate repository identity differs");
      const sha = current.phase === SelfEditPhase.Verifying ? current.candidate.candidateSha : current.phase === SelfEditPhase.Proving ? current.integration.mergeSha : null;
      if (git(["rev-parse", "HEAD"], workspace.rootPath) !== sha || git(["status", "--porcelain", "--untracked-files=all"], workspace.rootPath) !== "") throw new Error("Gate input changed");
    };
    let unwatch = () => {}; let execution: SelfEditExecution | undefined, started: AiAgentContext | undefined;
    const timer = setTimeout(abort, Math.max(0, Math.min(2147483647, context.deadline - Date.now())));
    context.signal?.addEventListener("abort", abort, { once: true }); if (context.signal?.aborted) abort();
    void authorization.step.cancellation.wait().then(abort);
    try {
      unwatch = this.input.watch(context.job.jobId, () => { void fresh().catch(abort); });
      await validate();
      const storage = resolve(dirname(context.rootPath), "storage");
      if (!existsSync(storage)) mkdirSync(storage, { mode: 0o700 });
      noLinks(storage); await trustedSecretFiles.restrictDirectory(storage); await validate();
      execution = new SelfEditExecution({ jobId: context.job.jobId, attempt: context.job.attempt, owner: this.input.processIdentity, receipt: { rootPath: context.rootPath, execution: { ...this.input.receipt.execution, storagePath: join(storage, "candidate.db") } }, role: SelfEditRunRole.Builder, commands: context.job.authorization.commands, credentials: this.credentialsOwner, credentialNames: this.input.credentialNames, signal: controller.signal, validate, quarantine: abort });
      this.executions.set(execution, join(storage, "operations")); execution.bind(parent.sessionId);
      const receipt = await execution.runGate(command, { authorize: async () => {
        await validate();
        deciding = true;
        try { const accepted = await authorizePendingTool(authorization); parent.acceptContext(accepted.context); started = await startAuthorizedTool(authorization, accepted); parent.acceptContext(started); }
        catch (error) { if (error instanceof AiToolAuthorizationRefused) parent.acceptContext(error.context); throw new Error("Existing parent approval refused gate"); }
        finally { deciding = false; }
        await validate();
      }, errorCount: this.input.errorCount });
      if (!started) throw new Error("Gate has no committed running call");
      parent.acceptContext(await finishAuthorizedTool({ ...authorization, context: started }, aiToolCompleted(JSON.stringify(receipt)))); started = undefined;
      return receipt;
    } catch (error) {
      if (started) parent.acceptContext(await finishAuthorizedTool({ ...authorization, context: started }, aiToolFailedWith(AiToolErrorKind.Target, AiErrorCode.SelfEditConflict, "The owned gate failed or requires reconciliation")));
      throw error;
    } finally {
      unwatch(); clearTimeout(timer); context.signal?.removeEventListener("abort", abort);
      if (execution) await execution.aclose();
    }
  }

  confirmGatesStopped(): boolean {
    return [...this.executions].every(([execution, directory]) => execution.consumersStopped && execution.operationIntents.every(intent => intent.jobId === this.input.capture.jobId && intent.sessionId === this.input.parent.sessionId && observeSelfEditOperation(intent, directory).state === "stopped"));
  }

  async confirmConsumersStopped(binding: SelfEditChildBinding, operations: SelfEditOperationOwner): Promise<boolean> {
    const job = await this.current(false);
    if (!children(job).some(one => isDeepStrictEqual(one, binding)) || !operations.consumersStopped) return false;
    const stopped = await this.read(async unit => {
      const session = await unit.sessions.get(binding.childSessionId), turn = await unit.turns.get(binding.childTurnId), project = await unit.sessionProjects.get(binding.childSessionId);
      return !!session && session.parentSessionId === job.sessionId && session.parentTurnId === binding.parentTurnId && session.parentCallId === binding.parentCallId && !!turn && turn.sessionId === session.id && sessionTurnStateTerminal(turn.state) && !(await unit.turns.current(session.id)) && !!project && project.projectId === binding.projectId && project.workspace === binding.workspaceId && (await unit.sessions.childrenOf(session.id)).length === 0;
    });
    if (!stopped) return false;
    const directory = join(this.input.capture.workspacesRoot, binding.workspaceId, "storage", "operations");
    // Base-advance retries retain reviewed child bindings. Old owned consumers may be observed stopped, never adopted as a new execution result.
    return operations.operationIntents.every(intent => intent.jobId === job.jobId && Number.isSafeInteger(intent.attempt) && intent.attempt >= 1 && intent.attempt <= job.attempt && intent.sessionId === binding.childSessionId && observeSelfEditOperation(intent, directory).state === "stopped");
  }
  async stopChild(binding: SelfEditChildBinding): Promise<void> {
    const job = await this.current();
    if (!children(job).some(one => isDeepStrictEqual(one, binding))) throw new Error("Cannot stop a foreign child");
    await requestCancel(this.input.env, { caller: this.input.caller, sessionId: binding.childSessionId, turnId: binding.childTurnId, by: "system", reason: "The self-edit owner stopped its child" });
    await this.input.env.uow.commit();
  }
}
