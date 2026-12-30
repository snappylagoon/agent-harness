import { AiContentKind, AiMessageSchema } from "../../Messages";
import type { AiMessage } from "../../Messages";
import { fromChatResult } from "../../converters/Chat";
import { ChatFinishReason } from "../../converters/Converter";
import type { ChatResult } from "../../converters/Converter";
import { isAiCallError } from "../../generation/Result";

type ToolCalls = NonNullable<ChatResult["choices"][number]["message"]["tool_calls"]>;

/** Preserve valid output without claiming completion or inventing incomplete tool input. */
export function sharedAiPartial(result: ChatResult): AiMessage | null {
  const choice = result.choices[0];
  if (!choice) return null;
  const message = (tool_calls: ToolCalls): AiMessage | null => {
    try {
      const converted = fromChatResult({ ...result, usage: undefined, choices: [{ ...choice,
        finish_reason: ChatFinishReason.Stop,
        message: { ...choice.message, tool_calls },
      }] });
      if (isAiCallError(converted)) return null;
      const content = converted.message.content.filter(part => part.kind !== AiContentKind.Text || part.text !== "");
      return content.length > 0 ? AiMessageSchema.parse({ ...converted.message, content }) : null;
    } catch { return null; }
  };
  const tools = (choice.message.tool_calls ?? []).filter(call => call.function.arguments.trim() !== "");
  const complete = message(tools);
  if (complete || tools.length === 0) return complete;
  const valid = tools.filter(call => message([call]) !== null);
  return message(valid) ?? message([]);
}
