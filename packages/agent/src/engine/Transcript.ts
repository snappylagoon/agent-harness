/**
 * How messages join a turn, what they cost, and how a cancel is announced: the parts of running a turn that every harness
 * shares, so the same facts reach the same events whoever ran the loop.
 *
 * `appendMessages` puts a node's (or a harness's) messages on the transcript, announces each as `message.appended`,
 * announces a batch of tool calls the moment an assistant message asks for it, and counts what a `step` message records.
 * `announceCancel` and `settleCancel` say what became of a cancel: accepted at the first gate that saw it, then applied or
 * rejected when the turn ended.
 */

import { AiRole, aiMessageExtensions, aiMessageToolUses, aiMessageWithCaller, aiMessageWithId } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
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
import { emitEvent } from "./Step";
import type { AiGraphStep } from "./Step";

const SOURCE = new Map<AiRole, AiMessageSource>([
  [AiRole.ASSISTANT, AiMessageSource.Model],
  [AiRole.TOOL, AiMessageSource.Tools],
  // the one `user` message a node writes: a request to repair a call
  [AiRole.USER, AiMessageSource.Repair],
  [STEP, AiMessageSource.Step],
]);

/** `context` with `messages` appended, each announced, and what they record counted. */
export async function appendMessages(
  context: AiAgentContext,
  messages: readonly AiMessage[],
  step: AiGraphStep,
  options: { closing?: boolean; source?: AiMessageSource | null } = {},
): Promise<AiAgentContext> {
  let asked = false;
  // a `user` message the same batch records as a summary
  const summaryIds = new Set(summariesOf(messages).keys());
  let current = context;
  for (const message of messages) {
    let named = message.id !== null ? message : aiMessageWithId(message, step.ids());
    if (named.caller === null && step.caller !== null) {
      // what the loop adds is for the turn's caller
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
    // the model asked for tools: the batch is announced, every call `pending`, before any is dispatched
    await emitEvent(step, AiToolCallsRequestedEvent, {
      step: current.turn.spend.steps,
      calls: aiAgentContextCalls(current),
    });
  }
  return current;
}

/** The turn's running totals, from what `message` records: usage, and dispatched calls. */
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

/**
 * A cancel, announced the first time a gate sees it: `control.accepted`, and `control.rejected` for each ask after the
 * first. `cancel()` is synchronous and cannot emit, so the gates do.
 */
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

/** A steer, announced the first time a gate sees it: `control.accepted`, with who and the host's reference. */
export async function announceSteers(step: AiGraphStep): Promise<void> {
  for (const steer of step.steering.unannounced()) {
    steer.commandId = step.ids();
    await emitEvent(step, AiControlAcceptedEvent, {
      commandId: steer.commandId,
      command: steer.command,
      by: steer.by,
      ref: steer.ref,
    });
  }
}

/**
 * What was steered and never applied, because the turn went another way first: `control.rejected`, so a host knows the
 * message is still to say (it becomes the next turn's).
 */
export async function settleSteers(step: AiGraphStep, why: string): Promise<void> {
  for (const steer of step.steering.close()) {
    await emitEvent(step, AiControlRejectedEvent, { command: steer.command, reason: why, ref: steer.ref });
  }
}

/**
 * What became of a cancel that was asked for: `applied` when the turn ended `canceled`, else `rejected`, since the turn
 * got to another ending first.
 */
export async function settleCancel(step: AiGraphStep, status: AiTurnOutcome): Promise<void> {
  // a cancel first asked for while the closer ran, or asked again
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

/** Where a message came from, by its role; a role the loop does not write is a bug (Python's `KeyError`). */
function sourceOf(role: AiRole): AiMessageSource {
  const source = SOURCE.get(role);
  if (source === undefined) {
    throw new Error(`the loop writes no message of role '${role.value}'`);
  }
  return source;
}
