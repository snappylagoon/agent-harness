import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";
import { realpathSync } from "node:fs";
import { AiTurnOutcome, BuiltinTool, aiAgentResponseOutputText } from "@agent-harness/agent";
import type { AiPermissionSettings, AiToolAccess } from "@agent-harness/agent";
import { SelfEditChildState, SelfEditEventKind, SelfEditExecutionMode, SelfEditPhase, newId } from "@agent-harness/core";
import type { AiCaller, SelfEditChildBinding, SelfEditEvent, SelfEditJob, SelfEditWorkspace, SelfEditTrialWorkspace } from "@agent-harness/core";
import { normalizePath, trustedWorktreeGit } from "@agent-harness/plugin-projects";
import { SelfEditJobsService } from "../services/SelfEditJobs";
import { IssueService, childLabels, delegateBrief, delegateResultNotes, settleIssueFor, settleOf, startIssueFor } from "../services";
import type { IDelegateLifecycle } from "../services/DelegateLifecycle";
import { SessionDelegateRunner } from "../services/SessionSubAgents";
import type { SubAgentTurns } from "../services/SessionSubAgents";
import type { SessionEnv } from "../services/Support";
import type { CapturedPreparation, SelfEditPreparationAdapter, SelfEditPreparationReceipt } from "./Prepare";
import { SelfEditCredentials } from "./Credentials";
import { SelfEditExecution, SelfEditRunRole, type SelfEditOperationOwner, type SelfEditCredentialPort } from "./Execution";
import type { SelfEditProcessIdentity } from "./NativeProcess";
import { noLinks } from "./SecretFiles";
import type { SelfEditRead } from "./ReadOwner";

export { SelfEditRunRole } from "./Execution";
export type { SelfEditOperationOwner } from "./Execution";
export type { SelfEditOperationReceipt, SelfEditOperationIntent, SelfEditProcessIdentity } from "./NativeProcess";
export interface SelfEditRunFence { readonly jobId: string; readonly attempt: number; readonly revision: number; readonly leaseGeneration: number }
export interface SelfEditRunPorts {
  readonly tenant: string;
  readonly processIdentity: SelfEditProcessIdentity;
  /** Canonical effect-owner lease, distinct from the preparation adapter's filesystem lock. Release after binding commits. */
  readonly reserveChild: (jobId: string) => Promise<() => void | Promise<void>>;
  readonly preparation: Pick<SelfEditPreparationAdapter, "prepare" | "cleanup">;
  readonly turns: SubAgentTurns;
  readonly read?: SelfEditRead;
  /** Trusted binding may retain its verified ephemeral credential owner for later authorized gates. */
  readonly credentials?: (receipt: SelfEditPreparationReceipt) => Promise<SelfEditCredentialPort>;
  /** Existing committed job event/invalidation owner calls this; replay is checked against canonical storage. */
  readonly watch: (jobId: string, changed: () => void) => () => void;
  /** Process owner must prove all consumers it authorized stopped; direct parent exit alone is insufficient. */
  readonly confirmConsumersStopped: (binding: SelfEditChildBinding, operations: SelfEditOperationOwner) => Promise<boolean>;
}
type DelegateInput = Parameters<SessionDelegateRunner["run"]>[0];
interface SelfEditChildRunCommon {
  readonly fence: SelfEditRunFence;
  readonly capture: CapturedPreparation;
  readonly parentTurnId: string;
  /** Effective grant from the existing trusted parent invocation, including turn-only caps. */
  readonly parentPermissions: AiPermissionSettings;
  readonly parentAutoApprove?: AiToolAccess | null;
  readonly delegate: DelegateInput;
}
export type SelfEditChildRunInput = SelfEditChildRunCommon & (
  | { readonly role: typeof SelfEditRunRole.Builder; readonly receipt: SelfEditPreparationReceipt;
      /** Trusted config maps exact authorized commands to permitted credential names, never values. */
      readonly credentialNames: Readonly<Record<string, readonly string[]>> }
  | { readonly role: typeof SelfEditRunRole.Reviewer; readonly workspace: SelfEditWorkspace | SelfEditTrialWorkspace }
);
export interface SelfEditChildRunReceipt {
  readonly jobId: string; readonly attempt: number; readonly childSessionId: string;
  readonly workspaceId: string; readonly candidateSha: string; readonly sourceMerged: false;
  readonly role: SelfEditRunRole; readonly output: string;
  readonly executionMode: typeof SelfEditExecutionMode.TrustedSameUser;
}

/** Vertical effect runner, using the canonical job reducer/service and existing session/issue delegate owner. */
export class SelfEditRuns {
  constructor(private readonly env: SessionEnv, private readonly caller: AiCaller, private readonly ports: SelfEditRunPorts) {}
  private service(env = this.env): SelfEditJobsService { return new SelfEditJobsService({ uow: env.uow, access: env.access, tenant: this.ports.tenant, now: () => env.clock.now() }); }

  private inspect<T>(read: (env: SessionEnv) => Promise<T>): Promise<T> {
    return this.ports.read ? this.ports.read(unit => read({ ...this.env, uow: unit })) : read(this.env);
  }
  private async load(fence: SelfEditRunFence, scope?: SessionEnv): Promise<SelfEditJob> {
    const job = scope ? await this.service(scope).get(this.caller, fence.jobId) : await this.inspect(env => this.service(env).get(this.caller, fence.jobId));
    if (!job || job.callerId !== this.caller.id || job.attempt !== fence.attempt || job.revision !== fence.revision || job.leaseGeneration !== fence.leaseGeneration || Date.parse(job.deadline) <= this.env.clock.now().getTime()) throw new Error("Stale or unauthorized self-edit run");
    return job;
  }
  private event(job: SelfEditJob, fact: Pick<SelfEditEvent, "kind" | "payload">): SelfEditEvent {
    return { ...fact, jobId: job.jobId, eventId: newId(), attempt: job.attempt, expectedRevision: job.revision, leaseGeneration: job.leaseGeneration, occurredAt: this.env.clock.now().toISOString() } as SelfEditEvent;
  }
  private target(job: SelfEditJob, capture: CapturedPreparation): void {
    if (process.platform !== "win32") throw new Error("This process ownership boundary is unavailable on this platform");
    if (job.jobId !== capture.jobId || !job.authorization.envCopy || job.authorization.executionMode !== capture.executionMode || capture.executionMode !== SelfEditExecutionMode.TrustedSameUser || !["repoIdentity", "baseCheckout", "baseRef", "capturedBaseSha"].every(key => job.target[key as keyof typeof job.target] === capture[key as keyof CapturedPreparation])) throw new Error("Preparation does not match explicit job authorization or available execution boundary");
  }

  async prepare(fence: SelfEditRunFence, capture: CapturedPreparation, signal?: AbortSignal): Promise<SelfEditPreparationReceipt> {
    let job = await this.load(fence); this.target(job, capture);
    if (job.phase === SelfEditPhase.Requested) {
      job = await this.service().apply(this.event(job, { kind: SelfEditEventKind.RequestValidated, payload: { reservationId: `selfedit-${job.jobId}` } }));
      await this.env.uow.commit();
    }
    if (job.phase !== SelfEditPhase.Preparing) throw new Error("Job is not preparing");
    const receipt = await this.ports.preparation.prepare(capture, signal);
    await this.load(job);
    await this.service().apply(this.event(job, { kind: SelfEditEventKind.WorkspaceReady, payload: { workspace: { workspaceId: receipt.workspaceId, rootPath: receipt.rootPath, branch: receipt.branch, receiptId: receipt.receiptId } } }));
    await this.env.uow.commit();
    return receipt;
  }

  async run(input: SelfEditChildRunInput): Promise<SelfEditChildRunReceipt> {
    const release = await this.ports.reserveChild(input.fence.jobId);
    let held = true;
    const releaseOnce = async () => { if (held) { held = false; await release(); } };
    try { return await this.runOwned(input, releaseOnce); }
    finally { await releaseOnce(); }
  }

  private async runOwned(input: SelfEditChildRunInput, releaseSlot: () => Promise<void>): Promise<SelfEditChildRunReceipt> {
    let job = await this.load(input.fence); this.target(job, input.capture);
    const builder = input.role === SelfEditRunRole.Builder;
    if ((builder && (job.phase !== SelfEditPhase.Editing || job.builder.state !== SelfEditChildState.Unbound)) || (!builder && !(
      job.phase === SelfEditPhase.Reviewing && job.reviewer.state === SelfEditChildState.Unbound || job.phase === SelfEditPhase.Proving && job.finalReviewer.state === SelfEditChildState.Unbound))) throw new Error("Job does not have an unbound child slot");
    const workspace = job.phase === SelfEditPhase.Editing ? job.workspace : job.phase === SelfEditPhase.Reviewing ? job.candidate.workspace : job.phase === SelfEditPhase.Proving ? job.integration.trialWorkspace : null;
    const supplied = input.role === SelfEditRunRole.Builder ? { workspaceId: input.receipt.workspaceId, rootPath: input.receipt.rootPath, branch: input.receipt.branch, receiptId: input.receipt.receiptId } : input.workspace;
    if (!workspace || !isDeepStrictEqual(workspace, supplied)) throw new Error("Job workspace receipt differs");
    noLinks(workspace.rootPath);
    if (normalizePath(workspace.rootPath) !== normalizePath(join(input.capture.workspacesRoot, workspace.workspaceId, input.capture.repoName))) throw new Error("Child workspace is outside the authorized project slot");
    const executionReceipt = input.role === SelfEditRunRole.Builder ? input.receipt : { rootPath: workspace.rootPath, execution: {
      inheritEnvironment: false as const, allowedHostEnvironmentNames: [], bunArgs: ["--no-env-file"] as const, dotenvLoaders: "disabled" as const,
      provider: "fake" as const, storagePath: join(input.capture.workspacesRoot, workspace.workspaceId, "storage", "candidate.db"), network: job.authorization.executionMode,
    } };
    const { parent, parentTurn, parentBinding, issue } = await this.inspect(async env => ({
      parent: await env.uow.sessions.get(job.sessionId), parentTurn: await env.uow.turns.get(input.parentTurnId),
      parentBinding: await env.uow.sessionProjects.get(job.sessionId), issue: job.issueId === null ? null : await env.uow.issues.get(job.tenant, job.issueId),
    }));
    if (!parent || !parentTurn || parentTurn.sessionId !== parent.id || !parentBinding || parentBinding.projectId !== input.capture.projectId || !issue || issue.sessionId !== parent.id || issue.projectId !== parentBinding.projectId || input.delegate.issue !== issue.number) throw new Error("Job parent/project/issue identity is unresolved");
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), Math.min(2147483647, Math.max(0, Date.parse(job.deadline) - this.env.clock.now().getTime())));
    const validateInUnit = async (env?: SessionEnv) => {
      const current = await this.load(job, env);
      if (current.phase !== job.phase || controller.signal.aborted) throw new Error("Self-edit child is no longer current");
      const git = trustedWorktreeGit();
      noLinks(workspace.rootPath);
      if (normalizePath(realpathSync(git(["rev-parse", "--path-format=absolute", "--git-common-dir"], workspace.rootPath))) !== normalizePath(input.capture.repoIdentity)) throw new Error("Child repository identity changed");
      if (workspace.branch === null ? git(["rev-parse", "--abbrev-ref", "HEAD"], workspace.rootPath) !== "HEAD" : git(["symbolic-ref", "HEAD"], workspace.rootPath) !== `refs/heads/${workspace.branch}`) throw new Error("Child checkout identity changed");
      if (!builder) {
        const sha = current.phase === SelfEditPhase.Reviewing ? current.candidate.candidateSha : current.phase === SelfEditPhase.Proving ? current.integration.mergeSha : null;
        if (git(["rev-parse", "HEAD"], workspace.rootPath) !== sha || git(["status", "--porcelain", "--untracked-files=all"], workspace.rootPath) !== "") throw new Error("Read-only review input changed");
        if (current.phase === SelfEditPhase.Proving && git(["rev-parse", "HEAD^{tree}"], workspace.rootPath) !== current.integration.treeSha) throw new Error("Final review tree changed");
      }
    };
    const validate = () => validateInUnit();
    const abort = () => controller.abort();
    input.delegate.signal?.addEventListener("abort", abort, { once: true });
    if (input.delegate.signal?.aborted) abort();
    let unwatch = () => {};
    let execution: SelfEditExecution | undefined, binding: SelfEditChildBinding | undefined;
    try {
      unwatch = this.ports.watch(job.jobId, () => { void this.load(job).catch(abort); });
      if (this.env.redactor === null) throw new Error("Trusted sensitive-output owner is required");
      let credentials: SelfEditCredentialPort = SelfEditCredentials.screenOnly(this.env.redactor);
      if (builder) {
        credentials = this.ports.credentials ? await this.ports.credentials(input.receipt) : await SelfEditCredentials.open(input.receipt, this.env.redactor);
        await validate();
        // The copied file is consumed only here. No implicit Bun/Vite/dotenv loader can read it in the child's cwd.
        await this.ports.preparation.cleanup(input.capture, input.receipt);
      }
      if (!credentials.safe(JSON.stringify(job.authorization.commands))) throw new Error("Command argv contains sensitive material");
      execution = new SelfEditExecution({ owner: this.ports.processIdentity, jobId: job.jobId, attempt: job.attempt, receipt: executionReceipt, role: input.role, commands: job.authorization.commands, credentials, credentialNames: input.role === SelfEditRunRole.Builder ? input.credentialNames : {}, signal: controller.signal, validate, quarantine: abort });
      const runtime = execution;
      const scopedLifecycle: IDelegateLifecycle | null | undefined = this.env.delegateLifecycle ?? {
        async prepare(prep) {
          if (prep.issueNumber !== issue.number || prep.scopedIssueId !== issue.id) {
            throw new Error("Scoped child requires its job-owned issue");
          }
          return {
            labels: childLabels(prep.parentLabels, issue.number),
            message: delegateBrief(issue, prep.task, prep.scrub),
            async onStart(start) {
              const svc = new IssueService({ uow: start.unit, access: prep.access, tenant: prep.parentTenant, clock: prep.clock });
              await startIssueFor(svc, prep.caller, { issue, delegate: prep.delegate, childSessionId: start.childSessionId, childTurnId: start.childTurnId, jobId: start.jobId, agentRef: start.agentRef });
            },
            async onSettle(settle) {
              const svc = new IssueService({ uow: settle.unit, access: prep.access, tenant: prep.parentTenant, clock: prep.clock });
              await settleIssueFor(svc, prep.caller, issue.id, prep.delegate, settleOf(prep.delegate, settle.status, settle.said, prep.scrub, false));
              await settle.unit.commit();
            },
          };
        },
        resultNotes: (uow, j) => delegateResultNotes(uow, j),
      };
      const env: SessionEnv = { ...this.env, delegateLifecycle: scopedLifecycle, scrubText: text => this.env.redactor!.scrub(this.env.scrubText?.(text) ?? text) };
      const runner = new SessionDelegateRunner(env, this.ports.turns, parent.id, input.parentTurnId, input.delegate.approver, input.parentPermissions, {
        projectId: parentBinding.projectId, workspaceId: workspace.workspaceId, issueId: issue.id, jobId: job.jobId,
        runtime, permissions: builder ? {} : { deny: [BuiltinTool.FileWrite, BuiltinTool.Bash] }, autoApprove: input.parentAutoApprove ?? null, validate, validateInUnit,
        afterCommit: releaseSlot,
        beforeExecute: async ({ env: childEnv, child, childTurnId }) => {
          await this.load(job, childEnv);
          if (controller.signal.aborted) throw new Error("Child binding cancelled");
          binding = { childSessionId: child.id, childTurnId, parentTurnId: input.parentTurnId, parentCallId: input.delegate.callId, projectId: parentBinding.projectId, workspaceId: workspace.workspaceId, issueId: issue.id };
          job = await this.service(childEnv).apply(this.event(job, { kind: builder ? SelfEditEventKind.BuilderBound : SelfEditEventKind.ReviewerBound, payload: binding }));
          runtime.bind(child.id);
        },
      });
      const result = await runner.run({ ...input.delegate, signal: controller.signal, caller: this.caller });
      await validate();
      if (!binding || result.childSessionId !== binding.childSessionId || result.response.status !== AiTurnOutcome.Completed || !credentials.safe(JSON.stringify(result.response))) throw new Error("Child did not produce a safe completed result");
      if (!execution.consumersStopped || !(await this.ports.confirmConsumersStopped(binding, execution))) throw new Error("Owned consumer exit is unconfirmed");
      const git = trustedWorktreeGit();
      const candidateSha = git(["rev-parse", "HEAD"], workspace.rootPath);
      if (normalizePath(realpathSync(git(["rev-parse", "--path-format=absolute", "--git-common-dir"], workspace.rootPath))) !== normalizePath(input.capture.repoIdentity)) throw new Error("Candidate repository identity changed");
      if (workspace.branch === null ? git(["rev-parse", "--abbrev-ref", "HEAD"], workspace.rootPath) !== "HEAD" : git(["symbolic-ref", "HEAD"], workspace.rootPath) !== `refs/heads/${workspace.branch}`) throw new Error("Candidate branch identity changed");
      git(["merge-base", "--is-ancestor", input.capture.capturedBaseSha, candidateSha], workspace.rootPath);
      if (builder && candidateSha === input.capture.capturedBaseSha) throw new Error("Builder did not commit a candidate");
      if (git(["status", "--porcelain", "--untracked-files=all"], workspace.rootPath) !== "" || git(["ls-files", "--", ".env"], workspace.rootPath) !== "") throw new Error("Candidate is dirty or tracks an env file");
      if (!builder && job.phase === SelfEditPhase.Reviewing && candidateSha !== job.candidate.candidateSha) throw new Error("Review candidate changed");
      if (!builder && job.phase === SelfEditPhase.Proving && candidateSha !== job.integration.mergeSha) throw new Error("Final review merge changed");
      if (builder) {
        job = await this.service().apply(this.event(job, { kind: SelfEditEventKind.CandidateCommitted, payload: { candidateSha } }));
        await this.env.uow.commit();
      }
      return { jobId: job.jobId, attempt: job.attempt, childSessionId: binding.childSessionId, workspaceId: workspace.workspaceId, candidateSha, sourceMerged: false, role: input.role, output: aiAgentResponseOutputText(result.response), executionMode: SelfEditExecutionMode.TrustedSameUser };
    } catch {
      const current = await this.inspect(env => env.uow.selfEditJobs.get(job.tenant, job.jobId));
      if (current?.attempt === job.attempt && (current.phase === SelfEditPhase.Editing || current.phase === SelfEditPhase.Reviewing || current.phase === SelfEditPhase.Proving)) {
        await this.service().apply(this.event(current, { kind: SelfEditEventKind.StepFailed, payload: { failureCode: "child_run_failed" } }));
        await this.env.uow.commit();
      }
      throw new Error("Self-edit child failed, was stopped or requires reconciliation");
    } finally {
      unwatch(); input.delegate.signal?.removeEventListener("abort", abort);
      clearTimeout(deadline);
      if (execution) await execution.aclose();
      if (binding && execution?.consumersStopped && await this.ports.confirmConsumersStopped(binding, execution)) {
        const current = await this.inspect(env => env.uow.selfEditJobs.get(job.tenant, job.jobId));
        if (current?.attempt === job.attempt && current.phase === SelfEditPhase.Cancelling) {
          if (input.role === SelfEditRunRole.Builder) await this.ports.preparation.cleanup(input.capture, input.receipt);
          await this.service().apply(this.event(current, { kind: SelfEditEventKind.CancellationVerified, payload: { resultReceiptId: `stopped:${binding.childTurnId}`, sourceMerged: false } }));
          await this.env.uow.commit();
        }
      }
    }
  }
}
