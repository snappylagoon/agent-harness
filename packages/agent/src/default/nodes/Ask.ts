
import {
  AiAnswerOutcome,
  AiHoldAnswered,
  AiHoldBroke,
  AiHoldExpired,
  AiHoldStopped,
  hold,
} from "@agent-harness/core/ask/index";
import type { AiHeld, AiQuestionAsk } from "@agent-harness/core/ask/index";
import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { aiCallError } from "@agent-harness/core/generation/index";
import type { AiExtension } from "@agent-harness/core/Messages";
import { AiNotAnswerable, attributed } from "../../tools/Approval";
import { ASK_USER_QUESTION, AiAskInputInvalid, askUserQuestion } from "../../tools/Ask";
import { AiToolCallState, aiToolCallMoved } from "../../tools/Call";
import type { AiToolCall } from "../../tools/Call";
import { AiToolErrorKind, AiToolErrorSchema } from "../../tools/Contract";
import { AiNode, AiNodeOutput } from "../../engine/Node";
import type { AiNodeInput } from "../../engine/Node";
import { aiGraphStepNow, emitEvent } from "../../engine/Step";
import type { AiGraphStep } from "../../engine/Step";
import {
  AiAskAnsweredEvent,
  AiAskDeclinedEvent,
  AiAskExpiredEvent,
  AiAskRequestedEvent,
  AiToolResultEvent,
} from "../../events/Kinds";
import { aiAgentContextCalls } from "../../records/Context";
import { AiAnsweredSchema, AiToolErroredSchema, stepMessage } from "../../records/Messages";
import type { AiWaitingOn } from "../../records/Suspension";
import { isExpired, waitingOn } from "./Approval";
import type { AiMessage } from "@agent-harness/core/Messages";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";

const C = AiToolCallState;

export class Ask extends AiNode {
  override readonly holds: boolean = true;

  constructor(name?: string | null) {
    super(name ?? "ask");
  }

  async run(input: AiNodeInput, step: AiGraphStep): Promise<AiNodeOutput> {
    const decided: AiExtension[] = [];
    const waiting: AiWaitingOn[] = [];
    const recorded = (): AiMessage[] => (decided.length > 0 ? [stepMessage(decided)] : []);

    for (const call of aiAgentContextCalls(input.context)) {
      const spec = step.toolset.specs.get(call.name);
      if (call.state !== C.Pending || spec === undefined) {
        continue;
      }
      if (spec.location === "client" && call.name === ASK_USER_QUESTION) {
        const ended = await questions(step, call, decided, recorded, waiting);
        if (ended !== null) {
          return ended;
        }
      }
    }
    if (waiting.length > 0) {
      return AiNodeOutput.suspended(waiting, recorded());
    }
    return AiNodeOutput.success(recorded());
  }
}


async function questions(
  step: AiGraphStep,
  call: AiToolCall,
  decided: AiExtension[],
  recorded: () => AiMessage[],
  waiting: AiWaitingOn[],
): Promise<AiNodeOutput | null> {
  let ask: AiQuestionAsk;
  try {
    ask = askUserQuestion(call);
  } catch (error) {
    if (error instanceof AiAskInputInvalid) {
      return null;
    }
    throw error;
  }
  const resolved = step.resolutions.get(ask.id);
  if (step.approver === null && !step.suspend && resolved === undefined) {
    return null;
  }
  const timeout = step.askTimeout;
  let asking: AiToolCall;
  let held: AiHeld;
  if (resolved !== undefined) {
    const known = step.outstanding.get(ask.id);
    asking = known !== undefined ? known.call : aiToolCallMoved(call, C.AwaitingReply);
    held = isExpired(resolved)
      ? new AiHoldExpired(step.waitSeconds ?? 0)
      : new AiHoldAnswered(resolved);
  } else {
    const deadline = timeout !== null ? new Date(aiGraphStepNow(step).getTime() + timeout * 1000) : null;
    asking = aiToolCallMoved(call, C.AwaitingReply, { deadline });
    if (!step.outstanding.has(ask.id)) {
      await emitEvent(step, AiAskRequestedEvent, { ask, call: asking, deadline });
    }
    if (step.approver === null) {
      waiting.push(waitingOn(step, "question", ask, asking));
      return null;
    }
    held = await hold(attributed(step.approver, step.caller, () => aiGraphStepNow(step)), ask, {
      timeout,
      stop: step.cancellation.wait(),
    });
    if (held instanceof AiHoldExpired && step.suspend) {
      waiting.push(waitingOn(step, "question", ask, asking));
      return null;
    }
  }
  if (held instanceof AiHoldStopped) {
    return AiNodeOutput.canceled(null, { messages: recorded() });
  }
  if (held instanceof AiHoldAnswered) {
    const answer = held.answer;
    decided.push(AiAnsweredSchema.parse({ toolUseId: call.toolUseId, ask, answer }));
    const replied = aiToolCallMoved(asking, C.Replied, { decidedBy: answer.by });
    if (answer.outcome === AiAnswerOutcome.Declined) {
      await emitEvent(step, AiAskDeclinedEvent, { ask, call: replied, answer });
    } else {
      await emitEvent(step, AiAskAnsweredEvent, { ask, call: replied, answer });
    }
    return null;
  }
  if (held instanceof AiHoldExpired) {
    const error = AiToolErrorSchema.parse({
      kind: AiToolErrorKind.Timeout,
      code: AiErrorCode.QuestionExpired,
      message: `the person did not answer in ${held.seconds} s; no answer was filled in`,
      retryable: false,
    });
    decided.push(AiToolErroredSchema.parse({ toolUseId: call.toolUseId, error }));
    await emitEvent(step, AiAskExpiredEvent, { ask, call: asking, seconds: held.seconds });
    const failed = aiToolCallMoved(asking, C.Failed, { error, resolvedAt: aiGraphStepNow(step) });
    await emitEvent(step, AiToolResultEvent, { call: failed, why: error.message });
    return null;
  }
  if (!(held instanceof AiHoldBroke)) {
    throw new Error("a hold ends answered, expired, stopped or broken");
  }
  if (held.error instanceof AiNotAnswerable) {
    const error = AiToolErrorSchema.parse({
      kind: AiToolErrorKind.Denied,
      code: AiErrorCode.NotAnswerable,
      message: "no one here can answer questions",
      retryable: false,
    });
    decided.push(AiToolErroredSchema.parse({ toolUseId: call.toolUseId, error }));
    const failed = aiToolCallMoved(asking, C.Failed, { error, resolvedAt: aiGraphStepNow(step) });
    await emitEvent(step, AiToolResultEvent, { call: failed, why: error.message });
    return null;
  }
  const error = aiCallError({
    kind: AiCallErrorKind.Request,
    code: AiErrorCode.AskFailed,
    message: `${call.name}: the question hold failed: ${held.error instanceof Error ? held.error.message : String(held.error)}`,
    retryable: false,
  });
  return AiNodeOutput.failed(error, recorded());
}

export const ASK = new Ask();
