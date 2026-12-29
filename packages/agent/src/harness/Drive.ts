
import { AiApprovalDuration } from "@agent-harness/core/Authoring";
import type { AiCallError } from "@agent-harness/core/Authoring";
import { AiUsageSchema, isAiCallError } from "@agent-harness/core/Authoring";
import { AiMessageSchema, AiRole, aiMessageModelText } from "@agent-harness/core/Authoring";
import { OPERATIONS } from "@agent-harness/core/Authoring";
import { promptTokens } from "@agent-harness/core/Authoring";
import { assertNever } from "@agent-harness/protocol/Never";
import { WorkStream } from "./WorkStream";
import type { AiSteer } from "../engine/Steering";
import { roughContextComponents } from "@agent-harness/core/Authoring";
import { AiErrorCode } from "@agent-harness/core/Authoring";
import { AiAnswerOutcome, AiApprovalKind, aiApprovalDuration } from "@agent-harness/core/Authoring";
import { AiCallErrorKind } from "@agent-harness/core/Authoring";
import { aiCallError, aiMessagesOpenToolUseIds } from "@agent-harness/core/Authoring";
import { aiMessageWithId } from "@agent-harness/core/Authoring";
import type { AiToolResult } from "@agent-harness/core/Authoring";
import { OperationDecidedBy, OperationEventKind, OperationRunStatus, OperationTrigger, newRunId } from "@agent-harness/core/Authoring";
import { FIRST_SENTENCE, firstSentence } from "@agent-harness/core/Authoring";
import { AiToolCallState, aiToolCallErrorResult, aiToolCallMoved } from "../tools/Call";
import type { AiToolCall } from "../tools/Call";
import { AiToolAccess, aiToolErrorForModel } from "../tools/Contract";
import { aiToolSetTools } from "../tools/Toolset";
import { ended } from "../tools/Execution";
import { elapsedSeconds, exhaustedBy, hardSeconds } from "../engine/Budget";
import { AiGraphError } from "../engine/Graph";
import type { AiGraphResult } from "../engine/Graph";
import type { AiNode } from "../engine/Node";
import { AiEndingKind, aiEnding, aiEndingKindOf, aiGraphStepNow, aiGraphStepPrice, emitEvent } from "../engine/StepEvents";
import type { AiGraphStep } from "../engine/Step";
import { announce } from "../engine/ToolNotes";
import { announceCancel, announceSteers, appendMessages, appendSteer, settleCancel, settleSteers } from "../engine/Transcript";
import {
  AiAskAnsweredEvent,
  AiAskDeclinedEvent,
  AiAskExpiredEvent,
  AiAskRequestedEvent,
  AiRuntimeUpdatedEvent,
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
import { answersOf, expiredAsksOf } from "../records/Calls";
import { budgetCause, safeCause, safeCauseOfEnd } from "../records/Cause";
import { AiBudgetDimension, aiAgentContextCalls, aiAgentContextSentMessages, aiAgentContextToContext, aiAgentContextWithTurn, aiTurnContextStep, aiTurnSpendWithStep } from "../records/Context";
import type { AiAgentContext } from "../records/Context";
import {
  AiAnsweredExtension,
  AiApprovalExtension,
  AiAskExpiredExtension,
  AiGeneratedExtension,
  AiWorkBoundaryExtension,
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

const MAX_WAIT_MS = 2 ** 30;

export class AiHarnessError extends AiGraphError {
  constructor(message: string) {
    super(message);
    this.name = "AiHarnessError";
  }
}

function decimalOf(value: number): string {
  if (Number.isInteger(value)) {
    return String(value);
  }
  return value.toFixed(12).replace(/0+$/, "").replace(/\.$/, "");
}

class Turn {
  readonly workStream = new WorkStream();
  context: AiAgentContext;

  modelId: string | null = null;

  address: string | null = null;

  resultId: string | null = null;

  readonly endedCalls = new Set<string>();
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


  async modelStarted(signal: AiModelStarted): Promise<AiHarnessEnd | null> {
    const spent = exhaustedBy(this.context, aiGraphStepNow(this.step));
    if (spent !== null) {
      return aiHarnessEnd(AiTurnOutcome.Exhausted, { exhaustedBy: spent });
    }
    const tools = this.step.toolset.catalog.size > 0 ? aiToolSetTools(this.step.toolset) : this.context.tools;
    const request = aiAgentContextToContext(this.context, { tools });
    if (isAiCallError(request)) {
      return aiHarnessEnd(AiTurnOutcome.Failed, { error: request });
    }
    this.context = aiAgentContextWithTurn(this.context, { spend: aiTurnSpendWithStep(this.context.turn.spend) });
    this.workStream.clear();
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
    this.workStream.add(signal.delta);
    await emitEvent(this.step, AiModelDeltaEvent, { messageId: signal.messageId, delta: signal.delta });
  }

  async modelFinished(signal: AiModelFinished): Promise<void> {
    await this.flush();
    await this.closeOpenCalls("the harness continued before this call reported a result", AiEndingKind.Closed);
    const generation = signal.generation;
    await emitEvent(this.step, AiModelGeneratedEvent, {
      step: aiTurnContextStep(this.context.turn),
      purpose: AiModelPurpose.Turn,
      node: this.name,
      generation,
      address: this.address || this.context.settings.modelId,
      context: signal.context,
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
    this.workStream.clear();
  }

  async modelFailure(signal: AiModelFailure): Promise<void> {
    await emitEvent(this.step, AiModelFailedEvent, {
      step: aiTurnContextStep(this.context.turn),
      purpose: AiModelPurpose.Turn,
      node: this.name,
      error: signal.error,
    });
  }


  private call(toolUseId: string): AiToolCall {
    const found = aiAgentContextCalls(this.context).find((call) => call.toolUseId === toolUseId);
    if (found === undefined) {
      throw new AiHarnessError(`${this.name} reported the tool call '${toolUseId}', which no answer asked for`);
    }
    return found;
  }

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

  async questionAnswered(signal: AiQuestionAnswered): Promise<void> {
    const record = AiAnsweredExtension.schema.parse({ toolUseId: signal.toolUseId, ask: signal.ask, answer: signal.answer });
    this.context = await appendMessages(this.context, [stepMessage([record])], this.step);
    const call = this.call(signal.toolUseId);
    const event =
      signal.answer.outcome === AiAnswerOutcome.Declined ? AiAskDeclinedEvent : AiAskAnsweredEvent;
    await emitEvent(this.step, event, { ask: signal.ask, call, answer: signal.answer });
  }

  async questionExpired(signal: AiQuestionExpired): Promise<void> {
    const record = AiAskExpiredExtension.schema.parse({
      toolUseId: signal.toolUseId,
      ask: signal.ask,
      seconds: signal.seconds,
    });
    this.context = await appendMessages(this.context, [stepMessage([record])], this.step);
    const call = this.call(signal.toolUseId);
    await emitEvent(this.step, AiAskExpiredEvent, { ask: signal.ask, call, seconds: signal.seconds });
  }

  async toolStarted(signal: AiToolStarted): Promise<void> {
    if (this.closedCalls.has(signal.toolUseId)) {
      return;
    }
    const call = this.call(signal.toolUseId);
    if (call.state !== AiToolCallState.Pending && call.state !== AiToolCallState.Replied) {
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
      return;
    }
    this.endedCalls.add(signal.toolUseId);
    const call = this.call(signal.toolUseId);
    if (this.resultId === null) {
      this.resultId = this.step.ids();
    }
    if (call.state === AiToolCallState.Denied && call.error !== null) {
      this.results.set(call.toolUseId, aiToolCallErrorResult(call, aiToolErrorForModel(call.error)));
    } else {
      let running: AiToolCall;
      if (
        answersOf(this.context.turn.messages).has(signal.toolUseId) ||
        expiredAsksOf(this.context.turn.messages).has(signal.toolUseId)
      ) {
        running = aiToolCallMoved(call, AiToolCallState.Running, { dispatchedAt: aiGraphStepNow(this.step) });
      } else {
        if (call.state === AiToolCallState.Pending || call.state === AiToolCallState.Replied) {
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
      ...(signal.resumeNote === null ? {} : { resumeNote: signal.resumeNote }),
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
    if (current !== null && current.address !== FIRST_SENTENCE) {
      return;
    }
    this.context = await recordTitle(this.context, this.step, this.name, text, `harness:${this.name}`);
  }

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

function forApproval(signal: AiApprovalAsked | AiApprovalDecided): string {
  return signal.toolUseId || signal.ask.subject.id;
}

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
    await turn.flush().catch(() => undefined);
    await turn
      .closeOpenCalls(error instanceof Error ? error.message : String(error), AiEndingKind.Failed)
      .catch(() => undefined);
    throw error;
  }
  await turn.flush();
  return await finishHarness(turn.context, turn.step, turn.name, end, options.closer);
}

export async function recallInto(context: AiAgentContext, step: AiGraphStep, name: string): Promise<AiAgentContext> {
  const recall = context.turn.recall;
  if (recall === null || recalledIn(context.turn.messages) !== null) {
    return context;
  }
  if (recall.candidates.length === 0) {
    return context;
  }
  const facts: AiRecalledFact[] = recall.candidates.map((c) => ({ id: c.id, kind: c.kind, statement: c.statement }));
  const tokens = promptTokens(recalledText(facts));
  const record = AiMemoryRecalledExtension.schema.parse({ node: name, facts, judged: false, tokens });
  return await appendMessages(context, [stepMessage([record])], step);
}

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

type Upcoming =
  | { readonly ok: true; readonly result: IteratorResult<AiHarnessSignal, void> }
  | { readonly ok: false; readonly error: unknown };

const STOP_WAIT_MS = 15_000;

async function sleep(ms: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

async function consume(
  signals: AsyncGenerator<AiHarnessSignal, void, undefined>,
  turn: Turn,
  held: () => number,
  grace: number,
  stop: (() => void) | null,
): Promise<AiHarnessEnd> {
  const step = turn.step;
  // Presentation boundaries follow acceptance; model input still waits for valid tool pairing.
  const waiting: AiSteer[] = [];
  const recordSteers = async (boundary: boolean): Promise<void> => {
    for (const steer of step.steering.takeDelivered()) {
      if (steer.message.id === null) steer.message = aiMessageWithId(steer.message, step.ids());
      waiting.push(steer);
      const record = AiWorkBoundaryExtension.schema.parse({ message: steer.message, progress: turn.workStream.take(turn.modelId) });
      turn.context = await appendMessages(turn.context, [stepMessage([record])], step);
    }
    if (waiting.length === 0) return;
    // Finish the assistant message already being streamed before placing a steer after it.
    if (turn.modelId !== null && !boundary) return;
    if (aiMessagesOpenToolUseIds(turn.context.messages).length > 0) {
      if (!boundary) return;
      await turn.flush();
      await turn.closeOpenCalls("the harness continued after steering", AiEndingKind.Closed);
    }
    const delivered = waiting.splice(0);
    await announceSteers(step, delivered);
    for (const steer of delivered) {
      turn.context = await appendSteer(turn.context, step, steer);
    }
  };
  let cancelAsked = false;
  void step.cancellation.wait().then(() => {
    cancelAsked = true;
  });
  const cancelSignal = step.cancellation.wait().then(() => undefined);
  const limit = hardSeconds(turn.context);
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
      await recordSteers(signal.signal === "model_started");
      switch (signal.signal) {
        case "history_compacted":
          turn.context = await appendMessages(turn.context, signal.messages, step);
          break;
        case "model_started": {
          const endedBy = await turn.modelStarted(signal);
          if (endedBy !== null) {
            return endedBy;
          }
          break;
        }
        case "runtime":
          await emitEvent(step, AiRuntimeUpdatedEvent, { update: signal.update, harnessSessionId: signal.sessionId });
          break;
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
      stop?.();
      await Promise.race([pending, sleep(STOP_WAIT_MS)]);
    }
    const closing = signals.return(undefined);
    if (pending === null) {
      await closing;
    } else {
      void closing.catch(() => undefined);
    }
    await recordSteers(true);
  }
}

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
  const closed = await closer.run(closer.inputFor(context), closing);
  const closedContext = await appendMessages(context, closed.messages, step, { closing: true });
  await settleSteers(step, `the turn ended ${status} before the steer could be applied`);
  await settleCancel(step, status);
  const ended = aiTurnEndOf(status, { error, exhaustedBy: exhausted, reason: reason || error?.message || null, cause });
  return { ...ended, context: closedContext, edge };
}
