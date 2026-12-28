
import { AiAgentConfigSchema, HookEvent } from "@agent-harness/agent";
import type { AiCaller } from "@agent-harness/core/Authoring";
import { AiCallerSchema } from "@agent-harness/core/Authoring";
import { AiMessageSchema, AiRole, TurnTrigger, aiMessageFromText, aiMessageText } from "@agent-harness/core";
import {
  AiJobState,
  DEFAULT_JOB_SECONDS,
  type AiJobRecord,
  type AiJobStart,
  type IAiJobHost,
  aiJobStateTerminal,
  jobResultText,
} from "@agent-harness/agent/tools/Jobs";
import { SessionAction } from "../Access";
import { SessionNotFound, SessionRefused } from "../Errors";
import { emitAssignmentDelivery } from "../Hooks";
import { reasoningOf } from "../Separators";
import {
  JOB_BATCH_WINDOW_SECONDS,
  TRUSTED_METADATA,
  jobRequestOrigin,
  type Session,
  type SessionJob,
  SessionJobDelivery,
  SessionRequestDisposition,
  SessionRequestKind,
  SessionState,
  type SessionTurn,
  SessionTurnState,
  newSessionJob,
  sessionTurnStateTerminal,
} from "../records";
import { assignmentLifecycleOf, NO_ASSIGNMENT_NOTES } from "./AssignmentLifecycle";
import { messageInputTokens } from "@agent-harness/core/PromptTokens";
import { queuedResultBudget } from "./ResultBudget";
import { turnRequestOf } from "./TurnRequest";
import { loadRunSettings } from "./TurnStart";
import { sendMessage, steerMessage } from "./SessionQueue";
import { type SessionEnv, loadSession } from "./Support";

type Running = { readonly controller: AbortController; reason: string | null };

const RUNNING = new Map<string, Running>();

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function withUnit<T>(env: SessionEnv, work: (env: SessionEnv) => Promise<T>): Promise<T> {
  if (env.openUnit === null) {
    return await work(env);
  }
  const unit = env.openUnit();
  try {
    return await work({ ...env, uow: unit });
  } finally {
    await unit[Symbol.asyncDispose]();
  }
}

export function jobRecordOf(job: SessionJob, caller: AiCaller | null = null): AiJobRecord {
  return {
    id: job.id,
    tool: job.tool,
    callId: job.callId,
    caller: caller ?? (job.callerId !== null ? AiCallerSchema.parse({ id: job.callerId }) : null),
    state: job.state,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    output: job.output,
    error: job.error,
    childSessionId: job.childSessionId,
  };
}

export function jobTriggerMetadata(job: SessionJob, continuesTurnId: string | null): Record<string, string> {
  const metadata: Record<string, string> = {
    [TRUSTED_METADATA.Trigger]: TurnTrigger.JobResult,
    [TRUSTED_METADATA.JobId]: job.id,
    [TRUSTED_METADATA.OriginTurnId]: job.turnId,
    [TRUSTED_METADATA.OriginCallId]: job.callId,
  };
  if (continuesTurnId !== null) {
    metadata[TRUSTED_METADATA.ContinuesTurnId] = continuesTurnId;
  }
  return metadata;
}

function callerOf(job: SessionJob, origin: SessionTurn | null): AiCaller | null {
  if (origin !== null) {
    const parsed = AiCallerSchema.safeParse(origin.request["caller"]);
    if (parsed.success) {
      return parsed.data;
    }
  }
  return job.callerId !== null ? AiCallerSchema.parse({ id: job.callerId }) : null;
}

type Delivered = {
  readonly delivery: SessionJobDelivery;
  readonly turnId: string | null;
  readonly joined?: boolean;
};

const NOT_DELIVERED: Delivered = { delivery: SessionJobDelivery.None, turnId: null };

async function joinPendingTurn(env: SessionEnv, session: Session, turn: SessionTurn, job: SessionJob, text: string): Promise<boolean> {
  const metadata = turn.request["metadata"] as Record<string, string> | undefined;
  if (metadata === undefined || metadata["trigger"] !== TurnTrigger.JobResult || turn.lastEventAt === null) {
    return false;
  }
  if (env.clock.now().getTime() - turn.lastEventAt.getTime() > JOB_BATCH_WINDOW_SECONDS * 1000) {
    return false;
  }
  // A late completion must not jump past requests already waiting for a turn.
  if (metadata[TRUSTED_METADATA.OriginTurnId] !== job.turnId) return false;
  const stored = turn.request["message"];
  const message = typeof stored === "string" ? aiMessageFromText(AiRole.USER, stored) : AiMessageSchema.parse(stored);
  const said = aiMessageText(message);
  if (said.includes(text)) return true;
  const firstId = metadata[TRUSTED_METADATA.JobId];
  const first = firstId ? await env.uow.jobs.get(firstId) : null;
  if (!first || first.callerId !== job.callerId || (first.childSessionId === null) !== (job.childSessionId === null)) return false;
  if ((await env.uow.requests.queued(job.sessionId)).length > 0) return false;
  const addition = aiMessageFromText(AiRole.USER, "\n" + text);
  const { config } = await loadRunSettings(env, session);
  const budget = await queuedResultBudget(env, session, config, turn.originTimelineId, turnRequestOf(turn.request), turn.parentTurnId);
  if (said.length + 2 + text.length > budget.maxInputCharacters) return false;
  if (messageInputTokens(message) + messageInputTokens(addition) > budget.tokens) return false;
  turn.request = { ...turn.request, message: { ...message, content: [...message.content, ...addition.content] } };
  await env.uow.turns.save(turn);
  return true;
}

async function deliverInto(env: SessionEnv, job: SessionJob): Promise<Delivered> {
  const uow = env.uow;
  const session = await uow.sessions.get(job.sessionId, { lock: true });
  const open: readonly SessionState[] = [SessionState.Active, SessionState.Suspended];
  if (session === null || !open.includes(session.state)) {
    return NOT_DELIVERED;
  }
  const origin = await uow.turns.get(job.turnId);
  const caller = callerOf(job, origin);
  if (caller === null) {
    return NOT_DELIVERED;
  }
  const lifecycle = assignmentLifecycleOf(env);
  const notes = lifecycle ? await lifecycle.resultNotes(uow, job) : NO_ASSIGNMENT_NOTES;
  const text = jobResultText({ ...jobRecordOf(job), ...notes });
  const requestOrigin = jobRequestOrigin(job);
  const key = `job:${job.id}`;
  const current = await uow.turns.current(session.id);
  if (current !== null && current.state === SessionTurnState.Pending && (await joinPendingTurn(env, session, current, job, text))) {
    return {
      delivery: current.continuesTurnId !== null ? SessionJobDelivery.Continuation : SessionJobDelivery.NewTurn,
      turnId: current.id,
      joined: true,
    };
  }
  const hasSessionModel = typeof session.labels.model === "string" && session.labels.model.trim() !== "";
  const originReasoning = origin !== null ? reasoningOf(origin.snapshot["settings"]) : null;
  const fallbackSettings =
    !hasSessionModel && origin?.model != null
      ? (() => {
          const withReasoning =
            originReasoning !== null
              ? AiAgentConfigSchema.safeParse({ generation: { text: { model: origin.model, reasoning: originReasoning } } })
              : null;
          return withReasoning?.success
            ? withReasoning.data
            : AiAgentConfigSchema.parse({ generation: { text: { model: origin.model } } });
        })()
      : undefined;
  if (current !== null && current.state !== SessionTurnState.Pending && !sessionTurnStateTerminal(current.state)) {
    const steered = await steerMessage(env, {
      caller,
      sessionId: job.sessionId,
      message: text,
      mode: SessionRequestDisposition.Inject,
      noInterrupt: true,
      idempotencyKey: key,
      externalRef: key,
      metadata: jobTriggerMetadata(job, null),
      origin: requestOrigin,
      ...(fallbackSettings === undefined ? {} : { settings: fallbackSettings }),
    });
    if (steered.request.kind === SessionRequestKind.Steer) {
      return { delivery: SessionJobDelivery.Steered, turnId: current.id };
    }
    return { delivery: SessionJobDelivery.NewTurn, turnId: steered.turn !== null ? steered.turn.id : null };
  }
  const onTimeline = origin !== null ? await uow.turns.tailOfTimeline(origin.originTimelineId, 1) : [];
  const last = onTimeline[onTimeline.length - 1];
  const continues = origin !== null && last !== undefined && last.id === origin.id ? origin.id : null;
  const sent = await sendMessage(env, {
    caller,
    sessionId: job.sessionId,
    message: text,
    idempotencyKey: key,
    externalRef: key,
    metadata: jobTriggerMetadata(job, continues),
    origin: requestOrigin,
    timelineId: origin !== null ? origin.originTimelineId : null,
    ...(fallbackSettings === undefined ? {} : { settings: fallbackSettings }),
  });
  if (sent.turn === null) {
    return { delivery: SessionJobDelivery.NewTurn, turnId: null };
  }
  if (continues !== null) {
    sent.turn.continuesTurnId = continues;
    await uow.turns.save(sent.turn);
    return { delivery: SessionJobDelivery.Continuation, turnId: sent.turn.id };
  }
  return { delivery: SessionJobDelivery.NewTurn, turnId: sent.turn.id };
}

function runPendingTurn(env: SessionEnv, done: Delivered): void {
  if (env.onTurnPending === null || done.turnId === null) return;
  if (done.joined === true) return;
  if (done.delivery !== SessionJobDelivery.NewTurn && done.delivery !== SessionJobDelivery.Continuation) return;
  try {
    env.onTurnPending(done.turnId);
  } catch (error) {
    console.warn(`turn ${done.turnId} (job delivery) could not be started: ${describe(error)}`);
  }
}

export async function deliverJob(env: SessionEnv, given: SessionJob): Promise<boolean> {
  const uow = env.uow;
  try {
    if (!(await uow.jobs.claimDelivery(given.id, env.clock.now()))) {
      await uow.commit();
      return false;
    }
    await uow.commit();
    const job = (await uow.jobs.get(given.id)) ?? given;
    let done: Delivered;
    try {
      done = await deliverInto(env, job);
    } catch (error) {
      await uow.rollback();
      console.warn(`job ${given.id} could not be delivered: ${describe(error)}`);
      if (!(error instanceof SessionRefused) && !(error instanceof SessionNotFound)) return false;
      done = NOT_DELIVERED;
    }
    const parent = env.hooks !== null && job.childSessionId !== null ? await uow.sessions.get(job.sessionId) : null;
    await uow.jobs.recordDelivery(job.id, done.delivery, done.turnId);
    await uow.commit();
    if (parent !== null && job.childSessionId !== null) {
      emitAssignmentDelivery(env, parent, HookEvent.SubagentEnd, {
        agent_name: job.tool,
        child_session_id: job.childSessionId,
        job_id: job.id,
        status: job.state,
      });
    }
    runPendingTurn(env, done);
    return true;
  } catch (error) {
    console.warn(`job ${given.id}: delivery was not made here: ${describe(error)}`);
    try {
      await uow.rollback();
    } catch {
    }
    return false;
  }
}

type Settled = (job: AiJobRecord) => void | Promise<void>;

export class SessionJobHost implements IAiJobHost {
  private readonly listeners = new Set<Settled>();

  private readonly inflight = new Set<Promise<void>>();

  private readonly callers = new Map<string, AiCaller | null>();

  constructor(
    private readonly env: SessionEnv,
    private readonly sessionId: string,
    private readonly turnId: string,
    private readonly workerId: string,
  ) {}

  async start(job: AiJobStart): Promise<AiJobRecord> {
    const stored = newSessionJob({
      sessionId: this.sessionId,
      turnId: this.turnId,
      callId: job.callId,
      tool: job.tool,
      callerId: job.caller !== null ? job.caller.id : null,
      childSessionId: job.childSessionId ?? null,
      startedAt: this.env.clock.now(),
      workerId: this.workerId,
    });
    await withUnit(this.env, async (env) => {
      await env.uow.jobs.add(stored);
      await env.uow.commit();
    });
    this.callers.set(stored.id, job.caller);
    const controls: Running = { controller: new AbortController(), reason: null };
    RUNNING.set(stored.id, controls);
    const work = this.work(stored, job, controls).catch((error: unknown) => {
      console.warn(`job ${stored.id} ended badly: ${describe(error)}`);
    });
    this.inflight.add(work);
    void work.finally(() => this.inflight.delete(work));
    return jobRecordOf(stored, job.caller);
  }

  async idle(): Promise<void> {
    while (this.inflight.size > 0) {
      await Promise.all([...this.inflight]);
    }
  }

  async get(id: string): Promise<AiJobRecord | null> {
    const found = await withUnit(this.env, async (env) => {
      const job = await env.uow.jobs.get(id);
      await env.uow.commit();
      return job;
    });
    return found !== null && found.sessionId === this.sessionId ? jobRecordOf(found, this.callers.get(id) ?? null) : null;
  }

  async running(options?: { readonly subAgents?: boolean }): Promise<number> {
    return await withUnit(this.env, async (env) => {
      const count = await env.uow.jobs.countRunning(this.sessionId, options?.subAgents === true);
      await env.uow.commit();
      return count;
    });
  }

  async cancel(id: string, reason?: string): Promise<boolean> {
    const controls = RUNNING.get(id);
    if (controls === undefined || !this.callers.has(id) || controls.controller.signal.aborted) {
      return false;
    }
    controls.reason = reason ?? "canceled";
    controls.controller.abort(controls.reason);
    return true;
  }

  onSettled(listener: Settled): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private async work(stored: SessionJob, job: AiJobStart, controls: Running): Promise<void> {
    const seconds = job.timeoutSeconds === undefined ? DEFAULT_JOB_SECONDS : job.timeoutSeconds;
    let timedOut = false;
    const timer = typeof seconds === "number" && seconds > 0 ? setTimeout(() => {
      timedOut = true;
      controls.controller.abort(`timed out after ${seconds} seconds`);
    }, seconds * 1000) : null;
    if (typeof timer === "object" && timer !== null && "unref" in timer) {
      timer.unref();
    }
    let state: AiJobState = AiJobState.Succeeded;
    let output: string | null = null;
    let error: string | null = null;
    try {
      const signal = controls.controller.signal;
      const aborted = new Promise<never>((_resolve, reject) => {
        const stop = (): void => reject(new Error("canceled"));
        if (signal.aborted) {
          stop();
        } else {
          signal.addEventListener("abort", stop, { once: true });
        }
      });
      const running = job.run(signal, { id: stored.id });
      running.catch(() => undefined);
      aborted.catch(() => undefined);
      output = await Promise.race([running, aborted]);
    } catch (thrown) {
      state = AiJobState.Failed;
      error = describe(thrown);
    } finally {
      if (timer !== null) clearTimeout(timer);
      RUNNING.delete(stored.id);
    }
    if (controls.controller.signal.aborted) {
      state = AiJobState.Canceled;
      output = null;
      error = timedOut ? `timed out after ${seconds} seconds` : (controls.reason ?? "canceled");
    }
    // Once job.run settles, the originating turn may be working or closed.
    // Give each background transaction its own owner even on serialized drivers.
    const background = this.env.openAssignmentUnit
      ? { ...this.env, openUnit: this.env.openAssignmentUnit }
      : this.env;
    const ended = await withUnit(background, async (env) => {
      const won = await env.uow.jobs.finish(stored.id, { state, output, error, at: env.clock.now() });
      await env.uow.commit();
      return won ? await env.uow.jobs.get(stored.id) : null;
    });
    if (ended === null) {
      return;
    }
    await withUnit(background, async (env) => {
      await deliverJob(env, ended);
    });
    const notes = await withUnit(background, async (env) => {
      const lifecycle = assignmentLifecycleOf(env);
      const found = lifecycle ? await lifecycle.resultNotes(env.uow, ended) : NO_ASSIGNMENT_NOTES;
      await env.uow.commit();
      return found;
    });
    const settled: AiJobRecord = { ...jobRecordOf(ended, this.callers.get(stored.id) ?? null), ...notes };
    for (const listener of [...this.listeners]) {
      try {
        await listener(settled);
      } catch (thrown) {
        console.warn(`a job listener failed: ${describe(thrown)}`);
      }
    }
  }
}

export type RecoverLostJobsInput = {
  readonly workerGone: (workerId: string) => boolean | Promise<boolean>;
  readonly limit?: number;
};

export type RecoverLostJobsOutput = {
  readonly lost: readonly string[];
  readonly delivered: readonly string[];
};

export async function recoverLostJobs(env: SessionEnv, input: RecoverLostJobsInput): Promise<RecoverLostJobsOutput> {
  const lost: string[] = [];
  const delivered: string[] = [];
  const gone = new Map<string, boolean>();
  for (const job of await env.uow.jobs.running({ limit: input.limit ?? 1000 })) {
    if (job.workerId === null) {
      continue;
    }
    if (!gone.has(job.workerId)) {
      gone.set(job.workerId, await input.workerGone(job.workerId));
    }
    if (gone.get(job.workerId) === true && (await env.uow.jobs.markLost(job.id, env.clock.now()))) {
      await env.uow.commit();
      lost.push(job.id);
      console.warn(`job ${job.id} (${job.tool}) was lost: its worker ${job.workerId} is gone`);
    }
  }
  await env.uow.commit();
  for (const job of await env.uow.jobs.undelivered({ limit: input.limit ?? 1000 })) {
    if (await deliverJob(env, job)) {
      delivered.push(job.id);
    }
  }
  await env.uow.commit();
  return { lost, delivered };
}

async function jobOf(env: SessionEnv, caller: AiCaller, jobId: string, action: SessionAction): Promise<SessionJob> {
  const job = await env.uow.jobs.get(jobId);
  if (job === null) {
    throw new SessionNotFound("job_not_found", `no job ${jobId}`);
  }
  try {
    await loadSession(env, job.sessionId, caller, { action });
  } catch (error) {
    if (error instanceof SessionNotFound) {
      throw new SessionNotFound("job_not_found", `no job ${jobId}`);
    }
    throw error;
  }
  return job;
}

export type GetJobInput = { readonly caller: AiCaller; readonly jobId: string };

export async function getJob(env: SessionEnv, input: GetJobInput): Promise<SessionJob> {
  return await jobOf(env, input.caller, input.jobId, SessionAction.View);
}

export type ListJobsInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly states?: readonly AiJobState[];
  readonly limit?: number;
};

export async function listJobs(env: SessionEnv, input: ListJobsInput): Promise<readonly SessionJob[]> {
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  return await env.uow.jobs.listBySession(session.id, { states: input.states, limit: input.limit });
}

export type CancelJobInput = {
  readonly caller: AiCaller;
  readonly jobId: string;
  /** Why it was canceled: the text the lead reads as the stopped result. Unset: `canceled by <caller>`, the wording of a stop a person made. */
  readonly reason?: string;
};

export type CancelJobOutput = {
  readonly job: SessionJob;
  readonly canceled: boolean;
};

export async function cancelJob(env: SessionEnv, input: CancelJobInput): Promise<CancelJobOutput> {
  const job = await jobOf(env, input.caller, input.jobId, SessionAction.Run);
  if (aiJobStateTerminal(job.state)) {
    return { job, canceled: false };
  }
  const reason = input.reason ?? `canceled by ${input.caller.id}`;
  const controls = RUNNING.get(job.id);
  if (controls !== undefined) {
    controls.reason = reason;
    controls.controller.abort(controls.reason);
    return { job, canceled: true };
  }
  const closed = await env.uow.jobs.finish(job.id, {
    state: AiJobState.Canceled,
    error: reason,
    at: env.clock.now(),
  });
  const fresh = (await env.uow.jobs.get(job.id)) ?? job;
  return { job: fresh, canceled: closed };
}
