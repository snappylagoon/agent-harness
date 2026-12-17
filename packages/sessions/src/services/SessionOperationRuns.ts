/**
 * The operations of a session, as a person sees and starts them: `listOperationRuns`, `getOperationRun`, `runSessionOperation`.
 *
 * The run record (`OperationRuns.ts`) is the one history of every operation, whoever made what it holds: the graph's nodes, the
 * afterwards path, a person's rename. `listOperationRuns` and `getOperationRun` read it (view access, like the transcript);
 * `runSessionOperation` starts one by hand (trigger `manual`) and answers the run it kept.
 *
 *     runSessionOperation
 *       title.generate    + input.title   a person's rename: a run decided by the person, no attempt, no model (`updateSession`)
 *       title.generate                    the automatic title now, over a person's: `runOperation` with trigger `manual`; admin access
 *       summaries.session                 summarise the history now (`/compact`): the node's cut and operation, stored as a `manual`
 *                                         summary revision and a person's run that supersedes the last summary's; run access
 *       any other                         refused `operation_not_runnable`: it runs inside a turn
 *
 *     title.generate: checking --no turn on the timeline--> refused nothing_to_run
 *                     running --no executor decided--> refused operation_failed (the run is kept, the old title stays)
 *                     storing --the screen failed on it--> refused operation_failed
 *     summaries.session: checking --busy--> refused session_busy; --no turn, or only a summary--> refused nothing_to_run
 *                     summarising --model failed--> refused operation_failed (nothing changed)
 *                     storing --> done
 */

import { CompactionKind, runOperation } from "@agent-harness/agent";
import type { TitleInput } from "@agent-harness/agent/operations/Chat";
import { AiSummarizedExtension } from "@agent-harness/agent/records/Messages";
import {
  SessionActionErrorCode,
  aiMessageModelText,
  aiMessageText,
  assertNever,
  type AiCaller,
  aiMessageExtensions,
  OPERATIONS,
  isOperationId,
  type OperationId,
} from "@agent-harness/core";
import { OPERATION_RUN_STATUSES, OperationTrigger } from "@agent-harness/core/operations/Run";
import type { OperationRunStatus, OperationUsage } from "@agent-harness/core/operations/Run";
import type { AiTitle } from "@agent-harness/core/operations/Results";
import { SessionAction } from "../Access";
import { SessionConflict, SessionNotFound, SessionRefused } from "../Errors";
import { hydrate } from "../Hydrate";
import { newJournalPolicy } from "../JournalPolicy";
import { latestRunOf, newPersonRun } from "../OperationRuns";
import { SessionState, SummaryTrigger } from "../records";
import type { SessionOperationAttempt, SessionOperationRun } from "../records";
import { SessionJournal } from "../SessionJournal";
import { operationContext } from "./SessionOperations";
import { emitThrough, sideCallContext } from "./SessionSideCalls";
import { updateSession } from "./Sessions";
import { loadSession, requireInput, requireState, timelineOf } from "./Support";
import type { SessionEnv } from "./Support";

/** How many of the first turns the automatic title is made from. */
export const TITLE_TURNS = 2;

/** What one attempt used and cost, as the wire counts it. */
export type OperationUsageView = {
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly totalTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly reasoningTokens: number;
};

export type OperationAttemptView = Omit<SessionOperationAttempt, "usage"> & {
  readonly usage: OperationUsageView;
  /** A decimal string; null while the model is unpriced. */
  readonly costUsd: string | null;
};

/** A run as it is shown: the record without its tenant, its attempts, and what they add up to. */
export type OperationRunView = Omit<SessionOperationRun, "tenant"> & {
  readonly attemptCount: number;
  readonly usage: OperationUsageView;
  /** A decimal string; null while any attempt is unpriced. */
  readonly costUsd: string | null;
  readonly attempts: readonly OperationAttemptView[];
};

const money = (amount: number): string => amount.toFixed(8).replace(/0+$/, "").replace(/\.$/, "");

function usageViewOf(usage: OperationUsage): OperationUsageView {
  return {
    promptTokens: usage.prompt_tokens,
    completionTokens: usage.completion_tokens,
    totalTokens: usage.total_tokens,
    cacheReadTokens: usage.prompt_tokens_details?.cached_tokens ?? 0,
    cacheWriteTokens: usage.prompt_tokens_details?.cache_write_tokens ?? 0,
    reasoningTokens: usage.completion_tokens_details?.reasoning_tokens ?? 0,
  };
}

/** The run with its attempts: the usage and cost the attempts add up to (cost null while one is unpriced). */
export function operationRunView(run: SessionOperationRun, attempts: readonly SessionOperationAttempt[]): OperationRunView {
  const { tenant: _tenant, ...rest } = run;
  const views = attempts.map((attempt) => ({ ...attempt, usage: usageViewOf(attempt.usage), costUsd: attempt.usage.cost === undefined ? null : money(attempt.usage.cost) }));
  const total = views.reduce<OperationUsageView>(
    (sum, one) => ({
      promptTokens: sum.promptTokens + one.usage.promptTokens,
      completionTokens: sum.completionTokens + one.usage.completionTokens,
      totalTokens: sum.totalTokens + one.usage.totalTokens,
      cacheReadTokens: sum.cacheReadTokens + one.usage.cacheReadTokens,
      cacheWriteTokens: sum.cacheWriteTokens + one.usage.cacheWriteTokens,
      reasoningTokens: sum.reasoningTokens + one.usage.reasoningTokens,
    }),
    { promptTokens: 0, completionTokens: 0, totalTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 },
  );
  const unpriced = attempts.some((attempt) => attempt.usage.cost === undefined);
  const cost = attempts.reduce((sum, attempt) => sum + (attempt.usage.cost ?? 0), 0);
  return { ...rest, attemptCount: attempts.length, usage: total, costUsd: unpriced ? null : money(cost), attempts: views };
}

async function viewOf(env: SessionEnv, run: SessionOperationRun): Promise<OperationRunView> {
  return operationRunView(run, await env.uow.operationRuns.attemptsFor(run.id));
}

export type ListOperationRunsInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly aspect?: string;
  readonly operation?: string;
  readonly status?: OperationRunStatus;
  readonly turnId?: string;
  readonly limit?: number;
  /** The page cursor: only runs that started before this instant. */
  readonly before?: Date;
};

export type ListOperationRunsOutput = {
  /** Newest first. */
  readonly items: readonly OperationRunView[];
  /** Where the next page starts (the start of the last run shown), or null at the end. */
  readonly nextBefore: Date | null;
};

/** The session's runs, newest first, narrowed by aspect, operation, status and turn. Needs view access. */
export async function listOperationRuns(env: SessionEnv, input: ListOperationRunsInput): Promise<ListOperationRunsOutput> {
  const session = await loadSession(env, input.sessionId, input.caller);
  const limit = input.limit ?? 50;
  requireInput(input.operation === undefined || isOperationId(input.operation), `unknown operation ${input.operation ?? ""}`);
  requireInput(input.status === undefined || OPERATION_RUN_STATUSES.includes(input.status), `unknown status ${input.status ?? ""}`);
  const rows = await env.uow.operationRuns.list({
    sessionId: session.id,
    ...(input.aspect === undefined ? {} : { aspect: input.aspect }),
    ...(input.operation === undefined ? {} : { operation: input.operation as OperationId }),
    ...(input.status === undefined ? {} : { status: input.status }),
    ...(input.turnId === undefined ? {} : { turnId: input.turnId }),
    ...(input.before === undefined ? {} : { before: input.before }),
    limit: limit + 1,
  });
  const page = rows.slice(0, limit);
  const items = await Promise.all(page.map((run) => viewOf(env, run)));
  return { items, nextBefore: rows.length > limit ? (page[page.length - 1]?.startedAt ?? null) : null };
}

export type GetOperationRunInput = { readonly caller: AiCaller; readonly sessionId: string; readonly runId: string };

/** One run of the session with its attempts, in the order the executor chain tried them. */
export async function getOperationRun(env: SessionEnv, input: GetOperationRunInput): Promise<OperationRunView> {
  const session = await loadSession(env, input.sessionId, input.caller);
  const run = await env.uow.operationRuns.get(input.runId);
  if (run === null || run.sessionId !== session.id) {
    throw new SessionNotFound("operation_run_not_found", `no operation run ${input.runId} in this session`);
  }
  return await viewOf(env, run);
}

export type RunSessionOperationInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  /** An operation id of the table. */
  readonly operation: string;
  /** The branch; the session's active one when left out. */
  readonly timelineId?: string | null;
  readonly input?: {
    /** A person's own title: recorded as a run decided by the person, no model is called. */
    readonly title?: string;
    /** What the operation should keep or focus on. */
    readonly guidance?: string;
  };
};

export type RunSessionOperationOutput = {
  readonly run: OperationRunView;
  /** The typed result of the operation, as the run records it. */
  readonly result: unknown;
};

type Manual = (env: SessionEnv, input: RunSessionOperationInput) => Promise<SessionOperationRun>;

const nothingToRun = (why: string): SessionRefused => new SessionRefused(SessionActionErrorCode.NothingToRun, why);

/** The operations a person starts by hand: the others run inside a turn. */
const MANUAL: Partial<Record<OperationId, Manual>> = {
  [OPERATIONS["title.generate"].id]: titleNow,
  [OPERATIONS["summaries.session"].id]: summaryNow,
};

export async function runSessionOperation(env: SessionEnv, input: RunSessionOperationInput): Promise<RunSessionOperationOutput> {
  if (!isOperationId(input.operation)) {
    throw new SessionRefused(SessionActionErrorCode.UnknownOperation, `${input.operation} is not an operation: see operations.catalogue`);
  }
  const start = MANUAL[input.operation];
  if (start === undefined) {
    throw new SessionRefused(SessionActionErrorCode.OperationNotRunnable, `${input.operation} runs inside a turn: it cannot be started by hand`);
  }
  const run = await start(env, input);
  return { run: await viewOf(env, run), result: run.result };
}

/** The run `id` names, which the unit of work has just stored. */
async function storedRun(env: SessionEnv, id: string | null): Promise<SessionOperationRun> {
  const run = id === null ? null : await env.uow.operationRuns.get(id);
  if (run === null) {
    throw new SessionRefused(SessionActionErrorCode.OperationFailed, "the run was not kept");
  }
  return run;
}

async function titleNow(env: SessionEnv, input: RunSessionOperationInput): Promise<SessionOperationRun> {
  const own = input.input?.title?.trim();
  if (own !== undefined && own !== "") {
    // a person's rename is a run of its own (`updateSession` records it and sets the session's `title_run_id`)
    const { session } = await updateSession(env, { caller: input.caller, sessionId: input.sessionId, title: own });
    return await storedRun(env, session.titleRunId);
  }
  const session = await loadSession(env, input.sessionId, input.caller, { lock: true, action: SessionAction.Admin });
  requireState(session, [SessionState.Active], "run an operation");
  const timeline = await timelineOf(env, session, input.timelineId);
  const first = (await env.uow.turns.onTimeline(timeline.id)).slice(0, TITLE_TURNS);
  const stored = [...(await env.uow.messages.ofTurns(first.map((turn) => turn.id)))];
  const depth = new Map(first.map((turn) => [turn.id, turn.depth]));
  stored.sort((a, b) => (depth.get(a.turnId) ?? 0) - (depth.get(b.turnId) ?? 0) || a.sequence - b.sequence);
  const said = stored.map((row) => row.message).filter((message) => message.role.sent && aiMessageModelText(message).trim() !== "");
  const head = first[first.length - 1];
  if (said.length === 0 || head === undefined) {
    throw nothingToRun("this session has no turn yet: there is nothing to title it from");
  }
  const { agent, context, titleGuidance, operations, main } = await operationContext(env, session, said, input.caller);
  const guidance = [titleGuidance, input.input?.guidance].map((text) => text?.trim() ?? "").filter((text) => text !== "").join(" ");
  const about = guidance === "" ? "" : `Where the conversation takes place: ${guidance}`;
  // asked for by a person: it runs whatever the aspect's own switch says
  const asked = { ...operations, title: { ...operations?.title, enabled: true } };
  const journal = new SessionJournal(env.uow, session, head, newJournalPolicy({ timelineId: timeline.id, title: true }), { screen: env.screen });
  const supersedes = session.titleRunId;
  const outcome = await runOperation<TitleInput, AiTitle>(
    { id: OPERATIONS["title.generate"].id },
    { messages: said, about },
    sideCallContext(env, {
      session,
      timelineId: timeline.id,
      turnId: null,
      trigger: OperationTrigger.Manual,
      node: OPERATIONS["title.generate"].id,
      operations: asked,
      main,
      caller: context.turn.caller,
      client: agent.generator,
      emit: emitThrough(env, journal, (run) => ({ ...run, supersedesRunId: supersedes })),
    }),
  );
  if (outcome.value === undefined) {
    throw new SessionRefused(SessionActionErrorCode.OperationFailed, `the title could not be made: ${outcome.error?.message ?? "no executor answered"}`);
  }
  // a title is stored text: the host's screen, when it has one, redacts it; one that threw leaves the session as it was
  const kept = await env.uow.sessions.get(session.id);
  if (kept === null || kept.titleRunId !== outcome.run.id || kept.title === null) {
    throw new SessionRefused(SessionActionErrorCode.OperationFailed, "the title could not be kept: the host's screen failed on it");
  }
  return await storedRun(env, outcome.run.id);
}

async function summaryNow(env: SessionEnv, input: RunSessionOperationInput): Promise<SessionOperationRun> {
  const session = await loadSession(env, input.sessionId, input.caller, { lock: true, action: SessionAction.Run });
  requireState(session, [SessionState.Active], "run an operation");
  if (await env.uow.turns.inFlight(session.id)) {
    throw new SessionConflict(SessionActionErrorCode.Busy, "a turn of this session is running or waiting: run the operation when it has ended");
  }
  const timeline = await timelineOf(env, session, input.timelineId);
  const turns = await env.uow.turns.onTimeline(timeline.id);
  const nothing = (): SessionRefused => nothingToRun("there is nothing to summarise yet: the model is shown no earlier turns, or only a summary");
  if (turns.length === 0) {
    throw nothing();
  }
  const history = hydrate(turns, await env.uow.messages.ofTurns(turns.map((turn) => turn.id)));
  const { agent, context } = await operationContext(env, session, history, input.caller);
  const outcome = await agent.compact(context, { instructions: input.input?.guidance ?? null });
  switch (outcome.kind) {
    case CompactionKind.NothingToCompact:
      throw nothing();
    case CompactionKind.Failed:
      throw new SessionRefused(SessionActionErrorCode.OperationFailed, `the summary could not be made: ${outcome.error.message}`);
    case CompactionKind.Compacted: {
      // storing: on the timeline's last turn, whose messages the next turn's history carries
      const head = turns[turns.length - 1]!;
      const journal = new SessionJournal(env.uow, session, head, newJournalPolicy({ timelineId: timeline.id, summary: true }), { screen: env.screen, summaryTrigger: SummaryTrigger.Manual });
      const at = env.clock.now();
      for (const message of outcome.messages) {
        await journal.record(message);
      }
      // what the person's command made, as a run: the journal projects it into the revision
      const record = aiMessageExtensions(outcome.messages[1], AiSummarizedExtension)[0];
      const prior = await latestRunOf(env.uow, session.id, OPERATIONS["summaries.session"].id, (run) => run.timelineId === timeline.id);
      const run = newPersonRun({
        tenant: session.tenant,
        sessionId: session.id,
        timelineId: timeline.id,
        operation: OPERATIONS["summaries.session"].id,
        trigger: OperationTrigger.Manual,
        result: {
          text: aiMessageText(outcome.messages[0]),
          covers: record?.covers ?? [],
          address: outcome.address,
          usage: outcome.usage,
          tokensBefore: outcome.estimatedTokensBefore,
          tokensAfter: outcome.estimatedTokensAfter,
          replacedMessages: outcome.covers,
        },
        refs: { summaryMessageId: outcome.summaryMessageId },
        supersedesRunId: prior?.id ?? null,
        at,
      });
      await journal.recordRun(run, [], at);
      const stored = await env.uow.summaries.latest(session.id, timeline.id);
      if (stored === null || stored.content !== aiMessageText(outcome.messages[0])) {
        throw new SessionConflict("history_incomplete", "the summary was not stored");
      }
      return await storedRun(env, run.id);
    }
    default:
      return assertNever(outcome, "compaction outcome");
  }
}
