/**
 * The seam between the chat shape and the harness's call types, for a binding that is transport plus converter:
 * `ChunkDeltas` turns the converter's `ChatStreamChunk`s into the deltas the stream assembler reads (thinking and text each get a
 * block; a switch between them closes one and opens the next; each tool call is its own opened, filled and closed block;
 * signed and redacted reasoning keep their signature and bytes), and `callErrorOfChat` turns a converter's error into the
 * `AiCallError` the retry and recovery rules read.
 */

import { AiErrorCode } from "../ErrorCodes";
import { AiCallErrorKind } from "../Errors";
import type { AiCallError } from "../Errors";
import type { ChatStreamItem } from "../Execution";
import { AiStopReason, aiCallError } from "../generation/Result";
import {
  AiContentStopSchema,
  AiMessageStopSchema,
  AiReasoningDeltaSchema,
  AiTextDeltaSchema,
  AiToolUseInputDeltaSchema,
  AiToolUseStartSchema,
  AiUsageFrameSchema,
} from "../generation/Streaming";
import type { AiDelta } from "../generation/Streaming";
import { CONTEXT_WINDOW_STOP_REASONS } from "./Chat";
import { ChatErrorType, ChatFinishReason } from "./Converter";
import type { ChatError, ChatStreamChunk } from "./Converter";
import { usageFromChat } from "./Usage";
import { retryableStatus } from "./WireHelpers";

type ErrorFacts = {
  readonly message: string;
  readonly httpStatus: number;
  readonly errorType: string | undefined;
  readonly providerCode: string | undefined;
  readonly retryable: boolean;
};

/** The error as the retry and recovery rules read it, keeping the HTTP status and the chat shape's `error_type` it came with. */
function callErrorOf(facts: ErrorFacts): AiCallError {
  const code = facts.providerCode ?? facts.errorType ?? AiErrorCode.StreamError;
  const origin = { status: facts.httpStatus, ...(facts.errorType === undefined ? {} : { errorType: facts.errorType }) };
  if (facts.errorType === ChatErrorType.ContextLengthExceeded) {
    return aiCallError({ kind: AiCallErrorKind.Request, code: AiErrorCode.ContextOverflow, message: facts.message, retryable: false, ...origin });
  }
  if (facts.errorType === ChatErrorType.RateLimitExceeded && facts.retryable) {
    return aiCallError({ kind: AiCallErrorKind.Throttle, code, message: facts.message, retryable: true, ...origin });
  }
  return aiCallError({ kind: facts.retryable ? AiCallErrorKind.Transport : AiCallErrorKind.Request, code, message: facts.message, retryable: facts.retryable, ...origin });
}

/** A converter's `ChatError` as the `AiCallError` the client retries or surfaces: its own `retryable` decides. */
export function callErrorOfChat(error: ChatError): AiCallError {
  const body = error.body.error;
  return callErrorOf({ message: body.message, httpStatus: error.status, errorType: body.metadata.error_type, providerCode: body.metadata.provider_code, retryable: error.retryable });
}

/** The error a stream chunk carries (the chunk has no `retryable`: the status says it, as on the wire). */
export function callErrorOfChunk(error: NonNullable<ChatStreamChunk["error"]>): AiCallError {
  return callErrorOf({ message: error.message, httpStatus: error.code, errorType: error.metadata?.error_type, providerCode: error.metadata?.provider_code, retryable: retryableStatus(error.code) });
}

/** Whether a chunk says anything the deltas carry: a role-only opening chunk does not, and so does not count as the stream having begun (a failure after it is still retried). */
function carriesNothing(chunk: ChatStreamChunk): boolean {
  return (
    chunk.usage === undefined &&
    chunk.choices.every((choice) => {
      const delta = choice.delta;
      return (
        (choice.finish_reason === null || choice.finish_reason === undefined) &&
        !delta.content &&
        !delta.reasoning &&
        (delta.reasoning_details ?? []).length === 0 &&
        (delta.tool_calls ?? []).length === 0
      );
    })
  );
}

/**
 * The chunks of one provider frame as what a binding's stream yields: each chunk with what only the raw frame knows, and a chunk
 * that carries nothing is left out, and a chunk that carries an error as the `AiCallError` that ends the list (so the binding's retry sees it before anything is delivered).
 */
export function chatPieces(
  chunks: readonly ChatStreamChunk[],
  facts: { readonly providerStop?: string | undefined; readonly cacheWrite1hTokens?: number | null | undefined } = {},
): ChatStreamItem[] {
  const out: ChatStreamItem[] = [];
  for (const chunk of chunks) {
    if (chunk.error !== undefined) {
      out.push(callErrorOfChunk(chunk.error));
      return out;
    }
    if (carriesNothing(chunk)) {
      continue;
    }
    out.push({
      chunk,
      ...(facts.providerStop === undefined ? {} : { providerStop: facts.providerStop }),
      ...(facts.cacheWrite1hTokens === undefined || facts.cacheWrite1hTokens === null ? {} : { cacheWrite1hTokens: facts.cacheWrite1hTokens }),
    });
  }
  return out;
}

const BLOCK_REASONING = "reasoning";
const BLOCK_TEXT = "text";
const BLOCK_TOOL = "tool";

function stopReasonOf(finish: string, providerStop: string | undefined): AiStopReason {
  switch (finish) {
    case ChatFinishReason.Length:
      return providerStop !== undefined && CONTEXT_WINDOW_STOP_REASONS.has(providerStop) ? AiStopReason.ContextWindow : AiStopReason.MaxTokens;
    case ChatFinishReason.ToolCalls:
      return AiStopReason.ToolUse;
    case ChatFinishReason.ContentFilter:
      return AiStopReason.ContentFilter;
    default:
      return AiStopReason.EndTurn;
  }
}

export class ChunkDeltas {
  private next = 0;
  private open: { readonly kind: string; readonly index: number } | null = null;

  /** `providerStop` is the provider's own stop reason of the frame the chunk came from, when it has one: it tells a full window from a full output cap. */
  chunk(chunk: ChatStreamChunk, providerStop?: string): AiDelta[] | AiCallError {
    if (chunk.error !== undefined) {
      return callErrorOfChunk(chunk.error);
    }
    const deltas: AiDelta[] = [];
    for (const choice of chunk.choices) {
      const delta = choice.delta;
      if (delta.reasoning_details !== undefined && delta.reasoning_details.length > 0) {
        // the details say all of it (text, signature, redacted bytes): `reasoning` repeats their text
        for (const detail of delta.reasoning_details) {
          const text = "text" in detail && typeof detail.text === "string" ? detail.text : "";
          const signature = "signature" in detail && typeof detail.signature === "string" ? detail.signature : null;
          const redactedData = "data" in detail && typeof detail.data === "string" ? detail.data : null;
          // a detail is its own block by its `index`: Claude's redacted thinking is a block beside the signed one
          const kind = "index" in detail && typeof detail.index === "number" ? `${BLOCK_REASONING}:${detail.index}` : BLOCK_REASONING;
          deltas.push(AiReasoningDeltaSchema.parse({ index: this.block(kind, deltas), text, signature, redactedData }));
        }
      } else if (delta.reasoning) {
        deltas.push(AiReasoningDeltaSchema.parse({ index: this.block(BLOCK_REASONING, deltas), text: delta.reasoning }));
      }
      if (delta.content) {
        deltas.push(AiTextDeltaSchema.parse({ index: this.block(BLOCK_TEXT, deltas), text: delta.content }));
      }
      for (const call of delta.tool_calls ?? []) {
        // a call opens on its first chunk (id and name) and its argument fragments follow under the same `index`
        const kind = `${BLOCK_TOOL}:${call.index}`;
        const opening = this.open?.kind !== kind;
        const index = this.block(kind, deltas);
        if (opening) {
          deltas.push(AiToolUseStartSchema.parse({ index, toolUseId: call.id, name: call.function?.name }));
        }
        if (call.function?.arguments !== undefined) {
          deltas.push(AiToolUseInputDeltaSchema.parse({ index, partialJson: call.function.arguments }));
        }
      }
      if (choice.finish_reason !== null && choice.finish_reason !== undefined) {
        this.close(deltas);
        deltas.push(AiMessageStopSchema.parse({ stopReason: stopReasonOf(choice.finish_reason, providerStop) }));
      }
    }
    if (chunk.usage !== undefined) {
      deltas.push(AiUsageFrameSchema.parse({ usage: usageFromChat(chunk.usage) }));
    }
    return deltas;
  }

  private block(kind: string, deltas: AiDelta[]): number {
    if (this.open !== null && this.open.kind === kind) {
      return this.open.index;
    }
    this.close(deltas);
    this.open = { kind, index: this.take() };
    return this.open.index;
  }

  private close(deltas: AiDelta[]): void {
    if (this.open !== null) {
      deltas.push(AiContentStopSchema.parse({ index: this.open.index }));
      this.open = null;
    }
  }

  private take(): number {
    const index = this.next;
    this.next += 1;
    return index;
  }
}
