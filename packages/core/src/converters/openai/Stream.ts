/**
 * OpenAI chat-completion chunks (the parsed `data:` payloads of the event stream; `[DONE]` is the transport's) to
 * `ChatStreamChunk`s. The chunks are already the right shape; what the translator guarantees is that the usage is always
 * the last chunk, on its own (some servers put it on the final choice chunk, some send it after), that `id`, `created` and
 * `model` are filled, and that a server's own reasoning field is `reasoning` with its detail.
 */

import { ChatErrorType, chatError } from "../Converter";
import type { ChatError, ChatStreamChunk, ResponseContext, StreamTranslator } from "../Converter";
import { openAiErrorMap } from "./Errors";
import { openAiFinishReason, openAiReasoningFields, openAiReasoningText, openAiUsage } from "./Response";
import { OpenAiFlavour, openAiRecord } from "./OpenAiWire";
import type { OpenAiWire } from "./OpenAiWire";

const CHUNK_OBJECT = "chat.completion.chunk";

/** Open until a choice finishes or an error arrives. */
const StreamPhase = { Open: "open", Finished: "finished", Failed: "failed" } as const;
type StreamPhase = (typeof StreamPhase)[keyof typeof StreamPhase];

export function createOpenAiStream(ctx: ResponseContext, flavour: OpenAiFlavour): StreamTranslator<OpenAiWire> {
  let phase: StreamPhase = StreamPhase.Open;
  let usage: ReturnType<typeof openAiUsage>;
  let head: { id: string; created: number; model: string } | undefined;
  const finishedChoices = new Map<number, string>();

  const base = (event: OpenAiWire): { id: string; object: string; created: number; model: string } => {
    head ??= {
      id: typeof event["id"] === "string" ? event["id"] : ctx.id,
      created: typeof event["created"] === "number" ? event["created"] : ctx.created,
      model: typeof event["model"] === "string" ? event["model"] : ctx.model.id,
    };
    return { ...head, object: CHUNK_OBJECT };
  };

  const errorChunk = (event: OpenAiWire, error: ChatError): ChatStreamChunk => {
    phase = StreamPhase.Failed;
    const body = error.body.error;
    return { ...base(event), choices: [], error: { code: body.code, message: body.message, metadata: body.metadata } } as ChatStreamChunk;
  };

  return {
    push(event: OpenAiWire): ChatStreamChunk[] {
      if (event["error"] !== undefined && event["error"] !== null) {
        const status = typeof openAiRecord(event["error"])["code"] === "number" ? (openAiRecord(event["error"])["code"] as number) : 500;
        return [errorChunk(event, openAiErrorMap({ status, body: event }))];
      }
      const kept = openAiUsage(event["usage"]);
      if (kept !== undefined) {
        usage = kept;
      }
      const out: ChatStreamChunk[] = [];
      const choices = (Array.isArray(event["choices"]) ? (event["choices"] as OpenAiWire[]) : []).flatMap((choice, position) => {
        const delta = openAiRecord(choice["delta"]);
        const reasoning = flavour === OpenAiFlavour.OpenAi ? openAiReasoningText(delta) : undefined;
        const { reasoning_content: _content, reasoning: _reasoning, ...rest } = delta;
        const mapped = flavour === OpenAiFlavour.OpenAi ? { ...rest, ...(reasoning === undefined ? {} : openAiReasoningFields(reasoning)) } : delta;
        const finish = choice["finish_reason"] === null || choice["finish_reason"] === undefined ? null : openAiFinishReason(choice["finish_reason"]);
        const index = typeof choice["index"] === "number" ? choice["index"] : position;
        // OpenRouter repeats the terminal choice on its trailing usage frame. It carries no new content.
        if (event["usage"] !== undefined && finish !== null && finishedChoices.get(index) === finish &&
            Object.entries(delta).every(([key, value]) => key === "role" || value === null || value === "")) {
          return [];
        }
        if (finish !== null) finishedChoices.set(index, finish);
        if (finish !== null && phase === StreamPhase.Open) {
          phase = StreamPhase.Finished;
        }
        return [{
          index,
          delta: mapped,
          finish_reason: finish,
          ...(choice["logprobs"] === undefined || choice["logprobs"] === null ? {} : { logprobs: choice["logprobs"] }),
        }];
      });
      if (choices.length > 0) {
        out.push({
          ...base(event),
          ...(typeof event["system_fingerprint"] === "string" ? { system_fingerprint: event["system_fingerprint"] } : {}),
          choices,
        } as ChatStreamChunk);
      }
      return out;
    },

    end(): ChatStreamChunk[] {
      const out: ChatStreamChunk[] = [];
      const event: OpenAiWire = {};
      if (phase === StreamPhase.Open) {
        out.push(
          errorChunk(
            event,
            chatError({ status: 502, message: "the stream ended before a finish reason", error_type: ChatErrorType.Server, retryable: true }),
          ),
        );
      }
      if (usage !== undefined) {
        out.push({ ...base(event), choices: [], usage } as ChatStreamChunk);
      }
      return out;
    },
  };
}

