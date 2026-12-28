import { aiMessageModelText, AiMessageSchema } from "@agent-harness/core/Authoring";
import type { AiMessage } from "@agent-harness/core/Authoring";
import type { IAiMemoryStore } from "@agent-harness/core/Authoring";

export const MEMORY_HEADING = "## Relevant past context";

export const DEFAULT_MEMORY_LIMIT = 5;

export type AiAgentMemory = {
  readonly store: IAiMemoryStore;
  readonly key: string;
  readonly limit?: number;
};

export function textOf(message: string | AiMessage): string {
  return typeof message === "string" ? message : aiMessageModelText(message);
}

export async function recalled(memory: AiAgentMemory, message: string | AiMessage): Promise<string | AiMessage> {
  const query = textOf(message);
  if (!query.trim()) {
    return message;
  }
  let found: readonly string[];
  try {
    found = await memory.store.recall(memory.key, query, memory.limit ?? DEFAULT_MEMORY_LIMIT);
  } catch (error) {
    console.warn(`memory recall failed for ${memory.key}`, error);
    return message;
  }
  if (found.length === 0) {
    return message;
  }
  const context = `\n\n${MEMORY_HEADING}\n${found.join("\n\n")}`;
  if (typeof message === "string") {
    return message + context;
  }
  return AiMessageSchema.parse({ ...message, content: [...message.content, { kind: "text", text: context }] });
}

export async function remember(memory: AiAgentMemory, query: string, answer: string): Promise<void> {
  if (!answer.trim()) {
    return;
  }
  try {
    await memory.store.save(memory.key, `Query: ${query}\nFindings: ${answer}`);
  } catch (error) {
    console.warn(`memory save failed for ${memory.key}`, error);
  }
}
