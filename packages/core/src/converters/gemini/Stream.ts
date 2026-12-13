// The `streamGenerateContent?alt=sse` stream -> ChatStreamChunk. Each SSE event is a whole `GenerateContentResponse` whose parts are
// deltas. `createGeminiSseDecoder` turns bytes into events, `createGeminiStream` events into chunks.
import type { ChatStreamChunk } from "@agent-harness/openrouter";

import { ChatErrorType, ChatFinishReason, ReasoningDetailType } from "../Converter";
import type { StreamTranslator } from "../Converter";
import { createSseDecoder, parseEventData } from "../Sse";
import { StreamPhase, asRecord, statusError } from "../WireHelpers";
import { blockedPromptError, geminiError } from "./Errors";
import { GEMINI_REASONING_FORMAT, GENERATED_CALL_PREFIX, SIGNATURE_ON_TEXT, SIGNATURE_ON_THOUGHT, SUMMARY_INDEX, finishOf, geminiUsage } from "./Response";
import type { GeminiAnswer, GeminiResponse, GeminiResponseContext, GeminiUsage } from "./Response";

/** One decoded event: an answer, or the `{error}` payload Gemini sends in place of one. */
export type GeminiStreamEvent = GeminiResponse;

export type GeminiSseDecoder = {
  push(chunk: string | Uint8Array): GeminiStreamEvent[];
  end(): GeminiStreamEvent[];
};

const UNREADABLE: GeminiStreamEvent = { error: { code: 502, message: "the stream carried an event that is not JSON", status: "INTERNAL" } };

/** SSE bytes -> events. A chunk may end inside a line; an event whose data is not a JSON object becomes an `error` event. */
export function createGeminiSseDecoder(): GeminiSseDecoder {
  const sse = createSseDecoder();
  const read = (events: ReturnType<typeof sse.push>): GeminiStreamEvent[] =>
    events.map(({ data }) => {
      const parsed = asRecord(parseEventData(data));
      return parsed === null ? UNREADABLE : (parsed as GeminiStreamEvent);
    });
  return { push: (chunk) => read(sse.push(chunk)), end: () => read(sse.end()) };
}

type Delta = ChatStreamChunk["choices"][number]["delta"];

export function createGeminiStream(ctx: GeminiResponseContext): StreamTranslator<GeminiStreamEvent> {
  let phase: StreamPhase = StreamPhase.Idle;
  let usage: GeminiUsage | undefined;
  let model = ctx.model.id;
  let tools = 0;
  let signatures = 0;

  const chunk = (choices: ChatStreamChunk["choices"], extra: Partial<ChatStreamChunk> = {}): ChatStreamChunk => ({
    id: ctx.id,
    object: "chat.completion.chunk",
    created: ctx.created,
    model,
    choices,
    ...extra,
  });
  const delta = (value: Delta): ChatStreamChunk => chunk([{ index: 0, delta: value, finish_reason: null }]);
  const errorChunk = (error: ReturnType<typeof geminiError>): ChatStreamChunk => {
    phase = StreamPhase.Failed;
    return chunk([{ index: 0, delta: {}, finish_reason: ChatFinishReason.Error }], { error: { code: error.status, message: error.body.error.message, metadata: error.body.error.metadata } });
  };

  /** One part as one delta: its text or reasoning, its function call, its signature. */
  const onPart = (part: NonNullable<NonNullable<GeminiAnswer["candidates"]>[number]["content"]>["parts"] extends (infer P)[] | undefined ? P : never): ChatStreamChunk[] => {
    const piece: Delta = {};
    const details: NonNullable<Delta["reasoning_details"]> = [];
    let anchor = part.thought === true ? SIGNATURE_ON_THOUGHT : SIGNATURE_ON_TEXT;
    if (part.functionCall !== undefined) {
      if (ctx.singleToolCall === true && tools > 0) {
        return [];
      }
      const id = part.functionCall.id ?? ctx.ids.next(GENERATED_CALL_PREFIX);
      piece.tool_calls = [{ index: tools++, id, type: "function", function: { name: part.functionCall.name, arguments: JSON.stringify(part.functionCall.args ?? {}) } }];
      anchor = id;
    } else if (part.text !== undefined && part.thought === true) {
      piece.reasoning = part.text;
      details.push({ type: ReasoningDetailType.Summary, summary: part.text, format: GEMINI_REASONING_FORMAT, index: SUMMARY_INDEX });
    } else if (part.text !== undefined && part.text !== "") {
      piece.content = part.text;
    }
    if (part.thoughtSignature !== undefined) {
      details.push({ type: ReasoningDetailType.Encrypted, data: part.thoughtSignature, id: anchor, format: GEMINI_REASONING_FORMAT, index: ++signatures });
    }
    if (details.length > 0) {
      piece.reasoning_details = details;
    }
    return Object.keys(piece).length === 0 ? [] : [delta(piece)];
  };

  return {
    push(event) {
      if (phase === StreamPhase.Failed || phase === StreamPhase.Done) {
        return [];
      }
      if ("error" in event) {
        return [errorChunk(geminiError({ body: event }))];
      }
      const out: ChatStreamChunk[] = [];
      model = event.modelVersion ?? model;
      const candidate = event.candidates?.[0];
      if (candidate === undefined && event.promptFeedback?.blockReason !== undefined) {
        return [errorChunk(blockedPromptError(event.promptFeedback.blockReason, event.promptFeedback.blockReasonMessage))];
      }
      if (phase === StreamPhase.Idle) {
        phase = StreamPhase.Started;
        out.push(delta({ role: "assistant", content: "" }));
      }
      for (const part of candidate?.content?.parts ?? []) {
        out.push(...onPart(part));
      }
      if (event.usageMetadata !== undefined) {
        usage = event.usageMetadata;
      }
      if (candidate?.finishReason !== undefined && phase !== StreamPhase.Finished) {
        phase = StreamPhase.Finished;
        out.push(chunk([{ index: 0, delta: {}, finish_reason: finishOf(candidate.finishReason, tools > 0) }]));
      }
      return out;
    },
    end() {
      if (phase === StreamPhase.Failed || phase === StreamPhase.Done) {
        return [];
      }
      if (phase !== StreamPhase.Finished) {
        // The connection ended before a finish reason: the answer is incomplete, never a quiet success.
        return [errorChunk(statusError(502, "the stream ended before the answer was complete", ChatErrorType.Server))];
      }
      phase = StreamPhase.Done;
      return usage === undefined ? [] : [chunk([], { usage: geminiUsage(usage) })];
    },
  };
}
