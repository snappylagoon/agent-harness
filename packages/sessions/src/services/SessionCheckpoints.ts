import { OPERATIONS, isAiCallError, roughTokenCounter } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { operationSettings } from "@agent-harness/agent";
import { hydrate } from "../Hydrate";
import { SessionState, SummaryTrigger, newSessionSummary, sessionTurnStateTerminal } from "../records";
import type { SessionSummary } from "../records";
import { operationContextFor, runSettingsOf } from "./SessionOperations";
import type { OperationUnit } from "./SessionOperationRuns";
import type { SessionEnv } from "./Support";
import { turnRequestOf } from "./TurnRequest";

/**
 * The checkpoint producer: at the end of a turn it may store one immutable summary of the turns no checkpoint covers yet.
 * It is off unless one of `every_turns`, `every_messages` or `every_tokens` is set on `summaries.session`.
 * It journals no message and makes no operation run. Nothing reads the rows for the model's input yet.
 */

export const CheckpointDecisionKind = { Skip: "skip", Start: "start" } as const;
export type CheckpointDecisionKind = (typeof CheckpointDecisionKind)[keyof typeof CheckpointDecisionKind];

export const CheckpointReason = {
  NoOption: "no_option",
  NothingUncovered: "nothing_uncovered",
  JobRunning: "job_running",
  NotIdle: "not_idle",
  BelowThreshold: "below_threshold",
  EveryTurns: "every_turns",
  EveryMessages: "every_messages",
  EveryTokens: "every_tokens",
} as const;
export type CheckpointReason = (typeof CheckpointReason)[keyof typeof CheckpointReason];

export type CheckpointOptions = {
  readonly every_turns?: number | undefined;
  readonly every_messages?: number | undefined;
  readonly every_tokens?: number | undefined;
};

/** What is not yet covered by the newest checkpoint of a timeline (or by none), and what is running now. */
export type CheckpointState = {
  readonly uncoveredTurns: number;
  readonly uncoveredMessages: number;
  readonly uncoveredTokens: number;
  readonly running: boolean;
  readonly idle: boolean;
};

export type CheckpointDecision = { readonly kind: CheckpointDecisionKind; readonly reason: CheckpointReason };

const skip = (reason: CheckpointReason): CheckpointDecision => ({ kind: CheckpointDecisionKind.Skip, reason });
const start = (reason: CheckpointReason): CheckpointDecision => ({ kind: CheckpointDecisionKind.Start, reason });

export function decideCheckpoint(state: CheckpointState, options: CheckpointOptions): CheckpointDecision {
  const { every_turns: turns, every_messages: messages, every_tokens: tokens } = options;
  if (turns === undefined && messages === undefined && tokens === undefined) {
    return skip(CheckpointReason.NoOption);
  }
  if (state.uncoveredTurns <= 0) {
    return skip(CheckpointReason.NothingUncovered);
  }
  if (state.running) {
    return skip(CheckpointReason.JobRunning);
  }
  if (!state.idle) {
    return skip(CheckpointReason.NotIdle);
  }
  if (turns !== undefined && state.uncoveredTurns >= turns) {
    return start(CheckpointReason.EveryTurns);
  }
  if (messages !== undefined && state.uncoveredMessages >= messages) {
    return start(CheckpointReason.EveryMessages);
  }
  if (tokens !== undefined && state.uncoveredTokens >= tokens) {
    return start(CheckpointReason.EveryTokens);
  }
  return skip(CheckpointReason.BelowThreshold);
}

/* The job of one timeline.
 *
 *   Idle    --Started(head)-->  Running(head)
 *   Running --Stored(head)-->   Idle        Running --Dropped(head)--> Idle
 *   Running --Failed(head)-->   Idle        any     --Cancelled-->     Idle
 *   Cancelled comes from: the session closed or archived, a turn abandoned (failed or canceled), and a new turn started on the timeline (its head moves).
 *   Started while Running, and a result for another head or while Idle, change nothing (duplicate or stale).
 */
export const CheckpointJobKind = { Idle: "idle", Running: "running" } as const;
export type CheckpointJobKind = (typeof CheckpointJobKind)[keyof typeof CheckpointJobKind];

export type CheckpointJobState =
  | { readonly kind: typeof CheckpointJobKind.Idle }
  | { readonly kind: typeof CheckpointJobKind.Running; readonly headId: string };

export const CheckpointEventKind = {
  Started: "started",
  Stored: "stored",
  Dropped: "dropped",
  Failed: "failed",
  Cancelled: "cancelled",
} as const;
export type CheckpointEventKind = (typeof CheckpointEventKind)[keyof typeof CheckpointEventKind];

export type CheckpointEvent =
  | { readonly kind: typeof CheckpointEventKind.Started; readonly headId: string }
  | { readonly kind: typeof CheckpointEventKind.Stored; readonly headId: string }
  | { readonly kind: typeof CheckpointEventKind.Dropped; readonly headId: string }
  | { readonly kind: typeof CheckpointEventKind.Failed; readonly headId: string }
  | { readonly kind: typeof CheckpointEventKind.Cancelled };

export const IDLE_CHECKPOINT_JOB: CheckpointJobState = { kind: CheckpointJobKind.Idle };

export function reduceCheckpointJob(state: CheckpointJobState, event: CheckpointEvent): CheckpointJobState {
  switch (event.kind) {
    case CheckpointEventKind.Started:
      return state.kind === CheckpointJobKind.Idle ? { kind: CheckpointJobKind.Running, headId: event.headId } : state;
    case CheckpointEventKind.Stored:
    case CheckpointEventKind.Dropped:
    case CheckpointEventKind.Failed:
      return state.kind === CheckpointJobKind.Running && state.headId === event.headId ? IDLE_CHECKPOINT_JOB : state;
    case CheckpointEventKind.Cancelled:
      return IDLE_CHECKPOINT_JOB;
    default:
      return assertNeverEvent(event);
  }
}

function assertNeverEvent(event: never): never {
  throw new Error(`unhandled checkpoint event ${JSON.stringify(event)}`);
}

/** The jobs in flight, one per session and timeline. */
export class CheckpointJobs {
  private readonly states = new Map<string, CheckpointJobState>();

  static keyOf(sessionId: string, timelineId: string): string {
    return `${sessionId}:${timelineId}`;
  }

  stateOf(key: string): CheckpointJobState {
    return this.states.get(key) ?? IDLE_CHECKPOINT_JOB;
  }

  dispatch(key: string, event: CheckpointEvent): CheckpointJobState {
    const next = reduceCheckpointJob(this.stateOf(key), event);
    if (next.kind === CheckpointJobKind.Idle) {
      this.states.delete(key);
    } else {
      this.states.set(key, next);
    }
    return next;
  }

  running(key: string): boolean {
    return this.stateOf(key).kind === CheckpointJobKind.Running;
  }
}

export const checkpointJobs = new CheckpointJobs();

export const CheckpointOutcomeKind = {
  Stored: "stored",
  Dropped: "dropped",
  Failed: "failed",
  Nothing: "nothing",
} as const;
export type CheckpointOutcomeKind = (typeof CheckpointOutcomeKind)[keyof typeof CheckpointOutcomeKind];

export type CheckpointOutcome =
  | { readonly kind: typeof CheckpointOutcomeKind.Stored; readonly summary: SessionSummary }
  | { readonly kind: typeof CheckpointOutcomeKind.Dropped }
  | { readonly kind: typeof CheckpointOutcomeKind.Failed; readonly message: string }
  | { readonly kind: typeof CheckpointOutcomeKind.Nothing };

export type CheckpointJobInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly jobs?: CheckpointJobs;
};

/** The checkpoint options of the session, from its resolved settings. */
export function checkpointOptionsOf(settings: Awaited<ReturnType<typeof runSettingsOf>>): CheckpointOptions {
  return operationSettings(settings.config.operations, OPERATIONS["summaries.session"].id).options as CheckpointOptions;
}

async function uncoveredOf(env: SessionEnv, sessionId: string, timelineId: string) {
  const turns = await env.uow.turns.onTimeline(timelineId);
  const latest = await env.uow.summaries.latest(sessionId, timelineId);
  const covered = new Set(latest?.coveredTurnIds ?? []);
  const fresh = turns.filter((turn) => !covered.has(turn.id) && sessionTurnStateTerminal(turn.state));
  const rows = await env.uow.messages.ofTurns(fresh.map((turn) => turn.id));
  const messages = rows.map((row) => row.message);
  return { turns, latest, fresh, rows, messages, tokens: roughTokenCounter(messages) };
}

/** Counts what no checkpoint covers yet and decides. Reads only: call it after the turn has been committed. */
export async function checkpointDecisionFor(env: SessionEnv, sessionId: string, jobs: CheckpointJobs = checkpointJobs) {
  const session = await env.uow.sessions.get(sessionId);
  if (session === null || session.state !== SessionState.Active || session.activeTimelineId === null || env.agents === null) {
    return null;
  }
  const options = checkpointOptionsOf(await runSettingsOf(env, session));
  const timelineId = session.activeTimelineId;
  const key = CheckpointJobs.keyOf(session.id, timelineId);
  const seen = await uncoveredOf(env, session.id, timelineId);
  const decision = decideCheckpoint(
    {
      uncoveredTurns: seen.fresh.length,
      uncoveredMessages: seen.messages.length,
      uncoveredTokens: seen.tokens,
      running: jobs.running(key),
      idle: !(await env.uow.turns.inFlight(session.id)),
    },
    options,
  );
  return { decision, timelineId };
}

/**
 * Called when a turn has closed. It only reads, never throws, and never waits for the job: a due checkpoint is launched through `env.startCheckpoint`
 * (set by the host, which owns the unit); where none is set, nothing starts.
 */
export async function afterTurnClosedCheckpoint(env: SessionEnv, sessionId: string, request: Readonly<Record<string, unknown>>): Promise<void> {
  try {
    if (env.startCheckpoint === undefined) {
      return;
    }
    const due = await checkpointDecisionFor(env, sessionId);
    if (due !== null && due.decision.kind === CheckpointDecisionKind.Start) {
      env.startCheckpoint({ caller: turnRequestOf(request).caller, sessionId });
    }
  } catch (error) {
    console.warn(`session ${sessionId}: the checkpoint check failed`, error);
  }
}

/**
 * Makes one checkpoint: gather in a unit, make the summary with no unit held, then store it in a unit if the head did not move.
 * It never throws: a failure is logged and returned.
 */
export async function runCheckpointJob(inUnit: OperationUnit, input: CheckpointJobInput): Promise<CheckpointOutcome> {
  const jobs = input.jobs ?? checkpointJobs;
  let key: string | null = null;
  let headId = "";
  try {
    const gathered = await inUnit(async (env) => {
      const session = await env.uow.sessions.get(input.sessionId);
      if (session === null || session.state !== SessionState.Active || session.activeTimelineId === null) {
        return null;
      }
      const seen = await uncoveredOf(env, session.id, session.activeTimelineId);
      const head = seen.turns[seen.turns.length - 1];
      const through = seen.fresh[seen.fresh.length - 1];
      if (head === undefined || through === undefined) {
        return null;
      }
      return {
        agents: env.agents,
        session,
        timelineId: session.activeTimelineId,
        settings: await runSettingsOf(env, session),
        history: hydrate(seen.fresh, seen.rows),
        previous: seen.latest,
        headId: head.id,
        fresh: seen.fresh,
      };
    });
    if (gathered === null) {
      return { kind: CheckpointOutcomeKind.Nothing };
    }
    key = CheckpointJobs.keyOf(gathered.session.id, gathered.timelineId);
    headId = gathered.headId;
    if (jobs.running(key)) {
      return { kind: CheckpointOutcomeKind.Nothing };
    }
    jobs.dispatch(key, { kind: CheckpointEventKind.Started, headId });
    const { agent, context } = await operationContextFor(
      { agents: gathered.agents },
      gathered.session,
      gathered.settings,
      gathered.history,
      input.caller,
      async (read) => await inUnit(async (env) => await read(env.uow)),
    );
    const made = await agent.summarize(context, { keepRecent: 0, previousSummary: gathered.previous?.content ?? null, carried: [] });
    if (isAiCallError(made)) {
      jobs.dispatch(key, { kind: CheckpointEventKind.Failed, headId });
      console.warn(`session ${input.sessionId}: the checkpoint could not be made: ${made.message}`);
      return { kind: CheckpointOutcomeKind.Failed, message: made.message };
    }
    const stored = await inUnit(async (env) => {
      const turns = await env.uow.turns.onTimeline(gathered.timelineId);
      const state = jobs.stateOf(key as string);
      const cancelled = state.kind !== CheckpointJobKind.Running || state.headId !== gathered.headId;
      if (cancelled || turns[turns.length - 1]?.id !== gathered.headId) {
        return null;
      }
      const latest = await env.uow.summaries.latest(gathered.session.id, gathered.timelineId);
      const covered = [...(gathered.previous?.coveredTurnIds ?? []), ...gathered.fresh.map((turn) => turn.id)];
      const added = newSessionSummary({
        sessionId: gathered.session.id,
        timelineId: gathered.timelineId,
        throughTurnId: gathered.fresh[gathered.fresh.length - 1]!.id,
        revision: (latest?.revision ?? 0) + 1,
        trigger: SummaryTrigger.Cadence,
        content: made.text,
        producedBy: made.address,
        tokenCount: made.usage.outputTokens,
        replacedTokenCount: made.usage.inputTokens,
        turnsCovered: covered.length,
        coveredTurnIds: covered,
      });
      await env.uow.summaries.add(added);
      await env.uow.commit();
      return added;
    });
    if (stored === null) {
      jobs.dispatch(key, { kind: CheckpointEventKind.Dropped, headId });
      return { kind: CheckpointOutcomeKind.Dropped };
    }
    jobs.dispatch(key, { kind: CheckpointEventKind.Stored, headId });
    return { kind: CheckpointOutcomeKind.Stored, summary: stored };
  } catch (error) {
    if (key !== null) {
      jobs.dispatch(key, { kind: CheckpointEventKind.Failed, headId });
    }
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`session ${input.sessionId}: the checkpoint failed: ${message}`);
    return { kind: CheckpointOutcomeKind.Failed, message };
  }
}

/** Cancels the job on the active timeline of a session that was closed. In memory only. */
export function cancelSessionCheckpoint(session: { readonly id: string; readonly activeTimelineId: string | null }, jobs: CheckpointJobs = checkpointJobs): void {
  if (session.activeTimelineId !== null) {
    cancelCheckpoint(session.id, session.activeTimelineId, jobs);
  }
}

/** Stops waiting for the job of a session that was closed or abandoned: a result that arrives later is stale and is dropped. */
export function cancelCheckpoint(sessionId: string, timelineId: string, jobs: CheckpointJobs = checkpointJobs): void {
  jobs.dispatch(CheckpointJobs.keyOf(sessionId, timelineId), { kind: CheckpointEventKind.Cancelled });
}
