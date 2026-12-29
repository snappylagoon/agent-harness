
import { AiRole, aiMessageExtensions, aiMessageToolUses, aiMessageWithCaller, aiMessageWithId } from "@agent-harness/core/Authoring";
import type { AiMessage } from "@agent-harness/core/Authoring";
import {
  AiAgentCommandName,
  AiBoundary,
  AiControlAcceptedEvent,
  AiControlAppliedEvent,
  AiControlRejectedEvent,
  AiMessageAppendedEvent,
  AiMessageSource,
  AiToolCallsRequestedEvent,
} from "../events/Kinds";
import {
  aiAgentContextAppended,
  aiAgentContextCalls,
  aiAgentContextWithTurn,
  aiTurnSpendWithOperation,
  aiTurnSpendWithToolCalls,
  aiTurnSpendWithUsage,
} from "../records/Context";
import type { AiAgentContext } from "../records/Context";
import {
  AiGeneratedExtension,
  AiRoutedExtension,
  AiToolDispatchedExtension,
  STEP,
  operationUsages,
  summariesOf,
} from "../records/Messages";
import { AiTurnOutcome } from "../records/Outcome";
import { emitEvent } from "./StepEvents";
import type { AiSteer } from "./Steering";
import type { AiGraphStep } from "./Step";

const SOURCE = new Map<AiRole, AiMessageSource>([
  [AiRole.ASSISTANT, AiMessageSource.Model],
  [AiRole.TOOL, AiMessageSource.Tools],
  [AiRole.USER, AiMessageSource.Repair],
  [STEP, AiMessageSource.Step],
]);

export async function appendMessages(
  context: AiAgentContext,
  messages: readonly AiMessage[],
  step: AiGraphStep,
  options: { closing?: boolean; source?: AiMessageSource | null } = {},
): Promise<AiAgentContext> {
  let asked = false;
  const summaryIds = new Set(summariesOf(messages).keys());
  let current = context;
  for (const message of messages) {
    let named = message.id !== null ? message : aiMessageWithId(message, step.ids());
    if (named.caller === null && step.caller !== null) {
      named = aiMessageWithCaller(named, step.caller);
    }
    current = countSpend(aiAgentContextAppended(current, named), named);
    let produced =
      options.source ??
      (options.closing === true && named.role === AiRole.TOOL ? AiMessageSource.Closing : sourceOf(named.role));
    if (named.id !== null && summaryIds.has(named.id)) {
      produced = AiMessageSource.Summary;
    }
    await emitEvent(step, AiMessageAppendedEvent, {
      message: named,
      index: current.messages.length - 1,
      producedBy: produced,
    });
    asked = asked || (named.role === AiRole.ASSISTANT && aiMessageToolUses(named).length > 0);
  }
  if (asked) {
    await emitEvent(step, AiToolCallsRequestedEvent, {
      step: current.turn.spend.steps,
      calls: aiAgentContextCalls(current),
    });
  }
  return current;
}

export function countSpend(context: AiAgentContext, message: AiMessage): AiAgentContext {
  if (message.role !== STEP) {
    return context;
  }
  const before = context.turn.spend;
  let spend = before;
  for (const generated of aiMessageExtensions(message, AiGeneratedExtension)) {
    spend = aiTurnSpendWithUsage(spend, generated.usage, generated.costUsd);
  }
  for (const routed of aiMessageExtensions(message, AiRoutedExtension)) {
    if (routed.usage !== null) {
      spend = aiTurnSpendWithUsage(spend, routed.usage, routed.costUsd);
    }
  }
  for (const usage of operationUsages([message])) {
    spend = aiTurnSpendWithOperation(spend, usage);
  }
  const dispatched = aiMessageExtensions(message, AiToolDispatchedExtension).length;
  if (dispatched > 0) {
    spend = aiTurnSpendWithToolCalls(spend, dispatched);
  }
  return spend === before ? context : aiAgentContextWithTurn(context, { spend });
}

export async function announceCancel(step: AiGraphStep): Promise<void> {
  const asked = step.cancellation;
  if (asked.requested === null) {
    return;
  }
  if (asked.commandId === null) {
    asked.commandId = step.ids();
    await emitEvent(step, AiControlAcceptedEvent, { commandId: asked.commandId, command: AiAgentCommandName.Cancel });
  }
  for (let repeat = asked.takeRepeats(); repeat > 0; repeat -= 1) {
    await emitEvent(step, AiControlRejectedEvent, {
      command: AiAgentCommandName.Cancel,
      reason: "a cancel was already asked for",
    });
  }
}

export async function appendSteer(current: AiAgentContext, step: AiGraphStep, steer: AiSteer): Promise<AiAgentContext> {
  current = await appendMessages(current, [steer.message], step, { source: AiMessageSource.Steer });
  await emitEvent(step, AiControlAppliedEvent, {
    commandId: steer.commandId ?? step.ids(),
    command: steer.command,
    atBoundary: steer.command === AiAgentCommandName.Redirect ? AiBoundary.AfterNode : AiBoundary.BeforeModel,
    by: steer.by,
    ref: steer.ref,
    messageId: current.messages[current.messages.length - 1]?.id ?? null,
  });
  return current;
}

export async function announceSteers(step: AiGraphStep, steers = step.steering.unannounced()): Promise<void> {
  for (const steer of steers) {
    steer.commandId = step.ids();
    await emitEvent(step, AiControlAcceptedEvent, {
      commandId: steer.commandId,
      command: steer.command,
      by: steer.by,
      ref: steer.ref,
    });
  }
}

export async function settleSteers(step: AiGraphStep, why: string): Promise<void> {
  for (const steer of step.steering.close()) {
    await emitEvent(step, AiControlRejectedEvent, { command: steer.command, reason: why, ref: steer.ref });
  }
}

export async function settleCancel(step: AiGraphStep, status: AiTurnOutcome): Promise<void> {
  await announceCancel(step);
  const asked = step.cancellation;
  if (asked.requested === null || asked.commandId === null) {
    return;
  }
  if (status === AiTurnOutcome.Canceled) {
    await emitEvent(step, AiControlAppliedEvent, {
      commandId: asked.commandId,
      command: AiAgentCommandName.Cancel,
      atBoundary: AiBoundary.Gate,
    });
  } else {
    await emitEvent(step, AiControlRejectedEvent, {
      command: AiAgentCommandName.Cancel,
      reason: `the turn ended ${status} before the cancel took effect`,
    });
  }
}

function sourceOf(role: AiRole): AiMessageSource {
  const source = SOURCE.get(role);
  if (source === undefined) {
    throw new Error(`the loop writes no message of role '${role.value}'`);
  }
  return source;
}
