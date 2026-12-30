import { toHarnessStream } from "@snappylagoon/ai/adapters/harness";
import type { AiFailure, AiProvider, TokenUsage } from "@snappylagoon/ai/contracts";
import { stream } from "@snappylagoon/ai/generation";
import { createOpenAiCompatibleProvider } from "@snappylagoon/ai/providers/openai-compatible";
import type { OpenAiCompatibleOptions } from "@snappylagoon/ai/providers/openai-compatible";

import { AiErrorCode } from "../../ErrorCodes";
import type { AiCallError } from "../../Errors";
import { BINDING_SHAPE_CHAT } from "../../Execution";
import type { ChatRoute, ChatStreamItem, IAiBinding } from "../../Execution";
import { callErrorOfChat } from "../../converters/Boundary";
import { ChunkAssembler } from "../../converters/ChunkAssembler";
import { ChatErrorType, ChatStreamChunkSchema, chatError, emptyReport } from "../../converters/Converter";
import type { ChatRequest, ChatResult } from "../../converters/Converter";
import { requestError } from "../Errors";
import { toSharedAiRequest } from "./Request";

export interface SharedAiBindingOptions {
  readonly provider: AiProvider;
  readonly nextId: () => string;
  readonly nowSeconds: () => number;
  /** Explicit observer required by the shared bridge for non-USD costs. */
  readonly onUsage?: (usage: TokenUsage) => void;
}
const failures = {
  invalid_request: [400, ChatErrorType.InvalidRequest], unsupported: [400, ChatErrorType.InvalidRequest],
  authentication: [401, ChatErrorType.Authentication], rate_limit: [429, ChatErrorType.RateLimitExceeded],
  unavailable: [503, ChatErrorType.ProviderUnavailable], provider: [502, ChatErrorType.Server],
  protocol: [502, ChatErrorType.Unmapped], structured_output: [422, ChatErrorType.Unprocessable],
} as const;

export function sharedAiError(failure: AiFailure): AiCallError {
  // Match the existing HTTP binding's cancellation code and nonretryable request error.
  if (failure.code === "cancelled") return requestError(AiErrorCode.Canceled, failure.message);
  const [status, errorType] = failures[failure.code];
  return callErrorOfChat(chatError({ status: failure.status ?? status, error_type: errorType,
    message: failure.message, retryable: failure.retryable,
    ...(failure.code === "protocol" ? { provider_code: AiErrorCode.StreamError } : {}),
  }));
}

/** Opt-in adapter. Existing provider selection and bindings are unchanged. */
export class SharedAiBinding implements IAiBinding {
  readonly shape = BINDING_SHAPE_CHAT;
  constructor(private readonly options: SharedAiBindingOptions) {}

  async *stream(request: ChatRequest, route: ChatRoute, signal?: AbortSignal): AsyncGenerator<ChatStreamItem> {
    if (signal?.aborted) { yield requestError(AiErrorCode.Canceled, "shared AI call canceled"); return; }
    if (route.model.provider !== this.options.provider.id) {
      yield requestError(AiErrorCode.InvalidRequest, "shared AI provider differs from the resolved route"); return;
    }
    const converted = toSharedAiRequest(request, route.model);
    if (!converted.ok) { yield requestError(AiErrorCode.UnsupportedSetting, `${converted.error.field}: ${converted.error.message}`); return; }
    route.onReport?.(emptyReport());
    // Harness owns retry policy. This adapter makes one shared-runtime attempt.
    const events = stream(this.options.provider, converted.value, { signal, retry: { maxAttempts: 1 } });
    for await (const item of toHarnessStream(events, { id: this.options.nextId(), created: this.options.nowSeconds(),
      model: route.model.id, mapError: sharedAiError, ...(this.options.onUsage === undefined ? {} : { onUsage: this.options.onUsage }) })) {
      if (!("chunk" in item)) { yield item; return; }
      const checked = ChatStreamChunkSchema.safeParse(item.chunk);
      if (!checked.success) { yield requestError(AiErrorCode.StreamError, "shared AI returned an invalid OpenRouter chunk"); return; }
      yield { chunk: checked.data };
    }
  }

  async generate(request: ChatRequest, route: ChatRoute, signal?: AbortSignal): Promise<ChatResult | AiCallError> {
    const assembler = new ChunkAssembler();
    for await (const item of this.stream(request, route, signal)) {
      if (!("chunk" in item)) return item;
      assembler.push(item.chunk);
    }
    return assembler.end();
  }
}

/** Composition explicitly injects fetch, headers, IDs and clock; no I/O on import. */
export function createSharedOpenAiBinding(options: OpenAiCompatibleOptions & Omit<SharedAiBindingOptions, "provider">): SharedAiBinding {
  return new SharedAiBinding({ ...options, provider: createOpenAiCompatibleProvider(options) });
}
