import { AiCallerKind, AiErrorCode, newId, SelfEditParentPolicyState } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { SelfEditCreateSchema, type CreateSelfEditInput } from "@agent-harness/core";
import { nextSelfEditState, SelfEditEventKind, SelfEditPhase, selfEditTerminal, type SelfEditEvent, type SelfEditJob } from "@agent-harness/core";
import { canConfigureTypes, type IAccessPolicy } from "../Access";
import { SessionConflict, SessionNotFound, SessionRefused } from "../Errors";
import type { ISessionUnitOfWork } from "../repositories/UnitOfWork";
import type { ISecretRedactor } from "../secrets/SecretStore";

export type SelfEditJobsOptions = { readonly uow: ISessionUnitOfWork; readonly tenant: string; readonly access: IAccessPolicy; readonly now?: () => Date; readonly redactor?: Pick<ISecretRedactor, "scrub"> };
export type SelfEditCommandInput = { readonly jobId: string; readonly commandId: string; readonly expectedRevision: number };
/** Caller owns commit/rollback. This service requests work; effects and their verified facts belong to the runner. */
export class SelfEditJobsService {
  constructor(private readonly options: SelfEditJobsOptions) {}
  async create(caller: AiCaller, raw: CreateSelfEditInput): Promise<SelfEditJob> {
    if (!Object.values(AiCallerKind).some(kind => kind === caller.kind)) throw new SessionRefused(AiErrorCode.SelfEditInvalid, "authenticated caller kind is required");
    const parsed = SelfEditCreateSchema.safeParse(raw);
    if (!parsed.success) throw new SessionRefused(AiErrorCode.SelfEditInvalid, "invalid self-edit request");
    const input = parsed.data;
    await this.session(caller, input.sessionId, true);
    const serialized = JSON.stringify(input);
    if (this.options.redactor && this.options.redactor.scrub(serialized) !== serialized) throw new SessionRefused(AiErrorCode.SelfEditInvalid, "self-edit requests cannot contain resolved secret values");
    const existing = await this.options.uow.selfEditJobs.byRequest(this.options.tenant, caller.id, input.requestId);
    if (existing) {
      const { requestId, sessionId, issueId, target, authorization, deadline } = existing;
      if (existing.callerKind !== caller.kind || requestId !== input.requestId || sessionId !== input.sessionId || issueId !== input.issueId || deadline !== input.deadline ||
        Object.keys(target).some(k => target[k as keyof typeof target] !== input.target[k as keyof typeof target]) ||
        Object.keys(authorization).some(k => k !== "commands" && authorization[k as keyof typeof authorization] !== input.authorization[k as keyof typeof authorization]) ||
        JSON.stringify(authorization.commands) !== JSON.stringify(input.authorization.commands)) {
        throw new SessionConflict(AiErrorCode.SelfEditConflict, "request id already identifies different work");
      }
      return existing;
    }
    if (Date.parse(input.deadline) <= this.now().getTime()) throw new SessionRefused(AiErrorCode.SelfEditInvalid, "deadline must be in the future");
    if (input.issueId !== null) {
      const issue = await this.options.uow.issues.get(this.options.tenant, input.issueId);
      if (!issue || issue.sessionId !== input.sessionId) throw new SessionRefused(AiErrorCode.SelfEditInvalid, "issue must belong to this session");
    }
    const job: SelfEditJob = { ...input, jobId: newId(), tenant: this.options.tenant, callerId: caller.id,
      callerKind: caller.kind, parentPolicy: { state: SelfEditParentPolicyState.Uncaptured },
      attempt: 1, revision: 0, leaseGeneration: 0, leaseReceiptId: null, appliedEventIds: [], phase: SelfEditPhase.Requested };
    const stored = await this.options.uow.selfEditJobs.add(job);
    if (stored.jobId !== job.jobId) return this.create(caller, input);
    return stored;
  }
  async get(caller: AiCaller, jobId: string): Promise<SelfEditJob> {
    return this.load(caller, jobId, false);
  }
  async cancel(caller: AiCaller, input: SelfEditCommandInput): Promise<SelfEditJob> {
    const job = await this.load(caller, input.jobId, true);
    this.command(input);
    const eventId = `cancel:${input.commandId}`;
    if (job.appliedEventIds.includes(eventId) || selfEditTerminal(job.phase) || job.phase === SelfEditPhase.Cancelling || job.phase === SelfEditPhase.RollingBack) return job;
    const cancelling = await this.apply({ ...this.envelope(job, input.expectedRevision, eventId), kind: SelfEditEventKind.CancelRequested, payload: {} });
    // CAS prevents a runner from validating a requested job while this no-effects cancellation commits.
    if (job.phase === SelfEditPhase.Requested) return this.apply({ ...this.envelope(cancelling, cancelling.revision, `cancel_verified:${input.commandId}`), kind: SelfEditEventKind.CancellationVerified, payload: { resultReceiptId: `no_effects:${input.commandId}`, sourceMerged: false } });
    return cancelling;
  }
  async retry(caller: AiCaller, input: SelfEditCommandInput): Promise<SelfEditJob> {
    const job = await this.load(caller, input.jobId, true);
    this.command(input);
    const eventId = `retry:${input.commandId}`;
    if (job.appliedEventIds.includes(eventId)) return job;
    if (Date.parse(job.deadline) <= this.now().getTime()) throw new SessionConflict(AiErrorCode.SelfEditConflict, "job deadline expired");
    if (job.phase !== SelfEditPhase.Blocked || job.retry.kind !== "ready") throw new SessionConflict(AiErrorCode.SelfEditConflict, "retry requires a reconciled checkpoint without an active effect owner");
    return this.apply({ ...this.envelope(job, input.expectedRevision, eventId), kind: SelfEditEventKind.RetryRequested, payload: {} });
  }
  /** Trusted adapter entrypoint, deliberately absent from IHost and protocol. Never accept event payloads from clients. */
  async apply(event: SelfEditEvent): Promise<SelfEditJob> {
    const job = await this.options.uow.selfEditJobs.get(this.options.tenant, event.jobId);
    if (!job) throw new SessionNotFound(AiErrorCode.SelfEditNotFound, "self-edit job not found");
    const result = nextSelfEditState(job, event);
    if (!result.accepted) throw new SessionConflict(AiErrorCode.SelfEditConflict, result.reason);
    if (!result.duplicate && !(await this.options.uow.selfEditJobs.update(result.job, job.revision))) throw new SessionConflict(AiErrorCode.SelfEditConflict, "job revision changed");
    return result.job;
  }
  private now(): Date { return this.options.now?.() ?? new Date(); }
  private command(input: SelfEditCommandInput): void {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(input.commandId) || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0) throw new SessionRefused(AiErrorCode.SelfEditInvalid, "invalid command identity or revision");
  }
  private envelope(job: SelfEditJob, expectedRevision: number, eventId: string) {
    return { jobId: job.jobId, eventId, expectedRevision, attempt: job.attempt, leaseGeneration: job.leaseGeneration, occurredAt: this.now().toISOString() };
  }
  private async load(caller: AiCaller, id: string, write: boolean): Promise<SelfEditJob> {
    const job = await this.options.uow.selfEditJobs.get(this.options.tenant, id);
    if (!job) throw new SessionNotFound(AiErrorCode.SelfEditNotFound, "self-edit job not found");
    await this.session(caller, job.sessionId, write);
    return job;
  }
  private async session(caller: AiCaller, sessionId: string, write: boolean): Promise<void> {
    if ([sessionId, caller.id, this.options.tenant].some(value => !value.trim() || value !== value.trim() || value.length > 2048 || /[\x00-\x1f\x7f]/.test(value))) throw new SessionRefused(AiErrorCode.SelfEditInvalid, "nonempty sanitized session, caller and tenant required");
    const session = await this.options.uow.sessions.get(sessionId);
    if (!session || session.tenant !== this.options.tenant || !this.options.access.canView(caller, session) || (write && (!this.options.access.canAdmin(caller, session) || !canConfigureTypes(this.options.access, caller)))) throw new SessionNotFound(AiErrorCode.SelfEditNotFound, "self-edit job not found");
  }
}
