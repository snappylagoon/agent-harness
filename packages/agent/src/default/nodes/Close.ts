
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
import { CANCELED_TEXT } from "../../SessionText";

export { CANCELED_TEXT };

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
