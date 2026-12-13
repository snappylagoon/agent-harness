/**
 * `close`: the one closing step. Every ending runs it, so no turn ends with an open call.
 *
 * `cancel`, `force`, `halt`, a dead executor and a timed-out call all end the same way for the calls they leave without a
 * result. Each open `tool_use` gets an error result carrying why the turn ends, in call order, in one `tool` message, and
 * an `AiToolClosed`: the call moves `-> canceled` (abandoned by the turn) or `-> failed` (the executor's fault), with
 * `tool.result`. A call already denied keeps its own denial as its result. It reads the transcript, not only the calls a
 * node saw: a stop right after `generate` leaves `tool_use` blocks no node announced, and those are closed all the same.
 * Nothing open, nothing appended, and nothing emitted.
 *
 * **A canceled turn also ends with an assistant message that says so** (`CANCELED_TEXT`), after the answers to its calls:
 * the person who canceled, and whoever reads the conversation later, find the turn closed in words, and the model, on the
 * next turn, sees that the request was not carried out. It is a message of the transcript like any other, so a session
 * stores it with the rest.
 */

import { aiMessagesOpenToolUseIds } from "@agent-harness/core/generation/index";
import { AiMessageSchema, AiRole, aiMessageFromText, type AiMessage, AiErrorCode } from "@agent-harness/core";
import type { AiToolResult } from "@agent-harness/core/Messages";
import { AiToolResultSchema } from "@agent-harness/core/Messages";
import { AiToolCallState, aiToolCallMoved } from "../../tools/Call";
import { AiToolErrorKind, AiToolErrorSchema, aiToolErrorForModel } from "../../tools/Contract";
import { AiToolResultEvent } from "../../events/Kinds";
import { aiAgentContextCalls } from "../../records/Context";
import { AiToolClosedSchema, stepMessage } from "../../records/Messages";
import type { AiToolClosed } from "../../records/Messages";
import { AiNode, AiNodeOutput } from "../../engine/Node";
import type { AiNodeInput } from "../../engine/Node";
import { AiEndingKind, aiEnding, aiGraphStepNow, emitEvent } from "../../engine/Step";
import type { AiGraphStep } from "../../engine/Step";

/** What a canceled turn says of itself, as an assistant message. */
export const CANCELED_TEXT = "Request canceled";

export class Close extends AiNode {
  constructor(name?: string | null) {
    super(name ?? "close");
  }

  async run(input: AiNodeInput, step: AiGraphStep): Promise<AiNodeOutput> {
    const context = input.context;
    const ending = step.ending ?? aiEnding("closed");
    const openIds = aiMessagesOpenToolUseIds(context.messages);
    const said: AiMessage[] = ending.kind === AiEndingKind.Canceled ? [aiMessageFromText(AiRole.ASSISTANT, CANCELED_TEXT, { id: step.ids() })] : [];
    if (openIds.length === 0) {
      return AiNodeOutput.success(said);
    }

    const closingId = step.ids();
    const byUse = new Map(aiAgentContextCalls(context).map((call) => [call.toolUseId, call]));
    const failed = ending.kind === AiEndingKind.Failed;
    const target = failed ? AiToolCallState.Failed : AiToolCallState.Canceled;
    const error = failed
      ? AiToolErrorSchema.parse({ kind: AiToolErrorKind.Transport, code: AiErrorCode.Closed, message: ending.reason, retryable: false })
      : null;
    const results: AiToolResult[] = [];
    const closings: AiToolClosed[] = [];
    for (const toolUseId of openIds) {
      const call = byUse.get(toolUseId);
      if (call !== undefined && (call.state === AiToolCallState.Denied || call.state === AiToolCallState.Failed)) {
        // already over (a denial, an expired or unanswerable question): it keeps its own error, and is not moved again
        const output = call.error !== null ? aiToolErrorForModel(call.error) : ending.reason;
        results.push(AiToolResultSchema.parse({ toolUseId, output, isError: true }));
        continue;
      }
      const closedResult = AiToolResultSchema.parse({ toolUseId, output: ending.reason, isError: true });
      results.push(closedResult);
      closings.push(AiToolClosedSchema.parse({ toolUseId, reason: ending.reason, failed }));
      if (call === undefined) {
        continue;
      }
      // a call that never ran is moved straight to its end, which only open calls may do
      const closed = aiToolCallMoved(call, target, {
        error,
        result: closedResult,
        resultMessageId: closingId,
        resolvedAt: aiGraphStepNow(step),
      });
      await emitEvent(step, AiToolResultEvent, { call: closed, why: ending.reason });
    }

    const messages: AiMessage[] = [AiMessageSchema.parse({ id: closingId, role: AiRole.TOOL, content: results })];
    if (closings.length > 0) {
      messages.push(stepMessage(closings));
    }
    return AiNodeOutput.success([...messages, ...said]);
  }
}

export const CLOSE = new Close();
