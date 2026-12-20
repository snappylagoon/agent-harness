/**
 * Stored background jobs and their delivery (docs/JOBS_AND_SUBAGENT_SESSIONS.md, sections 1 and 3).
 *
 * `SessionJobHost` is the job host of one running turn (`IAiJobHost`): `start` writes a `running` job and commits it before it
 * returns, so another process sees it; the work runs in this process, and when it ends the terminal state is written and
 * `deliverJob` hands the result to the conversation. Jobs are **not** cancelled when their turn ends or is cancelled: that is
 * the point of a background job.
 *
 * `deliverJob` happens exactly once per job. The claim (`deliveredAt`) is one conditional update in the same transaction as
 * the delivery, so two deliverers that race get one `true` between them:
 *
 * - a turn of the session is running (whichever turn started the job): the result is **steered into it** (`inject`, applied
 *   before its next model call);
 * - results that finish together while the session is idle make **one turn** (`joinPendingTurn`, `JOB_BATCH_WINDOW_SECONDS`);
 * - the origin turn ended and is the last on its timeline: a **continuation**, a message that starts a new turn whose
 *   `continuesTurnId` is the origin;
 * - later turns exist: a **new turn** the same way, with no link.
 *
 * A session that is gone or refuses delivery records `none`. An unexpected
 * delivery failure leaves the claim recoverable after its lease expires.
 *
 * `recoverLostJobs` marks the running jobs of a worker that is gone `lost` and delivers them, and delivers any closed job whose
 * delivery was interrupted. Cancelling a job from another process than the one running it closes it `canceled` in the store
 * (the work in the other process is not signalled: a job end is final once written, and its own end write finds it closed).
 */

import { AiAgentConfigSchema, HookEvent } from "@agent-harness/agent";
import type { AiCaller } from "@agent-harness/core/Caller";
import { AiCallerSchema } from "@agent-harness/core/Caller";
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
import { emitDelegateDelivery } from "../Hooks";
import { reasoningOf } from "../Separators";
import {
  JOB_BATCH_WINDOW_SECONDS,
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
import { NO_DELEGATE_NOTES } from "./DelegateLifecycle";
import { sendMessage, steerMessage } from "./SessionQueue";
import { type SessionEnv, loadSession } from "./Support";

/** A running job's controls, for the jobs of this process: what `cancel` reaches. */
type Running = { readonly controller: AbortController; reason: string | null };

const RUNNING = new Map<string, Running>();

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** `work` with a unit of work of its own when the environment can open one (a job beside a running turn), else the env's. */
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

/** The job as the port knows it. */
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

/** The trigger fields of the turn a job delivery starts (`TurnRequest.metadata`). */
export function jobTriggerMetadata(job: SessionJob, continuesTurnId: string | null): Record<string, string> {
  const metadata: Record<string, string> = {
    trigger: TurnTrigger.JobResult,
    job_id: job.id,
    origin_turn_id: job.turnId,
    origin_call_id: job.callId,
  };
  if (continuesTurnId !== null) {
    metadata["continues_turn_id"] = continuesTurnId;
  }
  return metadata;
}

/** Who a delivery speaks as: the origin turn's caller, whole, else one rebuilt from the job's `callerId`. */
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
  /** The result was appended to a turn that is already pending: the delivery that made that turn started it. */
  readonly joined?: boolean;
};

const NOT_DELIVERED: Delivered = { delivery: SessionJobDelivery.None, turnId: null };

/**
 * The batch: a result that reaches an idle session while a turn made by another job result is still pending, and was queued no
 * longer than `JOB_BATCH_WINDOW_SECONDS` ago, is appended to that turn's message (a block after the others), so results that
 * finish together are read in one turn. Built here, in the delivery, because a request with an `externalRef` is never coalesced
 * by the queue. A result already in the message (a retried delivery) is not appended twice. `false`: not joinable.
 */
async function joinPendingTurn(env: SessionEnv, turn: SessionTurn, text: string): Promise<boolean> {
  const metadata = turn.request["metadata"] as Record<string, string> | undefined;
  if (metadata === undefined || metadata["trigger"] !== TurnTrigger.JobResult || turn.lastEventAt === null) {
    return false;
  }
  if (env.clock.now().getTime() - turn.lastEventAt.getTime() > JOB_BATCH_WINDOW_SECONDS * 1000) {
    return false;
  }
  const stored = turn.request["message"];
  const message = typeof stored === "string" ? null : AiMessageSchema.parse(stored);
  const said = message === null ? String(stored) : aiMessageText(message);
  if (!said.includes(text)) {
    const joined = `${said}\n\n${text}`;
    turn.request = {
      ...turn.request,
      message: message === null ? joined : aiMessageFromText(AiRole.USER, joined, { id: message.id, caller: message.caller }),
    };
    await env.uow.turns.save(turn);
  }
  return true;
}

/** What the delivery does, once claimed: it throws what cannot be done, and the caller turns that into `none`. */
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
  const notes = env.delegateLifecycle ? await env.delegateLifecycle.resultNotes(uow, job) : NO_DELEGATE_NOTES;
  const text = jobResultText({ ...jobRecordOf(job), ...notes });
  const key = `job:${job.id}`;
  const current = await uow.turns.current(session.id);
  if (current !== null && current.state === SessionTurnState.Pending && (await joinPendingTurn(env, current, text))) {
    return {
      delivery: current.continuesTurnId !== null ? SessionJobDelivery.Continuation : SessionJobDelivery.NewTurn,
      turnId: current.id,
      joined: true,
    };
  }
  if (current !== null && current.state !== SessionTurnState.Pending && !sessionTurnStateTerminal(current.state)) {
    // whatever turn started the job, the result goes into the turn that is running now
    const steered = await steerMessage(env, {
      caller,
      sessionId: job.sessionId,
      message: text,
      mode: SessionRequestDisposition.Inject,
      idempotencyKey: key,
      externalRef: key,
      metadata: jobTriggerMetadata(job, null),
    });
    if (steered.request.kind === SessionRequestKind.Steer) {
      return { delivery: SessionJobDelivery.Steered, turnId: current.id };
    }
    // the turn ended first (or takes no steers): it became a message, and a turn of its own
    return { delivery: SessionJobDelivery.NewTurn, turnId: steered.turn !== null ? steered.turn.id : null };
  }
  const onTimeline = origin !== null ? await uow.turns.onTimeline(origin.originTimelineId) : [];
  const last = onTimeline[onTimeline.length - 1];
  const continues = origin !== null && last !== undefined && last.id === origin.id ? origin.id : null;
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
  const sent = await sendMessage(env, {
    caller,
    sessionId: job.sessionId,
    message: text,
    idempotencyKey: key,
    externalRef: key,
    metadata: jobTriggerMetadata(job, continues),
    timelineId: origin !== null ? origin.originTimelineId : null,
    // When the session carries model/reasoning labels, `turnSettings` resolves them directly; otherwise inherit the origin turn's model and reasoning.
    ...(fallbackSettings === undefined ? {} : { settings: fallbackSettings }),
  });
  if (sent.turn === null) {
    // queued behind something: it is a turn when the queue drains, with no link written here
    return { delivery: SessionJobDelivery.NewTurn, turnId: null };
  }
  if (continues !== null) {
    sent.turn.continuesTurnId = continues;
    await uow.turns.save(sent.turn);
    return { delivery: SessionJobDelivery.Continuation, turnId: sent.turn.id };
  }
  return { delivery: SessionJobDelivery.NewTurn, turnId: sent.turn.id };
}

/** Tell the host a delivery made a pending turn, so it runs at once (after the commit: the turn is visible). A queued or steered delivery has none. */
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

/**
 * Deliver a closed job to its conversation, once, and commit. `false` when another deliverer claimed it, or it is still
 * running, or when an unexpected failure leaves delivery for recovery.
 */
export async function deliverJob(env: SessionEnv, given: SessionJob): Promise<boolean> {
  const uow = env.uow;
  try {
    if (!(await uow.jobs.claimDelivery(given.id, env.clock.now()))) {
      // another deliverer has it: nothing was written, and the empty transaction ends (it holds no lock past here)
      await uow.commit();
      return false;
    }
    // the claim is kept whatever the delivery does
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
      emitDelegateDelivery(env, parent, HookEvent.SubagentEnd, {
        agent_name: job.tool,
        child_session_id: job.childSessionId,
        job_id: job.id,
        status: job.state,
      });
    }
    runPendingTurn(env, done);
    return true;
  } catch (error) {
    // another deliverer holds the database, or it is gone: whoever claimed it records it
    console.warn(`job ${given.id}: delivery was not made here: ${describe(error)}`);
    try {
      await uow.rollback();
    } catch {
      // nothing more to do
    }
    return false;
  }
}

type Settled = (job: AiJobRecord) => void | Promise<void>;

/**
 * The job host of one running turn. Construct it with the turn's env and ids, and hand it to the agent
 * (`AiRequestOptions.jobs`): a `background` tool starts its work through it.
 */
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
    // committed before it returns: another process sees it running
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

  /** Resolves when every job this host started has ended and been delivered: for a test, or a host shutting down. */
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
    const rows = await withUnit(this.env, async (env) => {
      const found = await env.uow.jobs.listBySession(this.sessionId, { states: [AiJobState.Running] });
      await env.uow.commit();
      return found;
    });
    return options?.subAgents === true ? rows.filter((row) => row.childSessionId !== null).length : rows.length;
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
    const seconds = job.timeoutSeconds ?? DEFAULT_JOB_SECONDS;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controls.controller.abort(`timed out after ${seconds} seconds`);
    }, seconds * 1000);
    if (typeof timer === "object" && "unref" in timer) {
      timer.unref();
    }
    let state: AiJobState = AiJobState.Succeeded;
    let output: string | null = null;
    let error: string | null = null;
    try {
      // work that ignores its signal must not hold the job open: an abort (cancel or the time limit) ends the job even then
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
      // the work may still fail after the job ended: that is no one's to hear
      running.catch(() => undefined);
      aborted.catch(() => undefined);
      output = await Promise.race([running, aborted]);
    } catch (thrown) {
      state = AiJobState.Failed;
      error = describe(thrown);
    } finally {
      clearTimeout(timer);
      RUNNING.delete(stored.id);
    }
    if (controls.controller.signal.aborted) {
      state = AiJobState.Canceled;
      output = null;
      error = timedOut ? `timed out after ${seconds} seconds` : (controls.reason ?? "canceled");
    }
    const ended = await withUnit(this.env, async (env) => {
      const won = await env.uow.jobs.finish(stored.id, { state, output, error, at: env.clock.now() });
      await env.uow.commit();
      return won ? await env.uow.jobs.get(stored.id) : null;
    });
    if (ended === null) {
      // closed first (cancelled from another process, or swept): whoever closed it delivers it
      return;
    }
    await withUnit(this.env, async (env) => {
      await deliverJob(env, ended);
    });
    const notes = await withUnit(this.env, async (env) => {
      const found = env.delegateLifecycle ? await env.delegateLifecycle.resultNotes(env.uow, ended) : NO_DELEGATE_NOTES;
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
  /** Whether a worker is no longer alive: its running jobs are then `lost`. */
  readonly workerGone: (workerId: string) => boolean | Promise<boolean>;
  /** Jobs looked at by one sweep (1000 when left out). */
  readonly limit?: number;
};

export type RecoverLostJobsOutput = {
  /** The running jobs marked `lost`. */
  readonly lost: readonly string[];
  /** The jobs delivered by this sweep: the lost ones, and closed jobs whose delivery was interrupted. */
  readonly delivered: readonly string[];
};

/**
 * Mark the running jobs of a worker that is gone `lost`, and deliver them as any end is delivered; also deliver closed jobs
 * nobody delivered (a delivery that was interrupted, a job cancelled from another process). Commits after each job.
 */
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
      // a job of a session the caller cannot see is not found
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
  /** 200 when left out. */
  readonly limit?: number;
};

/** A session's jobs, newest first. */
export async function listJobs(env: SessionEnv, input: ListJobsInput): Promise<readonly SessionJob[]> {
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  return await env.uow.jobs.listBySession(session.id, { states: input.states, limit: input.limit });
}

export type CancelJobInput = { readonly caller: AiCaller; readonly jobId: string };

export type CancelJobOutput = {
  readonly job: SessionJob;
  /** False: it was not running (it ended already). */
  readonly canceled: boolean;
};

/**
 * Cancel a job. One that runs in this process is aborted, and its host writes the end and delivers it; one that runs in
 * another is closed `canceled` here, and delivered by the next `recoverLostJobs` sweep. Does not commit.
 */
export async function cancelJob(env: SessionEnv, input: CancelJobInput): Promise<CancelJobOutput> {
  const job = await jobOf(env, input.caller, input.jobId, SessionAction.Run);
  if (aiJobStateTerminal(job.state)) {
    return { job, canceled: false };
  }
  const controls = RUNNING.get(job.id);
  if (controls !== undefined) {
    controls.reason = `canceled by ${input.caller.id}`;
    controls.controller.abort(controls.reason);
    return { job, canceled: true };
  }
  const closed = await env.uow.jobs.finish(job.id, {
    state: AiJobState.Canceled,
    error: `canceled by ${input.caller.id}`,
    at: env.clock.now(),
  });
  const fresh = (await env.uow.jobs.get(job.id)) ?? job;
  return { job: fresh, canceled: closed };
}
