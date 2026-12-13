import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
import { AiAgentContextSchema } from "@agent-harness/agent/records/Context";
import type { AiAgentContext } from "@agent-harness/agent/records/Context";

export const AT = new Date(Date.UTC(2026, 0, 1));
export const SETTINGS = { modelId: "m", maxOutputTokens: 100 };

export function user(id: string, text = "hi"): AiMessage {
  return aiMessageFromText(AiRole.USER, text, { id });
}

export function assistant(id: string, text = "ok"): AiMessage {
  return aiMessageFromText(AiRole.ASSISTANT, text, { id });
}

/** An assistant message asking for the tools `uses` (`toolUseId` -> name). */
export function asking(id: string, uses: Readonly<Record<string, string>>): AiMessage {
  return {
    id,
    role: AiRole.ASSISTANT,
    content: Object.entries(uses).map(([toolUseId, name]) => ({ kind: "tool_use" as const, toolUseId, name, input: {} })),
    caller: null,
  };
}

/** The `tool` message answering `ids`. */
export function answering(id: string, ids: readonly string[]): AiMessage {
  return {
    id,
    role: AiRole.TOOL,
    content: ids.map((toolUseId) => ({ kind: "tool_result" as const, toolUseId, output: "done", isError: false })),
    caller: null,
  };
}

/** An agent context whose turn is the last `turnLength` of `messages`. */
export function contextOf(messages: readonly AiMessage[], turnLength = 1, extra: object = {}): AiAgentContext {
  const turn = messages.slice(messages.length - turnLength);
  return AiAgentContextSchema.parse({
    messages,
    settings: SETTINGS,
    turn: { messages: turn, settings: SETTINGS, turnId: "t1", startedAt: AT },
    ...extra,
  });
}
