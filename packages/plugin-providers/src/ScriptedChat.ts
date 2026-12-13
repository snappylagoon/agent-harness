import { type ChatResult, type ChatRequest, type ChatStreamChunk, ChatFinishReason } from "@agent-harness/core";
import type { ChatStreamItem } from "@agent-harness/core/Execution";

/** A tool call a scripted answer makes: the tool's registry id, its input and the `tool_use` id. */
export type ScriptedChatToolCall = { readonly id: string; readonly name: string; readonly input: Record<string, unknown> };

/** What a scripted answer holds: text, tool calls (the model then stops to use them) and the tokens it reports. */
export type ScriptedChatAnswer = {
  readonly text?: string;
  readonly tools?: readonly ScriptedChatToolCall[];
  readonly usage?: { readonly input: number; readonly output: number };
  readonly model?: string;
};

const RESULT_ID = "scripted";

function finishOf(answer: ScriptedChatAnswer): ChatFinishReason {
  return (answer.tools?.length ?? 0) > 0 ? ChatFinishReason.ToolCalls : ChatFinishReason.Stop;
}

function usageOf(answer: ScriptedChatAnswer): { prompt_tokens: number; completion_tokens: number; total_tokens: number } {
  const input = answer.usage?.input ?? 1;
  const output = answer.usage?.output ?? 2;
  return { prompt_tokens: input, completion_tokens: output, total_tokens: input + output };
}

/** A `ChatResult` a test scripts from text, tool calls and usage: what a fake binding answers `generate` with. */
export function scriptedChatResult(answer: ScriptedChatAnswer): ChatResult {
  const tools = answer.tools ?? [];
  return {
    id: RESULT_ID,
    object: "chat.completion",
    created: 0,
    model: answer.model ?? "scripted",
    choices: [
      {
        index: 0,
        finish_reason: finishOf(answer),
        message: {
          role: "assistant",
          content: answer.text ?? null,
          ...(tools.length === 0
            ? {}
            : { tool_calls: tools.map((call) => ({ id: call.id, type: "function", function: { name: call.name, arguments: JSON.stringify(call.input) } })) }),
        },
      },
    ],
    usage: usageOf(answer),
  } as ChatResult;
}

function chunkOf(answer: ScriptedChatAnswer, delta: Record<string, unknown>, finish: string | null, usage?: Record<string, number>): ChatStreamItem {
  return {
    chunk: {
      id: RESULT_ID,
      object: "chat.completion.chunk",
      created: 0,
      model: answer.model ?? "scripted",
      choices: [{ index: 0, delta, finish_reason: finish }],
      ...(usage === undefined ? {} : { usage }),
    } as ChatStreamChunk,
  };
}

/** The same answer as chunks: the text, one chunk per tool call, then the finish with the usage. */
export function scriptedChatChunks(answer: ScriptedChatAnswer): ChatStreamItem[] {
  const items: ChatStreamItem[] = [chunkOf(answer, { role: "assistant", ...(answer.text === undefined ? {} : { content: answer.text }) }, null)];
  (answer.tools ?? []).forEach((call, index) => {
    items.push(chunkOf(answer, { tool_calls: [{ index, id: call.id, type: "function", function: { name: call.name, arguments: JSON.stringify(call.input) } }] }, null));
  });
  items.push(chunkOf(answer, {}, finishOf(answer), usageOf(answer)));
  return items;
}

/** The text of every message of a request, one per line: what a scripted answer fills its ids from, and what a test reads. */
export function textOfRequest(request: ChatRequest): string {
  const parts: string[] = [];
  for (const message of request.messages) {
    const content = "content" in message ? (message as { content?: unknown }).content : undefined;
    if (typeof content === "string") {
      parts.push(content);
    } else if (Array.isArray(content)) {
      for (const part of content as { type?: string; text?: string }[]) {
        if (part.type === "text" && typeof part.text === "string") {
          parts.push(part.text);
        }
      }
    }
  }
  return parts.join("\n");
}
