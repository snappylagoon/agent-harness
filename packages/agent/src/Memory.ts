import { aiMessageModelText, AiMessageSchema } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
import type { IAiMemoryStore } from "@agent-harness/core/Memory";

/**
 * An agent's long memory (`AiAgent({ memory: { store, key } })`), as Strands' harness kept it.
 *
 * Before a turn (not a resumed one), what the store recalls for the person's message is appended to that message under
 * `## Relevant past context`: in the message, never the system text, so the prompt's cache prefix does not change with
 * every recall. After a turn that answered, `Query: <the message> / Findings: <the answer>` is saved. Memory is a help,
 * never a dependency: a recall or a save that fails is logged and the turn goes on as if there were nothing.
 */
export const MEMORY_HEADING = "## Relevant past context";

/** The default of `AiAgentMemory.limit`. */
export const DEFAULT_MEMORY_LIMIT = 5;

export type AiAgentMemory = {
  readonly store: IAiMemoryStore;
  readonly key: string;
  /** At most this many facts are recalled; `DEFAULT_MEMORY_LIMIT` when left out. */
  readonly limit?: number;
};

export function textOf(message: string | AiMessage): string {
  return typeof message === "string" ? message : aiMessageModelText(message);
}

/** `message` with what the store recalls for it appended, or as it was. */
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

/** Save what the turn found, unless it answered nothing. A failing store is logged, never raised. */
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
