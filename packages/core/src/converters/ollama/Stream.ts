/**
 * Ollama NDJSON chat frames to `ChatStreamChunk`s. One frame is one object: `message.thinking` becomes `delta.reasoning`,
 * `message.content` becomes `delta.content`, each tool call (whole in one frame) becomes one `tool_calls` entry, and
 * `done: true` ends the stream with a finish chunk and then the usage chunk, which is always the last one.
 */

import { AiErrorCode } from "../../ErrorCodes";
import { ChatErrorType, chatError } from "../Converter";
import type { ChatError, ChatStreamChunk, ResponseContext, StreamTranslator } from "../Converter";
import { ollamaUsage, ollamaFinishReason, ollamaMissingUsage, ollamaReasoning, ollamaToolCall } from "./Response";
import { ollamaRecord } from "./OllamaWire";
import type { OllamaWire } from "./OllamaWire";

const CHUNK_OBJECT = "chat.completion.chunk";

/** Idle until the first chunk (which carries the role), open while chunks flow, closed after the final frame or a failure. */
const StreamPhase = { Idle: "idle", Open: "open", Closed: "closed" } as const;
type StreamPhase = (typeof StreamPhase)[keyof typeof StreamPhase];

export function createOllamaStream(ctx: ResponseContext): StreamTranslator<OllamaWire> {
  let phase: StreamPhase = StreamPhase.Idle;
  let calls = 0;

  const chunk = (delta: Record<string, unknown>, finish: string | null): ChatStreamChunk => {
    const choice = { index: 0, delta: phase === StreamPhase.Idle ? { role: "assistant", ...delta } : delta, finish_reason: finish };
    phase = StreamPhase.Open;
    return { id: ctx.id, object: CHUNK_OBJECT, created: ctx.created, model: ctx.model.id, choices: [choice] } as ChatStreamChunk;
  };

  const failure = (error: ChatError): ChatStreamChunk => {
    phase = StreamPhase.Closed;
    const body = error.body.error;
    return { id: ctx.id, object: CHUNK_OBJECT, created: ctx.created, model: ctx.model.id, choices: [], error: { code: body.code, message: body.message, metadata: body.metadata } } as ChatStreamChunk;
  };

  return {
    push(frame: OllamaWire): ChatStreamChunk[] {
      if (frame["error"]) {
        return [
          failure(
            chatError({
              status: 502,
              message: `Ollama reported: ${String(frame["error"])}`,
              error_type: ChatErrorType.Server,
              provider_code: AiErrorCode.StreamError,
              retryable: true,
            }),
          ),
        ];
      }
      const out: ChatStreamChunk[] = [];
      const message = ollamaRecord(frame["message"]);
      if (typeof message["thinking"] === "string" && message["thinking"] !== "") {
        out.push(chunk(ollamaReasoning(message["thinking"], 0), null));
      }
      if (typeof message["content"] === "string" && message["content"] !== "") {
        out.push(chunk({ content: message["content"] }, null));
      }
      for (const call of Array.isArray(message["tool_calls"]) ? (message["tool_calls"] as OllamaWire[]) : []) {
        const converted = ollamaToolCall(call, () => ctx.ids.next("call"));
        if (!converted.ok) {
          out.push(failure(converted.error));
          return out;
        }
        out.push(chunk({ tool_calls: [{ index: calls, ...converted.value }] }, null));
        calls += 1;
      }
      if (frame["done"]) {
        const usage = ollamaUsage(frame);
        if (usage === null) {
          out.push(failure(ollamaMissingUsage()));
          return out;
        }
        out.push(chunk({}, ollamaFinishReason(frame["done_reason"], calls > 0)));
        out.push({ id: ctx.id, object: CHUNK_OBJECT, created: ctx.created, model: ctx.model.id, choices: [], usage } as ChatStreamChunk);
        phase = StreamPhase.Closed;
      }
      return out;
    },

    end(): ChatStreamChunk[] {
      if (phase === StreamPhase.Closed) {
        return [];
      }
      return [
        failure(
          chatError({
            status: 502,
            message: "Ollama's stream ended before its final frame",
            error_type: ChatErrorType.Server,
            provider_code: AiErrorCode.StreamError,
            retryable: true,
          }),
        ),
      ];
    },
  };
}
