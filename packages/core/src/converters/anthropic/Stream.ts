// The Messages API stream -> ChatStreamChunk. `createAnthropicSseDecoder` turns bytes into events, `createAnthropicStream` events into chunks.
import type { ChatStreamChunk } from "@agent-harness/openrouter";

import { ChatFinishReason } from "../Converter";
import type { ResponseContext, StreamTranslator } from "../Converter";
import { createSseDecoder, parseEventData } from "../Sse";
import { StreamPhase, asRecord } from "../WireHelpers";
import { anthropicError } from "./Errors";
import { ANTHROPIC_REASONING_FORMAT, anthropicUsage, finishOf } from "./Response";
import type { AnthropicUsage } from "./Response";

type StreamDelta = { type: string; text?: string; thinking?: string; signature?: string; partial_json?: string };

/** One decoded event of the stream. The events the converter does not read (`ping`, citations, server tools) fall under the last arm. */
export type AnthropicStreamEvent =
  | { type: "message_start"; message: { id?: string; model?: string; usage?: AnthropicUsage } }
  | { type: "content_block_start"; index: number; content_block: { type: string; id?: string; name?: string; data?: string; text?: string } }
  | { type: "content_block_delta"; index: number; delta: StreamDelta }
  | { type: "content_block_stop"; index: number }
  | { type: "message_delta"; delta: { stop_reason?: string | null; stop_sequence?: string | null }; usage?: AnthropicUsage }
  | { type: "message_stop" }
  | { type: "ping" }
  | { type: "error"; error: { type: string; message: string } }
  | { type: string; [key: string]: unknown };

export type AnthropicSseDecoder = {
  push(chunk: string | Uint8Array): AnthropicStreamEvent[];
  end(): AnthropicStreamEvent[];
};

const UNREADABLE: AnthropicStreamEvent = { type: "error", error: { type: "api_error", message: "the stream carried an event that is not JSON" } };

/** SSE bytes -> events. A chunk may end inside a line; an event whose data is not JSON becomes an `error` event. */
export function createAnthropicSseDecoder(): AnthropicSseDecoder {
  const sse = createSseDecoder();
  const read = (events: ReturnType<typeof sse.push>): AnthropicStreamEvent[] =>
    events.map(({ data }) => {
      const parsed = asRecord(parseEventData(data));
      return parsed !== null && typeof parsed["type"] === "string" ? (parsed as AnthropicStreamEvent) : UNREADABLE;
    });
  return { push: (chunk) => read(sse.push(chunk)), end: () => read(sse.end()) };
}

type Delta = ChatStreamChunk["choices"][number]["delta"];

/** Merge the usage the stream reports in pieces: `message_start` has the input side, `message_delta` the cumulative output. */
function mergeUsage(into: AnthropicUsage, next: AnthropicUsage | undefined): void {
  if (next === undefined) {
    return;
  }
  for (const [key, value] of Object.entries(next)) {
    if (value !== undefined && value !== null) {
      (into as Record<string, unknown>)[key] = value;
    }
  }
}

export function createAnthropicStream(ctx: ResponseContext): StreamTranslator<AnthropicStreamEvent> {
  const id = ctx.id;
  let model = ctx.model.id;
  const usage: AnthropicUsage = {};
  const toolIndexOf = new Map<number, number>();
  let tools = 0;
  let phase: StreamPhase = StreamPhase.Idle;

  const chunk = (choices: ChatStreamChunk["choices"], extra: Partial<ChatStreamChunk> = {}): ChatStreamChunk => {
    return { id, object: "chat.completion.chunk", created: ctx.created, model, choices, ...extra };
  };
  const delta = (value: Delta): ChatStreamChunk => chunk([{ index: 0, delta: value, finish_reason: null }]);
  const finish = (reason: string | null | undefined): ChatStreamChunk => {
    phase = StreamPhase.Finished;
    return chunk([{ index: 0, delta: {}, finish_reason: finishOf(reason) }]);
  };
  const usageChunk = (): ChatStreamChunk[] => {
    if (phase === StreamPhase.Done) {
      return [];
    }
    phase = StreamPhase.Done;
    return [chunk([], { usage: anthropicUsage(usage) })];
  };
  const errorChunk = (error: { type?: string; message?: string }, status?: number, requestId?: unknown): ChatStreamChunk => {
    phase = StreamPhase.Failed;
    const mapped = anthropicError({ ...(status === undefined ? {} : { status }), body: { error, request_id: requestId } });
    return chunk([{ index: 0, delta: {}, finish_reason: ChatFinishReason.Error }], { error: { code: mapped.status, message: mapped.body.error.message, metadata: mapped.body.error.metadata } });
  };

  const onStart = (event: Extract<AnthropicStreamEvent, { type: "message_start" }>): ChatStreamChunk[] => {
    model = event.message.model ?? model;
    mergeUsage(usage, event.message.usage);
    phase = StreamPhase.Started;
    return [delta({ role: "assistant", content: "" })];
  };

  const onBlockStart = (event: Extract<AnthropicStreamEvent, { type: "content_block_start" }>): ChatStreamChunk[] => {
    const block = event.content_block;
    if (block.type === "tool_use") {
      const index = tools++;
      toolIndexOf.set(event.index, index);
      return [delta({ tool_calls: [{ index, id: block.id ?? "", type: "function", function: { name: block.name ?? "", arguments: "" } }] })];
    }
    if (block.type === "redacted_thinking" && typeof block.data === "string") {
      return [delta({ reasoning_details: [{ type: "reasoning.encrypted", data: block.data, format: ANTHROPIC_REASONING_FORMAT, index: event.index }] })];
    }
    return [];
  };

  const onBlockDelta = (event: Extract<AnthropicStreamEvent, { type: "content_block_delta" }>): ChatStreamChunk[] => {
    const piece = event.delta;
    switch (piece.type) {
      case "text_delta":
        return piece.text === undefined || piece.text === "" ? [] : [delta({ content: piece.text })];
      case "thinking_delta":
        return [delta({ reasoning: piece.thinking ?? "", reasoning_details: [{ type: "reasoning.text", text: piece.thinking ?? "", format: ANTHROPIC_REASONING_FORMAT, index: event.index }] })];
      case "signature_delta":
        return [delta({ reasoning_details: [{ type: "reasoning.text", signature: piece.signature ?? "", format: ANTHROPIC_REASONING_FORMAT, index: event.index }] })];
      case "input_json_delta": {
        const index = toolIndexOf.get(event.index);
        return index === undefined ? [] : [delta({ tool_calls: [{ index, function: { arguments: piece.partial_json ?? "" } }] })];
      }
      default:
        return []; // citations and the deltas of server tools have no slot in a chat delta
    }
  };

  return {
    push(event) {
      if (phase === StreamPhase.Failed || phase === StreamPhase.Done) {
        return [];
      }
      switch (event.type) {
        case "message_start":
          return onStart(event as Extract<AnthropicStreamEvent, { type: "message_start" }>);
        case "content_block_start":
          return onBlockStart(event as Extract<AnthropicStreamEvent, { type: "content_block_start" }>);
        case "content_block_delta":
          return onBlockDelta(event as Extract<AnthropicStreamEvent, { type: "content_block_delta" }>);
        case "message_delta": {
          const done = event as Extract<AnthropicStreamEvent, { type: "message_delta" }>;
          mergeUsage(usage, done.usage);
          return [finish(done.delta.stop_reason)];
        }
        case "message_stop":
          return [...(phase === StreamPhase.Finished ? [] : [finish("end_turn")]), ...usageChunk()];
        case "error": {
          const { error, request_id: requestId } = event as Extract<AnthropicStreamEvent, { type: "error" }> & { request_id?: unknown };
          return [errorChunk(error, undefined, requestId)];
        }
        default:
          return []; // ping, content_block_stop
      }
    },
    end() {
      if (phase === StreamPhase.Failed || phase === StreamPhase.Done) {
        return [];
      }
      if (phase !== StreamPhase.Finished) {
        // The connection ended before `message_stop`: the answer is incomplete, never a quiet success.
        return [errorChunk({ type: "api_error", message: "the stream ended before the message was complete" }, 502)];
      }
      return usageChunk();
    },
  };
}
