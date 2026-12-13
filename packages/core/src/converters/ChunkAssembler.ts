/**
 * `ChunkAssembler`: adds `ChatStreamChunk` deltas up to the `ChatResult` the same answer would have been without streaming.
 * Shared by every converter's tests and by the consumer of a stream. Pure: it holds the pieces and reads nothing else.
 *
 * Content and reasoning text are concatenated; a tool call grows by its `index` (id and name set once, `arguments`
 * concatenated); a `reasoning_details` entry grows by its `index` and type (text concatenated, a signature set, encrypted data
 * kept); the last `finish_reason` and the last `usage` win. An in-band `error` chunk is kept apart: `error` says it and
 * `end()` still returns what arrived before it.
 */

import { ReasoningDetailType } from "./Converter";
import type { ChatResult, ChatStreamChunk } from "./Converter";

type Detail = { type: string; index?: number; text?: string | null; signature?: string | null; summary?: string; data?: string; format?: string | null; id?: string | null };
type Call = { id: string; type: string; function: { name: string; arguments: string } };

type Choice = {
  index: number;
  content: string | null;
  reasoning: string | null;
  refusal: string | null;
  details: Detail[];
  calls: Map<number, Call>;
  finish: string | null;
  logprobs: unknown;
};

export type ChunkError = NonNullable<ChatStreamChunk["error"]>;

export class ChunkAssembler {
  private readonly choices = new Map<number, Choice>();
  private head: { id: string; model: string; created: number; system_fingerprint: string | null; service_tier: string | null } | null = null;
  private usage: ChatResult["usage"];
  private failure: ChunkError | undefined;

  get error(): ChunkError | undefined {
    return this.failure;
  }

  push(chunk: ChatStreamChunk): void {
    this.head ??= {
      id: chunk.id,
      model: chunk.model,
      created: chunk.created,
      system_fingerprint: chunk.system_fingerprint ?? null,
      service_tier: chunk.service_tier ?? null,
    };
    if (chunk.error !== undefined) {
      this.failure = chunk.error;
    }
    if (chunk.usage !== undefined) {
      this.usage = chunk.usage;
    }
    for (const part of chunk.choices) {
      const choice = this.choiceOf(part.index);
      const delta = part.delta;
      if (delta.content) {
        choice.content = (choice.content ?? "") + delta.content;
      }
      if (delta.reasoning) {
        choice.reasoning = (choice.reasoning ?? "") + delta.reasoning;
      }
      if (delta.refusal) {
        choice.refusal = (choice.refusal ?? "") + delta.refusal;
      }
      for (const detail of (delta.reasoning_details ?? []) as Detail[]) {
        this.addDetail(choice, detail);
      }
      for (const call of delta.tool_calls ?? []) {
        const known = choice.calls.get(call.index) ?? { id: "", type: call.type ?? "function", function: { name: "", arguments: "" } };
        known.id = call.id ?? known.id;
        known.function.name += call.function?.name ?? "";
        known.function.arguments += call.function?.arguments ?? "";
        choice.calls.set(call.index, known);
      }
      if (part.finish_reason !== null && part.finish_reason !== undefined) {
        choice.finish = part.finish_reason;
      }
      if (part.logprobs !== undefined) {
        choice.logprobs = part.logprobs;
      }
    }
  }

  /** The `ChatResult` of what arrived. */
  end(): ChatResult {
    const head = this.head ?? { id: "", model: "", created: 0, system_fingerprint: null, service_tier: null };
    const choices = [...this.choices.values()]
      .sort((a, b) => a.index - b.index)
      .map((choice) => {
        const message: Record<string, unknown> = { role: "assistant", content: choice.content };
        if (choice.reasoning !== null) {
          message.reasoning = choice.reasoning;
        }
        if (choice.refusal !== null) {
          message.refusal = choice.refusal;
        }
        if (choice.details.length > 0) {
          message.reasoning_details = choice.details;
        }
        if (choice.calls.size > 0) {
          message.tool_calls = [...choice.calls.entries()].sort(([a], [b]) => a - b).map(([, call]) => call);
        }
        return {
          index: choice.index,
          finish_reason: choice.finish ?? "stop",
          message,
          ...(choice.logprobs === undefined ? {} : { logprobs: choice.logprobs }),
        };
      });
    return {
      id: head.id,
      object: "chat.completion",
      created: head.created,
      model: head.model,
      system_fingerprint: head.system_fingerprint,
      service_tier: head.service_tier,
      choices,
      ...(this.usage === undefined ? {} : { usage: this.usage }),
    } as ChatResult;
  }

  private choiceOf(index: number): Choice {
    let choice = this.choices.get(index);
    if (choice === undefined) {
      choice = { index, content: null, reasoning: null, refusal: null, details: [], calls: new Map(), finish: null, logprobs: undefined };
      this.choices.set(index, choice);
    }
    return choice;
  }

  private addDetail(choice: Choice, detail: Detail): void {
    const known = choice.details.find((entry) => entry.type === detail.type && entry.index === detail.index && detail.index !== undefined);
    if (known === undefined) {
      choice.details.push({ ...detail });
      return;
    }
    if (detail.type === ReasoningDetailType.Text) {
      known.text = (known.text ?? "") + (detail.text ?? "");
      known.signature = detail.signature ?? known.signature;
    } else if (detail.type === ReasoningDetailType.Summary) {
      known.summary = (known.summary ?? "") + (detail.summary ?? "");
    } else if (detail.data !== undefined) {
      known.data = (known.data ?? "") + detail.data;
    }
    known.format = detail.format ?? known.format;
    known.id = detail.id ?? known.id;
  }
}

/** The chunks of one stream as the result they add up to. */
export function assembleChunks(chunks: readonly ChatStreamChunk[]): ChatResult {
  const assembler = new ChunkAssembler();
  for (const chunk of chunks) {
    assembler.push(chunk);
  }
  return assembler.end();
}
