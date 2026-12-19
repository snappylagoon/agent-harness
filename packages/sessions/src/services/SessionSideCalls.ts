/**
 * The session's side calls through `runOperation`: what the sessions package calls by itself, outside a graph.
 *
 *     sideCallContext(env, session, timeline, ...) the `OperationContext` of a run the session starts (a person's `/rename`, the embedder's judge, a harness's afterwards)
 *     runAfterTurn(...)                           what a harness with no graph has no nodes to make: the title, the facts and the turn's summary, as runs
 *
 * Every one of them is a `runOperation`: the settings, the budget, the skip rules, the chain and the failure policy are the
 * run's, never repeated here, and each run is kept as one run record with its attempts (`OperationRuns.ts`), the usage ledger
 * and the projection it makes. Best effort where the turn is already final: a failed run is a recorded run, never a failed turn.
 */

import { hiddenIds, knownFacts } from "@agent-harness/agent/records/Messages";
import { givenStatements } from "@agent-harness/agent/records/Recall";
import {
  runOperation,
  standaloneOperationContext,
  type OperationContext,
  type OperationDefinition,
  type OperationOutcome,
  type AiAgent,
  type AiAgentContext,
  type OperationsSettings,
} from "@agent-harness/agent";
import type { ExtractInput, TitleInput, TurnSummaryInput } from "@agent-harness/agent/operations/Chat";
import { aiAgentContextSentMessages } from "@agent-harness/agent/records/Context";
import { type AiCaller, type IAiGenerator, OPERATIONS, PROJECT_ORCHESTRATOR_TITLE } from "@agent-harness/core";
import { OperationDecidedBy, OperationSkipReason, OperationTrigger } from "@agent-harness/core/operations/Run";
import type { OperationAttempt, OperationRun } from "@agent-harness/core/operations/Run";
import { FIRST_SENTENCE } from "@agent-harness/core/operations/Title";
import { operationHistoryOf } from "../OperationRuns";
import type { SessionJournal } from "../SessionJournal";
import type { JournalPolicy } from "../JournalPolicy";
import type { Session } from "../records/Session";
import type { SessionEnv } from "./Support";

/** Where a side call runs: whose session, which branch and turn, why, and under which settings. */
export type SideCallScope = {
  /** The session the run is in; the tenant's own run (the embedder's judge) names the tenant and `NO_SESSION`. */
  readonly session: Pick<Session, "id" | "tenant">;
  readonly timelineId: string;
  readonly turnId: string | null;
  readonly trigger: OperationTrigger;
  /** The name the run's event carries. */
  readonly node: string;
  /** The settings in force (`context.settings.operations`) and the agent's main model. */
  readonly operations: OperationsSettings | undefined;
  readonly main: string;
  readonly caller: AiCaller | null;
  /** The model client of the call: the agent's own (`agent.generator`), else the host's. */
  readonly client?: IAiGenerator | null;
  /** Keeps the run: the journal of the session's head turn, or any function that stores it. */
  readonly emit: OperationContext["emit"];
  readonly signal?: AbortSignal;
};

/**
 * The `OperationContext` of a side call the session starts: the agent package's standalone context (the `chat` executor over the host's
 * client, the host's screen and prompts, the run reported through `scope.emit`) with the session's history reader. A host with no model
 * client has no executor: the run is recorded as skipped (`no_executor`).
 */
export function sideCallContext(env: SessionEnv, scope: SideCallScope): OperationContext {
  const context = standaloneOperationContext({
    tenant: scope.session.tenant,
    sessionId: scope.session.id,
    timelineId: scope.timelineId,
    turnId: scope.turnId,
    trigger: scope.trigger,
    node: scope.node,
    operations: scope.operations,
    main: scope.main,
    client: (scope.client ?? env.client) as IAiGenerator,
    caller: scope.caller,
    redact: env.screen ?? null,
    prompts: env.prompts ?? null,
    history: operationHistoryOf(env.uow),
    ...(scope.signal === undefined ? {} : { signal: scope.signal }),
    report: scope.emit,
    now: () => env.clock.now(),
  });
  return (scope.client ?? env.client) === null ? { ...context, executors: {} } : context;
}

/** `emit` that keeps each run through the journal (its lock, its transaction), with the run changed by `adjust` first. */
export function emitThrough(env: SessionEnv, journal: SessionJournal, adjust: (run: OperationRun) => OperationRun = (run) => run): OperationContext["emit"] {
  return async (event) => {
    await journal.recordRun(adjust(event.run), event.attempts as readonly OperationAttempt[], env.clock.now());
  };
}

/** The runs of the afterwards path, in the order they are made. */
const AFTERWARDS = {
  title: { id: OPERATIONS["title.generate"].id },
  facts: { id: OPERATIONS["memory.extract"].id },
  turnSummary: { id: OPERATIONS["summaries.turn"].id },
} as const;

/** Best effort: a failure is logged, and the turn is as it ended. An abort is not swallowed. */
async function attempt(name: string, work: () => Promise<OperationOutcome<unknown>>): Promise<void> {
  try {
    const outcome = await work();
    if (outcome.error !== undefined) {
      console.warn(`the ${name} after the turn made no result: ${outcome.error.message}`);
    }
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw error;
    }
    console.error(`the ${name} after the turn failed; the turn is as it ended`, error);
  }
}

/**
 * What a graph would do around the loop, made after the turn for a harness that has no graph (a coding CLI, Strands): the title
 * (once), the facts the policy asks for and the turn's summary, each one a run (`trigger: afterwards`) kept through the journal like
 * the runs of the graph's nodes. What is not done here is summarising the session: it needs the cut the graph's `Summarize` node makes
 * between the turns it replaces and the recent ones it keeps.
 */
export async function runAfterTurn(
  env: SessionEnv,
  agent: AiAgent,
  agentContext: AiAgentContext | null,
  session: Session,
  policy: JournalPolicy,
  journal: SessionJournal,
  turnId: string,
): Promise<void> {
  if (agentContext === null || policy.timelineId === null) {
    return;
  }
  const scope: SideCallScope = {
    session,
    timelineId: policy.timelineId,
    turnId,
    trigger: OperationTrigger.Afterwards,
    node: "session.after_turn",
    operations: agentContext.settings.operations,
    main: agentContext.settings.modelId,
    caller: agentContext.turn.caller,
    client: agent.generator,
    emit: emitThrough(env, journal),
  };
  const context = sideCallContext(env, scope);
  const sent = aiAgentContextSentMessages(agentContext);
  if (policy.title) {
    const upgrade = await needsTitle(env, session);
    const untitled: OperationDefinition<TitleInput, unknown> = {
      ...AFTERWARDS.title,
      skip: () => (upgrade ? null : OperationSkipReason.NotNeeded),
    };
    await attempt("title", () => runOperation(untitled, { messages: sent, about: "" }, context));
  }
  if (policy.memory) {
    const known = [...knownFacts(agentContext.messages), ...givenStatements(agentContext.turn.messages)];
    const input: ExtractInput = { messages: sent, known, extra: policy.memoryKinds === null ? {} : { kinds: policy.memoryKinds } };
    await attempt("fact extraction", () => runOperation<ExtractInput, unknown>(AFTERWARDS.facts, input, context));
  }
  if (policy.turnSummary) {
    const hidden = hiddenIds(agentContext.messages);
    const own = agentContext.turn.messages.filter((message) => message.role.sent && !(message.id !== null && hidden.has(message.id)));
    await attempt("turn summary", () => runOperation<TurnSummaryInput, unknown>(AFTERWARDS.turnSummary, { messages: own }, context));
  }
}

/** Whether the session still needs a generated title (missing, placeholder, or only the `first_sentence` stand-in). */
async function needsTitle(env: SessionEnv, session: Session): Promise<boolean> {
  const current = (await env.uow.sessions.get(session.id)) ?? session;
  if (current.title === null) {
    return true;
  }
  if (current.titleRunId === null) {
    return current.title === PROJECT_ORCHESTRATOR_TITLE;
  }
  const prior = await env.uow.operationRuns.get(current.titleRunId);
  if (prior === null || prior.decidedBy !== OperationDecidedBy.Executor) {
    return false;
  }
  const result = prior.result as { address?: unknown } | null;
  return result?.address === FIRST_SENTENCE;
}
