
import { CompactionKind, blockToSave, runOperation } from "@agent-harness/agent";
import type { AiAgent, AiAgentContext, IAiCompactionHost } from "@agent-harness/agent";
import type { TitleInput } from "@agent-harness/agent/Authoring";
import { AiContextCompactedExtension, AiContextCompactedSchema, AiTurnSummarizedExtension, stepMessage } from "@agent-harness/agent/Authoring";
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
import { OPERATION_RUN_STATUSES, OperationTrigger, operationPurpose } from "@agent-harness/core/Authoring";
import type { OperationRunStatus, OperationUsage } from "@agent-harness/core/Authoring";
import type { AiTitle } from "@agent-harness/core/Authoring";
import { SessionAction } from "../Access";
import { SessionConflict, SessionNotFound, SessionRefused } from "../Errors";
import { sessionCompactionHost } from "../CompactionHost";
import { graphKind } from "../graphs/Kinds";
import { hydrate } from "../Hydrate";
import { journalPolicyOf, newJournalPolicy } from "../JournalPolicy";
import type { JournalPolicy } from "../JournalPolicy";
import { attemptMessageId, latestRunOf, newPersonRun } from "../OperationRuns";
import { SessionState, SummaryTrigger } from "../records";
import type { SessionOperationAttempt, SessionOperationRun } from "../records";
import { SessionJournal } from "../SessionJournal";
import { offeringPricesOf, recordUsage, settleTurn } from "../Usage";
import { loadRunSettings } from "./TurnStart";
import type { Session, SessionTurn } from "../records";
import { operationContext, operationContextFor, runSettingsOf } from "./SessionOperations";
import { emitThrough, sideCallContext } from "./SessionSideCalls";
import { updateSession } from "./Sessions";
import { loadSession, requireInput, requireState, sessionEmbeddingOf, timelineOf } from "./Support";
import type { SessionEnv } from "./Support";

export const TITLE_TURNS = 2;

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
  readonly costUsd: string | null;
};

export type OperationRunView = Omit<SessionOperationRun, "tenant"> & {
  readonly attemptCount: number;
  readonly usage: OperationUsageView;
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
  readonly before?: Date;
};

export type ListOperationRunsOutput = {
  readonly items: readonly OperationRunView[];
  readonly nextBefore: Date | null;
};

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
  readonly operation: string;
  readonly timelineId?: string | null;
  readonly input?: {
    readonly title?: string;
    readonly guidance?: string;
  };
};

export type RunSessionOperationOutput = {
  readonly run: OperationRunView;
  readonly result: unknown;
};

type Manual = (env: SessionEnv, input: RunSessionOperationInput) => Promise<SessionOperationRun>;

const nothingToRun = (why: string): SessionRefused => new SessionRefused(SessionActionErrorCode.NothingToRun, why);

const MANUAL: Partial<Record<OperationId, Manual>> = {
  [OPERATIONS["title.generate"].id]: titleNow,
  [OPERATIONS["compaction.context"].id]: compactNow,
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

export type OperationUnit = <T>(work: (env: SessionEnv) => Promise<T>) => Promise<T>;

/** Same as runSessionOperation, but a summary makes its model call outside the unit, so a slow call does not hold the database connection. */
export async function runSessionOperationApart(inUnit: OperationUnit, input: RunSessionOperationInput): Promise<RunSessionOperationOutput> {
  if (input.operation !== OPERATIONS["compaction.context"].id) {
    return await inUnit((env) => runSessionOperation(env, input));
  }
  const gathered = await inUnit((env) => gatherSummary(env, input));
  // The agent source can read the database by itself (a personality, a binding): build the agent with no unit held.
  const { agent, context } = await operationContextFor(
    { agents: gathered.agents },
    gathered.session,
    gathered.settings,
    gathered.history,
    input.caller,
    async (read) => await inUnit(async (env) => await read(env.uow)),
  );
  const prepared: PreparedSummary = { agent, context, headId: gathered.headId };
  const host = await inUnit(async (env) => await compactionHostOf(env, input, gathered.session.id, async (work) => await inUnit(work)));
  const outcome = await prepared.agent.compact(prepared.context, { instructions: input.input?.guidance ?? null, host });
  return await inUnit(async (env) => {
    const run = await storeSummary(env, input, prepared, outcome);
    return { run: await viewOf(env, run), result: run.result };
  });
}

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
  const kept = await env.uow.sessions.get(session.id);
  if (kept === null || kept.titleRunId !== outcome.run.id || kept.title === null) {
    throw new SessionRefused(SessionActionErrorCode.OperationFailed, "the title could not be kept: the host's screen failed on it");
  }
  return await storedRun(env, outcome.run.id);
}

/** The journal policy of a compaction made by hand: what the session keeps, and always the separator. */
async function compactionPolicy(env: SessionEnv, session: Session, timelineId: string): Promise<JournalPolicy> {
  const { config, runtime } = await loadRunSettings(env, session);
  const kind = runtime !== null ? graphKind(runtime.graph) : null;
  return { ...journalPolicyOf(kind, config, timelineId, false, session.parentSessionId !== null), summary: true };
}

function manualJournal(env: SessionEnv, session: Session, head: SessionTurn, policy: JournalPolicy): SessionJournal {
  return new SessionJournal(env.uow, session, head, policy, {
    screen: env.screen,
    offering: offeringPricesOf(env.client),
    embeddingModel: sessionEmbeddingOf(env)?.model ?? null,
    summaryTrigger: SummaryTrigger.Manual,
    now: () => env.clock.now(),
  });
}

/** The compaction host of a pass made by hand; every read and write is one unit of `within`. */
async function compactionHostOf(
  env: SessionEnv,
  input: RunSessionOperationInput,
  sessionId: string,
  within: <T>(work: (env: SessionEnv) => Promise<T>) => Promise<T>,
): Promise<IAiCompactionHost> {
  const { session, timeline, turns } = await summaryScope(env, input);
  const head = turns[turns.length - 1]!;
  const policy = await compactionPolicy(env, session, timeline.id);
  const messages = await env.uow.messages.ofTurns(turns.map((turn) => turn.id));
  return sessionCompactionHost({
    sessionId,
    turns: new Map(messages.flatMap((row) => (row.message.id === null ? [] : [[row.message.id, row.turnId] as const]))),
    memory: policy.memory,
    journal: async (work) => await within(async (unit) => await work(manualJournal(unit, session, head, policy))),
  });
}

async function compactNow(env: SessionEnv, input: RunSessionOperationInput): Promise<SessionOperationRun> {
  const scope = await summaryScope(env, input);
  const { agent, context } = await operationContext(env, scope.session, scope.history, input.caller);
  const prepared: PreparedSummary = { agent, context, headId: scope.turns[scope.turns.length - 1]!.id };
  const host = await compactionHostOf(env, input, scope.session.id, async (work) => await work(env));
  const outcome = await prepared.agent.compact(prepared.context, { instructions: input.input?.guidance ?? null, host });
  return await storeSummary(env, input, prepared, outcome);
}

async function summaryScope(env: SessionEnv, input: RunSessionOperationInput) {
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
  return { session, timeline, turns, history, nothing };
}

export type PreparedSummary = { readonly agent: AiAgent; readonly context: AiAgentContext; readonly headId: string };

/** In a unit: the session, its history and the settings the agent is built from. */
export async function gatherSummary(env: SessionEnv, input: RunSessionOperationInput) {
  const scope = await summaryScope(env, input);
  return {
    agents: env.agents,
    session: scope.session,
    history: scope.history,
    settings: await runSettingsOf(env, scope.session),
    headId: scope.turns[scope.turns.length - 1]!.id,
  };
}

export async function storeSummary(
  env: SessionEnv,
  input: RunSessionOperationInput,
  prepared: PreparedSummary,
  outcome: Awaited<ReturnType<PreparedSummary["agent"]["compact"]>>,
): Promise<SessionOperationRun> {
  const { session, timeline, turns, nothing } = await summaryScope(env, input);
  if (turns[turns.length - 1]!.id !== prepared.headId) {
    throw new SessionConflict(SessionActionErrorCode.Busy, "the session changed while the summary was made: run the operation again");
  }
  switch (outcome.kind) {
    case CompactionKind.NothingToCompact:
      throw nothing();
    case CompactionKind.Failed:
      throw new SessionRefused(SessionActionErrorCode.OperationFailed, `the summary could not be made: ${outcome.error.message}`);
    case CompactionKind.Compacted: {
      const head = turns[turns.length - 1]!;
      const offering = offeringPricesOf(env.client);
      const journal = manualJournal(env, session, head, await compactionPolicy(env, session, timeline.id));
      const at = env.clock.now();
      // The block is stored first, so that the record of the pass can name it.
      const blockId = await journal.recordCompactBlock(blockToSave(outcome.made)!);
      for (const message of outcome.messages.slice(0, -1)) {
        await journal.record(message);
      }
      const last = outcome.messages[outcome.messages.length - 1]!;
      const [passRecord] = aiMessageExtensions(last, AiContextCompactedExtension);
      await journal.recordCompaction(stepMessage([AiContextCompactedSchema.parse({ ...passRecord!, activeSummaryId: blockId })], { id: last.id }));
      const block = await env.uow.summaries.latest(session.id, timeline.id);
      if (blockId === null || block === null || block.id !== blockId) {
        throw new SessionConflict("history_incomplete", "the summary was not stored");
      }
      const prior = await latestRunOf(env.uow, session.id, OPERATIONS["compaction.context"].id, (run) => run.timelineId === timeline.id);
      const run = newPersonRun({
        tenant: session.tenant,
        sessionId: session.id,
        timelineId: timeline.id,
        turnId: head.id,
        operation: OPERATIONS["compaction.context"].id,
        trigger: OperationTrigger.Manual,
        result: {
          text: outcome.text,
          covers: outcome.made.covers,
          address: outcome.address,
          usage: outcome.usage,
          tokensBefore: outcome.estimatedTokensBefore,
          tokensAfter: outcome.estimatedTokensAfter,
          replacedMessages: outcome.covers,
        },
        refs: { summaryMessageId: outcome.summaryMessageId, summaryId: blockId, summaryRevision: block.revision },
        supersedesRunId: prior?.id ?? null,
        at,
      });
      await journal.recordRun(run, [], at);
      await recordUsage(env.uow, {
        tenant: session.tenant,
        sessionId: session.id,
        turnId: head.id,
        messageId: attemptMessageId(run.id, 1),
        purpose: operationPurpose(OPERATIONS["compaction.context"].id),
        step: 1,
        node: "compaction",
        address: outcome.address,
        stopReason: "ok",
        usage: outcome.usage,
        at,
        offering: offering === null ? null : await offering(outcome.address),
      });
      // The turn summaries of the pass were calls of this run too.
      const summaries = outcome.messages.flatMap((message) => aiMessageExtensions(message, AiTurnSummarizedExtension));
      for (const [index, summary] of summaries.entries()) {
        await recordUsage(env.uow, {
          tenant: session.tenant,
          sessionId: session.id,
          turnId: head.id,
          messageId: attemptMessageId(run.id, index + 2),
          purpose: operationPurpose(OPERATIONS["summaries.turn"].id),
          step: index + 2,
          node: "compaction",
          address: summary.address,
          stopReason: "ok",
          usage: summary.usage,
          at,
          offering: offering === null ? null : await offering(summary.address),
        });
      }
      const updatedHead = await env.uow.turns.get(head.id);
      if (updatedHead !== null) {
        for (const usage of [outcome.usage, ...summaries.map((summary) => summary.usage)]) {
          updatedHead.inputTokens += usage.inputTokens;
          updatedHead.outputTokens += usage.outputTokens;
          updatedHead.cacheReadTokens += usage.cacheReadTokens;
          updatedHead.cacheWriteTokens += usage.cacheWriteTokens;
        }
        await settleTurn(env.uow, updatedHead, { spent: null, at, offering });
        await env.uow.turns.save(updatedHead);
      }
      await env.uow.commit();
      return await storedRun(env, run.id);
    }
    default:
      return assertNever(outcome, "compaction outcome");
  }
}
