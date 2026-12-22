
import { hiddenIds, knownFacts } from "@agent-harness/agent/records/Messages";
import { givenStatements } from "@agent-harness/agent/records/Recall";
import {
  runOperation,
  standaloneOperationContext,
  type OperationContext,
  type OperationOutcome,
  type AiAgent,
  type AiAgentContext,
  type OperationsSettings,
} from "@agent-harness/agent";
import type { ExtractInput, TitleInput, TurnSummaryInput } from "@agent-harness/agent/operations/Chat";
import { aiAgentContextSentMessages } from "@agent-harness/agent/records/Context";
import { type AiCaller, type IAiGenerator, aiMessageText, type AiMessage, OPERATIONS } from "@agent-harness/core";
import { OperationDecidedBy, OperationEventKind, OperationRunStatus, OperationTrigger, newRunId } from "@agent-harness/core/operations/Run";
import type { OperationAttempt, OperationRun } from "@agent-harness/core/operations/Run";
import { FIRST_SENTENCE, firstSentence } from "@agent-harness/core/operations/Title";
import { operationHistoryOf } from "../OperationRuns";
import { hasFinalTitle, hasPlaceholderTitle } from "../AutomaticTitle";
import type { SessionJournal } from "../SessionJournal";
import type { JournalPolicy } from "../JournalPolicy";
import type { Session } from "../records/Session";
import type { SessionEnv } from "./Support";

export type SideCallScope = {
  readonly session: Pick<Session, "id" | "tenant">;
  readonly timelineId: string;
  readonly turnId: string | null;
  readonly trigger: OperationTrigger;
  readonly node: string;
  readonly operations: OperationsSettings | undefined;
  readonly main: string;
  readonly caller: AiCaller | null;
  readonly client?: IAiGenerator | null;
  readonly emit: OperationContext["emit"];
  readonly signal?: AbortSignal;
};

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

export function emitThrough(env: SessionEnv, journal: SessionJournal, adjust: (run: OperationRun) => OperationRun = (run) => run): OperationContext["emit"] {
  return async (event) => {
    if (event.kind === OperationEventKind.Started) {
      return;
    }
    await journal.recordRun(adjust(event.run), event.attempts as readonly OperationAttempt[], env.clock.now());
  };
}

export async function recordTitleFromInput(
  env: SessionEnv,
  session: Session,
  journal: SessionJournal,
  timelineId: string,
  turnId: string,
  message: AiMessage,
): Promise<void> {
  const text = firstSentence(aiMessageText(message));
  if (text === "") return;
  const current = await env.uow.sessions.get(session.id);
  if (current === null || (current.title !== null && !hasPlaceholderTitle(current))) return;
  const now = env.clock.now();
  const operation = OPERATIONS["title.generate"];
  await journal.recordRun({
    id: newRunId(),
    tenant: session.tenant,
    sessionId: session.id,
    timelineId,
    turnId,
    aspect: operation.aspect,
    operation: operation.id,
    trigger: OperationTrigger.Turn,
    status: OperationRunStatus.Ok,
    skipReason: null,
    result: { text, address: FIRST_SENTENCE, usage: { inputTokens: 0, outputTokens: 0 } },
    refs: {},
    supersedesRunId: null,
    settingsDigest: "",
    inputDigest: "",
    decidedBy: OperationDecidedBy.Executor,
    startedAt: now,
    finishedAt: now,
  }, [], now);
}

const AFTERWARDS = {
  title: { id: OPERATIONS["title.generate"].id },
  facts: { id: OPERATIONS["memory.extract"].id },
  turnSummary: { id: OPERATIONS["summaries.turn"].id },
} as const;

/** True when the step made no result or threw. */
async function attempt(name: string, work: () => Promise<OperationOutcome<unknown>>): Promise<boolean> {
  try {
    const outcome = await work();
    if (outcome.error !== undefined) {
      console.warn(`the ${name} after the turn made no result: ${outcome.error.message}`);
      return true;
    }
    return false;
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw error;
    }
    console.error(`the ${name} after the turn failed; the turn is as it ended`, error);
    return true;
  }
}

/** Runs the side calls the policy asks for. Returns true when one of them made no result or threw. */
export async function runAfterTurn(
  env: SessionEnv,
  agent: AiAgent,
  agentContext: AiAgentContext | null,
  session: Session,
  policy: JournalPolicy,
  journal: SessionJournal,
  turnId: string,
): Promise<boolean> {
  if (agentContext === null || policy.timelineId === null) {
    return false;
  }
  let failed = false;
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
  if (policy.title && agentContext.settings.operations?.title?.enabled !== false && await needsAutomaticTitle(env, session)) {
    failed = (await attempt("title", () => runOperation<TitleInput, unknown>(AFTERWARDS.title, { messages: sent, about: "" }, context))) || failed;
  }
  if (policy.memory) {
    const known = [...knownFacts(agentContext.messages), ...givenStatements(agentContext.turn.messages)];
    const input: ExtractInput = { messages: sent, known, extra: policy.memoryKinds === null ? {} : { kinds: policy.memoryKinds } };
    failed = (await attempt("fact extraction", () => runOperation<ExtractInput, unknown>(AFTERWARDS.facts, input, context))) || failed;
  }
  if (policy.turnSummary) {
    const hidden = hiddenIds(agentContext.messages);
    const own = agentContext.turn.messages.filter((message) => message.role.sent && !(message.id !== null && hidden.has(message.id)));
    failed = (await attempt("turn summary", () => runOperation<TurnSummaryInput, unknown>(AFTERWARDS.turnSummary, { messages: own }, context))) || failed;
  }
  return failed;
}

export async function needsAutomaticTitle(env: SessionEnv, session: Session): Promise<boolean> {
  const current = (await env.uow.sessions.get(session.id)) ?? session;
  return !(await hasFinalTitle(env.uow, current));
}
