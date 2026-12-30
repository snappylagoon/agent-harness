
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

export function callErrorOfChat(error: ChatError): AiCallError {
  const body = error.body.error;
  return callErrorOf({ message: body.message, httpStatus: error.status, errorType: body.metadata.error_type, providerCode: body.metadata.provider_code, retryable: error.retryable });
}

export function callErrorOfChunk(error: NonNullable<ChatStreamChunk["error"]>): AiCallError {
  return callErrorOf({ message: error.message, httpStatus: error.code, errorType: error.metadata?.error_type, providerCode: error.metadata?.provider_code, retryable: retryableStatus(error.code) });
}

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
type ToolCallDelta = NonNullable<ChatStreamChunk["choices"][number]["delta"]["tool_calls"]>[number];
type ToolCallState = { toolUseId: string | null; name: string | null; pendingArguments: string[]; index: number | null };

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
  private readonly toolCalls = new Map<number, ToolCallState>();

  chunk(chunk: ChatStreamChunk, providerStop?: string): AiDelta[] | AiCallError {
    if (chunk.error !== undefined) {
      return callErrorOfChunk(chunk.error);
    }
    const deltas: AiDelta[] = [];
    for (const choice of chunk.choices) {
      const delta = choice.delta;
      if (delta.reasoning_details !== undefined && delta.reasoning_details.length > 0) {
        for (const detail of delta.reasoning_details) {
          const text = "text" in detail && typeof detail.text === "string" ? detail.text : "";
          const signature = "signature" in detail && typeof detail.signature === "string" ? detail.signature : null;
          const redactedData = "data" in detail && typeof detail.data === "string" ? detail.data : null;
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
        this.toolCall(call, deltas);
      }
      if (choice.finish_reason !== null && choice.finish_reason !== undefined) {
        if ([...this.toolCalls.values()].some((call) => call.index === null)) {
          return aiCallError({
            kind: AiCallErrorKind.Request,
            code: AiErrorCode.StreamError,
            message: "the model stream ended with a tool call missing its id or name",
            retryable: false,
          });
        }
        this.close(deltas);
        this.closeToolCalls(deltas);
        this.toolCalls.clear();
        deltas.push(AiMessageStopSchema.parse({ stopReason: stopReasonOf(choice.finish_reason, providerStop),
          ...(providerStop === undefined ? {} : { providerStopReason: providerStop }) }));
      }
    }
    if (chunk.usage !== undefined) {
      deltas.push(AiUsageFrameSchema.parse({ usage: usageFromChat(chunk.usage) }));
    }
    return deltas;
  }

  private toolCall(call: ToolCallDelta, deltas: AiDelta[]): void {
    let state = this.toolCalls.get(call.index);
    if (state === undefined) {
      state = { toolUseId: null, name: null, pendingArguments: [], index: null };
      this.toolCalls.set(call.index, state);
    }
    if (call.id !== undefined && call.id !== "") state.toolUseId = call.id;
    const name = call.function?.name;
    if (name !== undefined && name !== "") state.name = name;
    const partialJson = call.function?.arguments;
    if (state.index === null) {
      if (partialJson !== undefined) state.pendingArguments.push(partialJson);
      if (state.toolUseId === null || state.name === null) return;
      this.close(deltas);
      state.index = this.take();
      deltas.push(AiToolUseStartSchema.parse({ index: state.index, toolUseId: state.toolUseId, name: state.name }));
      for (const buffered of state.pendingArguments) {
        deltas.push(AiToolUseInputDeltaSchema.parse({ index: state.index, partialJson: buffered }));
      }
      state.pendingArguments = [];
      return;
    }
    if (partialJson !== undefined) {
      deltas.push(AiToolUseInputDeltaSchema.parse({ index: state.index, partialJson }));
    }
  }

  private closeToolCalls(deltas: AiDelta[]): void {
    for (const call of this.toolCalls.values()) {
      if (call.index !== null) {
        deltas.push(AiContentStopSchema.parse({ index: call.index }));
      }
    }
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
