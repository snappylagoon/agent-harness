/**
 * `drive`: signals in, the events and records of a turn out.
 *
 * A harness other than our graph reports what happened, in `AiHarnessSignal`s. This turns them into what the graph would
 * have produced for the same turn, so a subscriber, the transcript and the response cannot tell which harness ran:
 *
 * | A harness reports | The turn gets |
 * |---|---|
 * | a model call started | the budget judged and a step counted; `model.requested` |
 * | a delta | `model.delta` |
 * | the call finished | `model.generated`, the answer appended with an `AiGenerated` naming the harness, `tool.calls_requested` when it asks for tools |
 * | a person is asked to approve a tool call | `tool.approval_requested` |
 * | they answered | an `AiApproval` record, `tool.approval_accepted`, or `tool.approval_denied` and the call's end |
 * | a person is asked for a permission | `permission.requested` |
 * | they answered | an `AiPermissionDecided` record, `permission.approved` (for a duration) or `permission.denied`; the turn goes on |
 * | a person is asked the questions of an `ask_user_question` call | `ask.requested` |
 * | they answered, declined, or nobody answered | an `AiAnswered` record and `ask.answered` or `ask.declined`; or `ask.expired` |
 * | a tool call started | an `AiToolDispatched` record, `tool.started` |
 * | a tool call ended | `tool.result`; once every call of the batch has ended, one `tool` message in call order |
 * | what it says of the turn (its session, version, models, cost) | an `AiHarnessRun` record |
 * | (before any signal) the facts its host recalled for the turn | an `AiMemoryRecalled` record |
 * | the end | open calls closed by the closer, the cancel settled, a result |
 *
 * A cancel ends the wait at once and closes the harness's stream, which is how a harness that owns a process stops it. So does
 * the budget's `maxSeconds`: what is left of it when the turn reaches `drive` (less the time a person kept the harness waiting,
 * `held`) is a deadline on the wait, and a turn still running at it ends `exhausted` (seconds), its harness stopped mid-call.
 * A harness that reports a tool call nothing asked for has a bug, and it throws (`AiHarnessError`) like a graph that breaks.
 *
 * A JavaScript generator that is waiting cannot be closed until its wait ends, so `drive` first calls the harness's `stop`
 * (what kills a process), and waits briefly for the wait to end before it closes the stream.
 */

import {
  AiApprovalDuration,
  type AiCallError,
  isAiCallError,
  AiMessageSchema,
  AiRole,
  AiUsageSchema,
  OPERATIONS,
  aiMessageModelText,
  roughTextTokens,
  assertNever,
  roughContextComponents,
  AiErrorCode,
} from "@agent-harness/core";
import { AiAnswerOutcome, AiApprovalKind, aiApprovalDuration } from "@agent-harness/core/ask/index";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { aiCallError, aiMessagesOpenToolUseIds } from "@agent-harness/core/generation/index";
import { aiMessageWithId } from "@agent-harness/core/Messages";
import type { AiToolResult } from "@agent-harness/core/Messages";
import { OperationDecidedBy, OperationEventKind, OperationRunStatus, OperationTrigger, newRunId } from "@agent-harness/core/operations/Run";
import { FIRST_SENTENCE, firstSentence } from "@agent-harness/core/operations/Title";
import { AiToolCallState, aiToolCallErrorResult, aiToolCallMoved } from "../tools/Call";
import type { AiToolCall } from "../tools/Call";
import { AiToolAccess, aiToolErrorForModel } from "../tools/Contract";
import { aiToolSetTools } from "../tools/Toolset";
import { ended } from "../tools/Execution";
import { elapsedSeconds, exhaustedBy } from "../engine/Budget";
import { AiGraphError } from "../engine/Graph";
import type { AiGraphResult } from "../engine/Graph";
import type { AiNode } from "../engine/Node";
import { AiEndingKind, aiEnding, aiEndingKindOf, aiGraphStepNow, aiGraphStepPrice, emitEvent } from "../engine/Step";
import type { AiGraphStep } from "../engine/Step";
import { announce } from "../engine/ToolNotes";
import { announceCancel, appendMessages, settleCancel, settleSteers } from "../engine/Transcript";
import {
  AiAskAnsweredEvent,
  AiAskDeclinedEvent,
  AiAskExpiredEvent,
  AiAskRequestedEvent,
  AiModelDeltaEvent,
  AiModelFailedEvent,
  AiModelGeneratedEvent,
  AiModelPurpose,
  AiModelRequestedEvent,
  AiPermissionApprovedEvent,
  AiPermissionDeniedEvent,
  AiPermissionRequestedEvent,
  AiToolApprovalAcceptedEvent,
  AiToolApprovalDeniedEvent,
  AiToolApprovalRequestedEvent,
  AiToolResultEvent,
  AiToolStartedEvent,
} from "../events/Kinds";
import { answersOf } from "../records/Calls";
import { budgetCause, safeCause, safeCauseOfEnd } from "../records/Cause";
import { AiBudgetDimension, aiAgentContextCalls, aiAgentContextSentMessages, aiAgentContextToContext, aiAgentContextWithTurn, aiTurnContextStep, aiTurnSpendWithStep } from "../records/Context";
import type { AiAgentContext } from "../records/Context";
import {
  AiAnsweredExtension,
  AiApprovalExtension,
  AiGeneratedExtension,
  AiHarnessRunExtension,
  AiPermissionDecidedExtension,
  AiTitledSchema,
  AiToolDispatchedExtension,
  AiToolErroredExtension,
  recalledIn,
  stepMessage,
  titled,
} from "../records/Messages";
import { emitOperationRunEvent } from "../operations/Emit";
import { AiTurnOutcome } from "../records/Outcome";
import { aiTurnEndOf } from "../records/TurnEnd";
import { AiMemoryRecalledExtension, recalledText } from "../records/Recall";
import type { AiRecalledFact } from "../records/Recall";
import type {
  AiApprovalAsked,
  AiApprovalDecided,
  AiHarnessEnd,
  AiHarnessReported,
  AiHarnessSignal,
  AiModelDelta,
  AiModelFailure,
  AiModelFinished,
  AiModelStarted,
  AiQuestionAnswered,
  AiQuestionAsked,
  AiQuestionExpired,
  AiSessionTitled,
  AiToolEnded,
  AiToolStarted,
} from "./Signals";
import { aiHarnessEnd, aiToolStarted } from "./Signals";

/** A harness reported something that cannot have happened: a tool call nothing asked for. */
/** The longest single wait on a timer (a timer past about 24 days fires at once); an infinite wait is a chain of these. */
const MAX_WAIT_MS = 2 ** 30;

export class AiHarnessError extends AiGraphError {
  constructor(message: string) {
    super(message);
    this.name = "AiHarnessError";
  }
}

/** A cost as the decimal string the records hold (`Decimal(str(float))`): never an exponent. */
function decimalOf(value: number): string {
  if (Number.isInteger(value)) {
    return String(value);
  }
  return value.toFixed(12).replace(/0+$/, "").replace(/\.$/, "");
}

/** What `drive` keeps between signals: the context, and the batch of tool calls being answered. */
class Turn {
  context: AiAgentContext;

  /** The id the answer of the call in flight will carry. */
  modelId: string | null = null;

  /** Where the call in flight went, as the harness said. */
  address: string | null = null;

  /** The `tool` message the current batch's results land in. */
  resultId: string | null = null;

  /** Results of the current batch's calls that ended, not yet appended. */
  /** The calls whose end was already taken: a harness may say `tool_ended` twice, and the second says nothing new. */
  readonly endedCalls = new Set<string>();
  /** Calls closed early before a subsequent assistant message, so late `tool_started` signals are ignored. */
  private readonly closedCalls = new Set<string>();
  results = new Map<string, AiToolResult>();

  failures: ReturnType<typeof AiToolErroredExtension.schema.parse>[] = [];

  constructor(
    context: AiAgentContext,
    readonly step: AiGraphStep,
    readonly name: string,
    readonly closer: AiNode,
  ) {
    this.context = context;
  }

  // ── a model call ───────────────────────────────────────────────────────────

  async modelStarted(signal: AiModelStarted): Promise<AiHarnessEnd | null> {
    const spent = exhaustedBy(this.context, aiGraphStepNow(this.step));
    if (spent !== null) {
      return aiHarnessEnd(AiTurnOutcome.Exhausted, { exhaustedBy: spent });
    }
    // with a lazy catalog the tools offered change as the model loads them: the composition counts the live set, as `Generate` does
    const tools = this.step.toolset.catalog.size > 0 ? aiToolSetTools(this.step.toolset) : this.context.tools;
    const request = aiAgentContextToContext(this.context, { tools });
    if (isAiCallError(request)) {
      return aiHarnessEnd(AiTurnOutcome.Failed, { error: request });
    }
    this.context = aiAgentContextWithTurn(this.context, { spend: aiTurnSpendWithStep(this.context.turn.spend) });
    this.modelId = signal.messageId;
    this.address = signal.address;
    await emitEvent(this.step, AiModelRequestedEvent, {
      step: aiTurnContextStep(this.context.turn),
      purpose: AiModelPurpose.Turn,
      node: this.name,
      address: signal.address,
      messageId: signal.messageId,
      context: request,
      composition: roughContextComponents(request),
    });
    return null;
  }

  async modelDelta(signal: AiModelDelta): Promise<void> {
    await emitEvent(this.step, AiModelDeltaEvent, { messageId: signal.messageId, delta: signal.delta });
  }

  async modelFinished(signal: AiModelFinished): Promise<void> {
    // External harnesses (ACP, Codex) may flush a tool_use as soon as it starts and then emit
    // another assistant message (commentary or a parallel tool call) before that call's result
    // arrives. Flush any completed results and close remaining open calls so the transcript
    // never violates the pairing rule (`tool_use unanswered before the next assistant message`).
    await this.flush();
    await this.closeOpenCalls("the harness continued before this call reported a result", AiEndingKind.Closed);
    const generation = signal.generation;
    await emitEvent(this.step, AiModelGeneratedEvent, {
      step: aiTurnContextStep(this.context.turn),
      purpose: AiModelPurpose.Turn,
      node: this.name,
      generation,
      address: this.address || this.context.settings.modelId,
    });
    let message = generation.message;
    if (message.id === null) {
      message = aiMessageWithId(message, this.modelId || this.step.ids());
    }
    const generated = AiGeneratedExtension.schema.parse({
      stopReason: generation.stopReason,
      usage: generation.usage,
      model: this.context.settings.modelId,
      node: this.name,
      costUsd: await aiGraphStepPrice(this.step, this.address || this.context.settings.modelId, generation.usage),
    });
    this.context = await appendMessages(this.context, [message, stepMessage([generated])], this.step);
    this.modelId = null;
  }

  async modelFailure(signal: AiModelFailure): Promise<void> {
    await emitEvent(this.step, AiModelFailedEvent, {
      step: aiTurnContextStep(this.context.turn),
      purpose: AiModelPurpose.Turn,
      node: this.name,
      error: signal.error,
    });
  }

  // ── tool calls ─────────────────────────────────────────────────────────────

  private call(toolUseId: string): AiToolCall {
    const found = aiAgentContextCalls(this.context).find((call) => call.toolUseId === toolUseId);
    if (found === undefined) {
      throw new AiHarnessError(`${this.name} reported the tool call '${toolUseId}', which no answer asked for`);
    }
    return found;
  }

  /** An approval, routed on what it is for. */
  async approvalAsked(signal: AiApprovalAsked): Promise<void> {
    switch (signal.ask.approves) {
      case AiApprovalKind.Tool: {
        const asking = aiToolCallMoved(this.call(forApproval(signal)), AiToolCallState.AwaitingReply, {
          deadline: signal.deadline,
        });
        const access = ((signal.ask.context.access as string | undefined) || AiToolAccess.Unknown) as AiToolAccess;
        const reason = signal.ask.context.access_reason;
        await emitEvent(this.step, AiToolApprovalRequestedEvent, {
          call: asking,
          access,
          askId: signal.ask.id,
          accessReason: typeof reason === "string" ? reason : null,
        });
        return;
      }
      case AiApprovalKind.Permission: {
        const call = signal.toolUseId ? this.call(signal.toolUseId) : null;
        await emitEvent(this.step, AiPermissionRequestedEvent, {
          ask: signal.ask,
          call,
          deadline: signal.deadline,
        });
        return;
      }
      default:
        return assertNever(signal.ask.approves, "approval kind");
    }
  }

  /**
   * An approval's answer, routed on what it is for. A tool's yes lets the call run and its no ends it; a permission's yes
   * is an approval for a duration and its no is something the agent can act on, so the turn goes on.
   */
  async approvalDecided(signal: AiApprovalDecided): Promise<void> {
    switch (signal.ask.approves) {
      case AiApprovalKind.Tool:
        await this.toolDecided(signal);
        return;
      case AiApprovalKind.Permission:
        await this.permissionDecided(signal);
        return;
      default:
        return assertNever(signal.ask.approves, "approval kind");
    }
  }

  /** A person's answer is recorded, and the call is `replied` (it may run) or `denied` (it ended, and says why). */
  private async toolDecided(signal: AiApprovalDecided): Promise<void> {
    const toolUseId = forApproval(signal);
    const tool = signal.ask.context.tool;
    const approval = AiApprovalExtension.schema.parse({
      toolUseId,
      approved: signal.approved,
      by: signal.by,
      reason: signal.reason || null,
      tool: tool ? String(tool) : null,
      duration: signal.approved && signal.duration !== null ? signal.duration : null,
      automatic: signal.automatic,
    });
    this.context = await appendMessages(this.context, [stepMessage([approval])], this.step);
    const call = this.call(toolUseId);
    if (signal.approved) {
      await emitEvent(this.step, AiToolApprovalAcceptedEvent, {
        call,
        decidedBy: signal.by,
        automatic: signal.automatic,
      });
      return;
    }
    const why = signal.reason || "the call was not approved";
    await emitEvent(this.step, AiToolApprovalDeniedEvent, { call, decidedBy: signal.by, reason: why });
    await emitEvent(this.step, AiToolResultEvent, { call, why });
  }

  /** The decision is on the record first (what the run may do from here is read from it), then announced. */
  private async permissionDecided(signal: AiApprovalDecided): Promise<void> {
    const context = signal.ask.context;
    const heldFor = signal.duration ?? aiApprovalDuration(signal.ask) ?? AiApprovalDuration.Once;
    const record = AiPermissionDecidedExtension.schema.parse({
      askId: signal.ask.id,
      capability: String(context.capability),
      scope: String(context.scope),
      approved: signal.approved,
      duration: signal.approved ? heldFor : null,
      by: signal.by,
      reason: signal.reason || null,
    });
    this.context = await appendMessages(this.context, [stepMessage([record])], this.step);
    const call = signal.toolUseId ? this.call(signal.toolUseId) : null;
    if (signal.approved) {
      await emitEvent(this.step, AiPermissionApprovedEvent, {
        ask: signal.ask,
        call,
        decidedBy: signal.by,
        duration: heldFor,
      });
    } else {
      await emitEvent(this.step, AiPermissionDeniedEvent, {
        ask: signal.ask,
        call,
        decidedBy: signal.by,
        reason: signal.reason || "not allowed",
      });
    }
  }

  async questionAsked(signal: AiQuestionAsked): Promise<void> {
    const asking = aiToolCallMoved(this.call(signal.toolUseId), AiToolCallState.AwaitingReply, {
      deadline: signal.deadline,
    });
    await emitEvent(this.step, AiAskRequestedEvent, { ask: signal.ask, call: asking, deadline: signal.deadline });
  }

  /** The answer is recorded with the ask it answers; the call is `replied`, and ends with the answer as its result. */
  async questionAnswered(signal: AiQuestionAnswered): Promise<void> {
    const record = AiAnsweredExtension.schema.parse({ toolUseId: signal.toolUseId, ask: signal.ask, answer: signal.answer });
    this.context = await appendMessages(this.context, [stepMessage([record])], this.step);
    const call = this.call(signal.toolUseId);
    const event =
      signal.answer.outcome === AiAnswerOutcome.Declined ? AiAskDeclinedEvent : AiAskAnsweredEvent;
    await emitEvent(this.step, event, { ask: signal.ask, call, answer: signal.answer });
  }

  async questionExpired(signal: AiQuestionExpired): Promise<void> {
    const asking = aiToolCallMoved(this.call(signal.toolUseId), AiToolCallState.AwaitingReply);
    await emitEvent(this.step, AiAskExpiredEvent, { ask: signal.ask, call: asking, seconds: signal.seconds });
  }

  async toolStarted(signal: AiToolStarted): Promise<void> {
    if (this.closedCalls.has(signal.toolUseId)) {
      return;
    }
    const call = this.call(signal.toolUseId);
    if (call.state !== AiToolCallState.Pending && call.state !== AiToolCallState.Replied) {
      // already running, or ended (a denied call): a harness may say so twice
      return;
    }
    const dispatched = AiToolDispatchedExtension.schema.parse({
      toolUseId: call.toolUseId,
      attempt: 1,
      at: aiGraphStepNow(this.step),
    });
    this.context = await appendMessages(this.context, [stepMessage([dispatched])], this.step);
    await emitEvent(this.step, AiToolStartedEvent, { call: this.call(signal.toolUseId) });
  }

  async toolEnded(signal: AiToolEnded): Promise<void> {
    if (this.endedCalls.has(signal.toolUseId)) {
      // the first end stands: no second result event, no second tool message, no failed turn
      return;
    }
    this.endedCalls.add(signal.toolUseId);
    const call = this.call(signal.toolUseId);
    if (this.resultId === null) {
      this.resultId = this.step.ids();
    }
    if (call.state === AiToolCallState.Denied && call.error !== null) {
      // a person said no: its end was announced with the denial, and the model reads why
      this.results.set(call.toolUseId, aiToolCallErrorResult(call, aiToolErrorForModel(call.error)));
    } else {
      let running: AiToolCall;
      if (answersOf(this.context.turn.messages).has(signal.toolUseId)) {
        // a person answered it: no runtime ran it, so it is never `started`, only ended with the answer
        running = aiToolCallMoved(call, AiToolCallState.Running, { dispatchedAt: aiGraphStepNow(this.step) });
      } else {
        if (call.state === AiToolCallState.Pending || call.state === AiToolCallState.Replied) {
          // a harness that reports only the end
          await this.toolStarted(aiToolStarted(signal.toolUseId));
        }
        running = this.call(signal.toolUseId);
      }
      const finished = ended(running, signal.outcome, { resultId: this.resultId, now: aiGraphStepNow(this.step) });
      if (finished.error !== null) {
        this.failures.push(
          AiToolErroredExtension.schema.parse({ toolUseId: finished.toolUseId, error: finished.error }),
        );
      }
      if (finished.result === null) {
        throw new AiHarnessError(`the ended call '${finished.toolUseId}' carries no result`);
      }
      this.results.set(finished.toolUseId, finished.result);
      await announce(this.step, finished, signal.outcome);
      await emitEvent(this.step, AiToolResultEvent, { call: finished });
    }
    if (aiAgentContextCalls(this.context).every((c) => this.results.has(c.toolUseId))) {
      await this.flush();
    }
  }

  async reported(signal: AiHarnessReported): Promise<void> {
    const run = AiHarnessRunExtension.schema.parse({
      harness: this.name,
      sessionId: signal.sessionId,
      version: signal.version,
      models: signal.models,
      route: signal.route,
      turns: signal.turns,
      costUsd: signal.costUsd !== null ? decimalOf(signal.costUsd) : null,
    });
    this.context = await appendMessages(this.context, [stepMessage([run])], this.step);
  }

  async sessionTitled(signal: AiSessionTitled): Promise<void> {
    if (this.context.settings.operations?.title?.enabled === false) {
      return;
    }
    const text = signal.title.trim().replace(/\s+/g, " ");
    if (!text) {
      return;
    }
    const current = titled(this.context.messages);
    if (current !== null && current.address !== FIRST_SENTENCE && current.text === text) {
      return;
    }
    this.context = await recordTitle(this.context, this.step, this.name, text, `harness:${this.name}`);
  }

  /** The results that ended, as one `tool` message in call order: the whole batch, or what arrived before the end. */
  async flush(): Promise<void> {
    if (this.results.size === 0) {
      return;
    }
    const results = aiAgentContextCalls(this.context)
      .filter((c) => this.results.has(c.toolUseId))
      .map((c) => this.results.get(c.toolUseId) as AiToolResult);
    const messages = [AiMessageSchema.parse({ id: this.resultId, role: AiRole.TOOL, content: results })];
    if (this.failures.length > 0) {
      messages.push(stepMessage(this.failures));
    }
    this.context = await appendMessages(this.context, messages, this.step);
    this.resultId = null;
    this.results = new Map();
    this.failures = [];
  }

  /** Close any open `tool_use` calls in the transcript via `closer`, marking them ended so late signals are ignored. */
  async closeOpenCalls(reason: string, kind: AiEndingKind): Promise<void> {
    const openIds = aiMessagesOpenToolUseIds(this.context.messages);
    if (openIds.length === 0) {
      return;
    }
    const closing: AiGraphStep = {
      ...this.step,
      enteredBy: `${this.name}.close_open_calls`,
      ending: aiEnding(reason, kind),
    };
    const closed = await this.closer.run(this.closer.inputFor(this.context), closing);
    this.context = await appendMessages(this.context, closed.messages, this.step, { closing: true });
    for (const id of openIds) {
      this.endedCalls.add(id);
      this.closedCalls.add(id);
    }
  }
}

/** The call a tool approval is about. */
function forApproval(signal: AiApprovalAsked | AiApprovalDecided): string {
  return signal.toolUseId || signal.ask.subject.id;
}

/**
 * Run a turn from the signals of a harness. See the module docstring for what each becomes. `held` is the seconds the
 * harness has kept a person's time so far: the deadline leaves it out. `grace` is how long past the deadline a harness that
 * stops itself there (a CLI's process) is waited for, so that its own end is the one that counts. `stop` ends what the
 * harness has running (its process) when a cancel or the deadline ends the turn.
 */
export async function drive(
  signals: AsyncGenerator<AiHarnessSignal, void, undefined>,
  context: AiAgentContext,
  step: AiGraphStep,
  options: {
    readonly name: string;
    readonly closer: AiNode;
    readonly held?: (() => number) | null;
    readonly stop?: (() => void) | null;
    readonly grace?: number;
  },
): Promise<AiGraphResult> {
  const recalled = await recallInto(context, step, options.name);
  const initial = await firstTitleInto(recalled, step, options.name);
  const turn = new Turn(initial, step, options.name, options.closer);
  let end: AiHarnessEnd;
  try {
    end = await consume(signals, turn, options.held ?? ((): number => 0), options.grace ?? 0, options.stop ?? null);
  } catch (error) {
    // Best-effort cleanup so a throwing harness never leaves open tool_use calls in the persisted transcript.
    await turn.flush().catch(() => undefined);
    await turn
      .closeOpenCalls(error instanceof Error ? error.message : String(error), AiEndingKind.Failed)
      .catch(() => undefined);
    throw error;
  }
  await turn.flush();
  return await finishHarness(turn.context, turn.step, turn.name, end, options.closer);
}

/**
 * `context` with the facts its host recalled for the turn (`turn.recall`) on the record, as the graph's `memory_recall` node
 * leaves them: a harness with its own loop has no node to judge them, so the host cut them to the budget, and each is given.
 * Once per turn: a turn that has its record already (a resumed one) is left as it is.
 */
export async function recallInto(context: AiAgentContext, step: AiGraphStep, name: string): Promise<AiAgentContext> {
  const recall = context.turn.recall;
  if (recall === null || recalledIn(context.turn.messages) !== null) {
    return context;
  }
  if (recall.candidates.length === 0) {
    return context;
  }
  const facts: AiRecalledFact[] = recall.candidates.map((c) => ({ id: c.id, kind: c.kind, statement: c.statement }));
  const tokens = roughTextTokens(recalledText(facts));
  const record = AiMemoryRecalledExtension.schema.parse({ node: name, facts, judged: false, tokens });
  return await appendMessages(context, [stepMessage([record])], step);
}

/**
 * Title an untitled non-graph turn immediately with the first sentence of the user's first message (no model call),
 * matching `FirstTitle` in `Conversation.ts`. A native harness title (`session_titled`) or after-turn model title can
 * later replace it; if neither succeeds, the session is never left as "Untitled Session".
 */
export async function firstTitleInto(context: AiAgentContext, step: AiGraphStep, name: string): Promise<AiAgentContext> {
  if (titled(context.messages) !== null) {
    return context;
  }
  if (context.settings.operations?.title?.enabled === false) {
    return context;
  }
  const first = aiAgentContextSentMessages(context).find((m) => m.role === AiRole.USER);
  const text = first !== undefined ? firstSentence(aiMessageModelText(first)) : "";
  if (!text) {
    return context;
  }
  return await recordTitle(context, step, name, text, FIRST_SENTENCE);
}

async function recordTitle(
  context: AiAgentContext,
  step: AiGraphStep,
  node: string,
  text: string,
  address: string,
): Promise<AiAgentContext> {
  const usage = AiUsageSchema.parse({ inputTokens: 0, outputTokens: 0 });
  const record = AiTitledSchema.parse({ node, text, address, usage });
  const now = step.clock.now();
  const session = context.conversationId ?? "";
  await emitOperationRunEvent(step, {
    kind: OperationEventKind.Completed,
    node,
    run: {
      id: newRunId(),
      tenant: "",
      sessionId: session,
      timelineId: session,
      turnId: step.emit.turnId,
      aspect: OPERATIONS["title.generate"].aspect,
      operation: OPERATIONS["title.generate"].id,
      trigger: OperationTrigger.Turn,
      status: OperationRunStatus.Ok,
      skipReason: null,
      result: { text, address, usage },
      refs: {},
      supersedesRunId: null,
      settingsDigest: "",
      inputDigest: "",
      decidedBy: OperationDecidedBy.Executor,
      startedAt: now,
      finishedAt: now,
    },
    attempts: [],
    error: null,
    required: false,
  });
  return await appendMessages(context, [stepMessage([record])], step);
}

/** What the next signal came to: a result of the generator's `next`, or the error it threw. */
type Upcoming =
  | { readonly ok: true; readonly result: IteratorResult<AiHarnessSignal, void> }
  | { readonly ok: false; readonly error: unknown };

/** How long, after `stop`, the harness's pending wait is given to end before the stream is closed regardless. */
const STOP_WAIT_MS = 15_000;

async function sleep(ms: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

/** Every signal, until the harness ends the turn, the stream ends, a limit is reached, or a cancel is asked for. */
async function consume(
  signals: AsyncGenerator<AiHarnessSignal, void, undefined>,
  turn: Turn,
  held: () => number,
  grace: number,
  stop: (() => void) | null,
): Promise<AiHarnessEnd> {
  const step = turn.step;
  let cancelAsked = false;
  // raced, so a cancel ends the wait now
  void step.cancellation.wait().then(() => {
    cancelAsked = true;
  });
  const cancelSignal = step.cancellation.wait().then(() => undefined);
  // no time limit: no deadline (the wait below is chunked, so an infinite one is a plain wait)
  const limit = turn.context.budget.maxSeconds;
  const deadline = limit === null ? Number.POSITIVE_INFINITY : Date.now() + (limit - elapsedSeconds(turn.context, aiGraphStepNow(step)) + grace) * 1000;
  let pending: Promise<unknown> | null = null;
  try {
    while (true) {
      await announceCancel(step);
      const box: { settled: boolean; outcome: Upcoming | null } = { settled: false, outcome: null };
      const upcoming = signals.next().then(
        (result) => {
          box.outcome = { ok: true, result };
          box.settled = true;
        },
        (error: unknown) => {
          box.outcome = { ok: false, error };
          box.settled = true;
        },
      );
      pending = upcoming;
      while (!box.settled && !cancelAsked) {
        const left = deadline + held() * 1000 - Date.now();
        if (left <= 0) {
          return aiHarnessEnd(AiTurnOutcome.Exhausted, {
            exhaustedBy: AiBudgetDimension.Seconds,
            cause: safeCause(
              () =>
                budgetCause(AiBudgetDimension.Seconds, {
                  source: "harness.deadline",
                  context: turn.context,
                  now: aiGraphStepNow(step),
                }),
              { where: "harness.deadline" },
            ),
          });
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<void>((resolve) => {
          timer = setTimeout(resolve, Math.min(left, MAX_WAIT_MS));
        });
        try {
          await Promise.race([upcoming, cancelSignal, timeout]);
        } finally {
          clearTimeout(timer);
        }
      }
      if (!box.settled) {
        // the cancel came first
        return aiHarnessEnd(AiTurnOutcome.Canceled, { reason: step.cancellation.requested });
      }
      pending = null;
      const got = box.outcome;
      if (got === null || !got.ok) {
        throw got === null ? new Error("a harness signal was lost") : got.error;
      }
      if (got.result.done === true) {
        return aiHarnessEnd(AiTurnOutcome.Failed, {
          error: aiCallError({
            kind: AiCallErrorKind.Transport,
            code: AiErrorCode.HarnessEndedSilently,
            message: `${turn.name} stopped reporting without ending the turn`,
            retryable: false,
          }),
        });
      }
      const signal = got.result.value;
      switch (signal.signal) {
        case "model_started": {
          const endedBy = await turn.modelStarted(signal);
          if (endedBy !== null) {
            return endedBy;
          }
          break;
        }
        case "model_delta":
          await turn.modelDelta(signal);
          break;
        case "model_finished":
          await turn.modelFinished(signal);
          break;
        case "model_failure":
          await turn.modelFailure(signal);
          break;
        case "question_asked":
          await turn.questionAsked(signal);
          break;
        case "question_answered":
          await turn.questionAnswered(signal);
          break;
        case "question_expired":
          await turn.questionExpired(signal);
          break;
        case "approval_asked":
          await turn.approvalAsked(signal);
          break;
        case "approval_decided":
          await turn.approvalDecided(signal);
          break;
        case "tool_started":
          await turn.toolStarted(signal);
          break;
        case "tool_ended":
          await turn.toolEnded(signal);
          break;
        case "session_titled":
          await turn.sessionTitled(signal);
          break;
        case "harness_reported":
          await turn.flush();
          await turn.reported(signal);
          break;
        case "harness_end":
          return signal;
        default:
          assertNever(signal, "harness signal");
      }
    }
  } finally {
    if (pending !== null) {
      // a wait for the next signal that a cancel or the deadline cut short: the harness is stopped, and given a moment
      stop?.();
      await Promise.race([pending, sleep(STOP_WAIT_MS)]);
    }
    // a harness that owns a process stops it when its stream closes; a wait that never ended cannot be closed
    const closing = signals.return(undefined);
    if (pending === null) {
      await closing;
    } else {
      void closing.catch(() => undefined);
    }
  }
}

/** The closer answers every open call, the cancel is settled, and the result is built. */
export async function finishHarness(context: AiAgentContext, step: AiGraphStep, name: string, end: AiHarnessEnd, closer: AiNode): Promise<AiGraphResult> {
  const status = end.status;
  let error: AiCallError | null = end.error;
  let reason: string | null = end.reason;
  let exhausted = end.exhaustedBy;
  switch (status) {
    case AiTurnOutcome.Canceled:
      reason = reason || step.cancellation.requested || "canceled";
      break;
    case AiTurnOutcome.Exhausted:
      exhausted = exhausted ?? exhaustedBy(context, aiGraphStepNow(step)) ?? AiBudgetDimension.Steps;
      reason = `${exhausted} spent`;
      break;
    case AiTurnOutcome.Failed:
      error =
        error ??
        aiCallError({
          kind: AiCallErrorKind.Request,
          code: AiErrorCode.Failed,
          message: `${name} ended the turn`,
          retryable: false,
        });
      break;
    case AiTurnOutcome.Completed:
      break;
      default:
        assertNever(status, "harness outcome");
  }
  const cause =
    end.cause ??
    safeCauseOfEnd(status, {
      source: `harness:${name}`,
      exhaustedBy: exhausted,
      error,
      reason,
      context,
      now: aiGraphStepNow(step),
    });
  const why = reason || error?.message || status;
  const edge = `${name}.${status}`;
  const closing: AiGraphStep = {
    ...step,
    enteredBy: edge,
    ending: aiEnding(why, aiEndingKindOf(status)),
  };
  // `run`, not the announced call: no `graph.*` events
  const closed = await closer.run(closer.inputFor(context), closing);
  const closedContext = await appendMessages(context, closed.messages, step, { closing: true });
  await settleSteers(step, `the turn ended ${status} before the steer could be applied`);
  await settleCancel(step, status);
  const ended = aiTurnEndOf(status, { error, exhaustedBy: exhausted, reason: reason || error?.message || null, cause });
  return { ...ended, context: closedContext, edge };
}
