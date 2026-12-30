import { toHarnessStream } from "@snappylagoon/ai/adapters/harness";
import type { AiFailure, AiProvider, GenerationRequest, TokenUsage } from "@snappylagoon/ai/contracts";
import { stream } from "@snappylagoon/ai/generation";
import { mergeUsage } from "@snappylagoon/ai/usage";
import { createOpenAiCompatibleProvider } from "@snappylagoon/ai/providers/openai-compatible";
import type { OpenAiCompatibleOptions } from "@snappylagoon/ai/providers/openai-compatible";

import { AiErrorCode } from "../../ErrorCodes";
import { AiCallErrorKind } from "../../Errors";
import type { AiCallError } from "../../Errors";
import { BINDING_SHAPE_CHAT } from "../../Execution";
import type { ChatBindingResult, ChatRoute, ChatStreamItem, IAiBinding } from "../../Execution";
import { ChunkAssembler } from "../../converters/ChunkAssembler";
import { ChatStreamChunkSchema, emptyReport } from "../../converters/Converter";
import type { ChatRequest } from "../../converters/Converter";
import { requestError } from "../Errors";
import { toSharedAiRequest } from "./Request";
import { sharedAiError } from "./Errors";
export { sharedAiError } from "./Errors";
import { createReadGuard, DEFAULT_READ_TIMEOUT, httpCallError } from "../http/HttpCall";
import type { HttpReadGuard } from "../http/HttpCall";
import { openAiCall } from "./OpenAiCall";
import { DEFAULT_ATTEMPTS, trimBase } from "../http/HttpBinding";
import { systemClock } from "../../Clock";
import type { Clock } from "../../Clock";
import { aiCallError } from "../../generation/Result";
import { streamWithRetry } from "../Retry";
import { sharedAiPartial } from "./Partial";

export interface SharedAiBindingOptions {
  readonly provider: AiProvider;
  /** Seconds of server silence, matching the existing HTTP binding. */
  readonly readTimeout?: number;
  readonly attempts?: number;
  readonly clock?: Clock;
  readonly nextId: () => string;
  readonly nowSeconds: () => number;
  /** Explicit observer required by the shared bridge for non-USD costs. */
  readonly onUsage?: (usage: TokenUsage) => void;
}
type SharedAiCall = {
  readonly provider: AiProvider;
  readonly mapError: (failure: AiFailure) => AiCallError;
  readonly providerStopReason?: () => string | undefined;
  readonly retryAfterMs?: () => number | undefined;
};

function callerCanceled(): AiCallError {
  return aiCallError({ kind: AiCallErrorKind.Canceled, code: AiErrorCode.Canceled, message: "shared AI call canceled", retryable: false });
}

/** Opt-in adapter. Existing provider selection and bindings are unchanged. */
export class SharedAiBinding implements IAiBinding {
  readonly shape = BINDING_SHAPE_CHAT;
  constructor(private readonly options: SharedAiBindingOptions) {
    const timeout = options.readTimeout ?? DEFAULT_READ_TIMEOUT;
    if (!Number.isFinite(timeout) || timeout < 0) throw new RangeError("Invalid shared AI read timeout");
    const attempts = options.attempts ?? DEFAULT_ATTEMPTS;
    if (!Number.isSafeInteger(attempts) || attempts < 1) throw new RangeError("Invalid shared AI attempt count");
  }

  protected openCall(_guard: HttpReadGuard): SharedAiCall {
    return { provider: this.options.provider, mapError: sharedAiError };
  }

  protected transportError(error: unknown): AiCallError {
    return httpCallError(error, "Shared AI", this.options.provider.id);
  }

  async *stream(request: ChatRequest, route: ChatRoute, signal?: AbortSignal): AsyncGenerator<ChatStreamItem> {
    if (signal?.aborted) { yield callerCanceled(); return; }
    if (route.model.provider !== this.options.provider.id) {
      yield requestError(AiErrorCode.InvalidRequest, "shared AI provider differs from the resolved route"); return;
    }
    const converted = toSharedAiRequest(request, route.model);
    if (!converted.ok) { yield requestError(AiErrorCode.UnsupportedSetting, `${converted.error.field}: ${converted.error.message}`); return; }
    route.onReport?.(emptyReport());
    const assembled = new ChunkAssembler();
    let usageSnapshot: TokenUsage | undefined;
    let observedUsage = false;
    const onUsage = this.options.onUsage === undefined ? undefined : (usage: TokenUsage): void => {
      observedUsage = true;
      this.options.onUsage?.(usage);
    };
    const items = streamWithRetry(() => this.streamOnce(converted.value, route, signal, onUsage), {
      clock: this.options.clock ?? systemClock, attempts: this.options.attempts ?? DEFAULT_ATTEMPTS,
      signal, hasOutput: () => observedUsage,
    });
    for await (const item of items) {
      if (!("chunk" in item)) {
        yield aiCallError({ ...item, partial: item.partial ?? sharedAiPartial(assembled.end()),
          ...(usageSnapshot === undefined ? {} : { usageSnapshot }) });
        return;
      }
      if (item.usageSnapshot !== undefined) usageSnapshot = mergeUsage(usageSnapshot, item.usageSnapshot);
      assembled.push(item.chunk);
      yield item;
    }
  }

  private async *streamOnce(request: GenerationRequest, route: ChatRoute, signal?: AbortSignal, onUsage?: (usage: TokenUsage) => void): AsyncGenerator<ChatStreamItem> {
    const guard = createReadGuard((this.options.readTimeout ?? DEFAULT_READ_TIMEOUT) * 1000, signal);
    let close: (() => Promise<unknown>) | undefined;
    try {
      const call = this.openCall(guard);
      // The existing Harness retry owner invokes exactly one shared-runtime attempt.
      const events = stream(call.provider, request, { signal: guard.signal, retry: { maxAttempts: 1 } });
      const pieces = toHarnessStream(events, { id: this.options.nextId(), created: this.options.nowSeconds(),
        model: route.model.id, mapError: failure => signal?.aborted
          ? callerCanceled()
          : guard.signal.aborted ? this.transportError(guard.signal.reason) : call.mapError(failure),
        ...(onUsage === undefined ? {} : { onUsage }) });
      close = () => pieces.return(undefined);
      while (true) {
        guard.arm();
        const next = await pieces.next();
        if (next.done) return;
        const item = next.value;
        const providerStopReason = call.providerStopReason?.();
        const retryAfterMs = call.retryAfterMs?.();
        const facts = { ...(providerStopReason === undefined ? {} : { providerStopReason }), ...(retryAfterMs === undefined ? {} : { retryAfterMs }) };
        if (!("chunk" in item)) {
          yield aiCallError({ ...item, ...facts });
          return;
        }
        // Retain the public envelope before parsing the legacy OpenRouter projection.
        const usageSnapshot = item.usage;
        const checked = ChatStreamChunkSchema.safeParse(item.chunk);
        if (!checked.success) { yield aiCallError({ ...requestError(AiErrorCode.StreamError, "shared AI returned an invalid OpenRouter chunk"), ...facts, ...(usageSnapshot === undefined ? {} : { usageSnapshot }) }); return; }
        yield { chunk: checked.data, ...(usageSnapshot === undefined ? {} : { usageSnapshot }), ...(providerStopReason === undefined ? {} : { providerStop: providerStopReason }) };
      }
    } finally {
      // Abort before requesting return, so a blocked provider cannot hold cleanup open.
      guard.release();
      await close?.();
    }
  }

  async generate(request: ChatRequest, route: ChatRoute, signal?: AbortSignal): Promise<ChatBindingResult | AiCallError> {
    const assembler = new ChunkAssembler();
    let usageSnapshot: TokenUsage | undefined;
    let providerStopReason: string | undefined;
    for await (const item of this.stream(request, route, signal)) {
      if (!("chunk" in item)) return item;
      if (item.usageSnapshot !== undefined) usageSnapshot = mergeUsage(usageSnapshot, item.usageSnapshot);
      providerStopReason = item.providerStop ?? providerStopReason;
      assembler.push(item.chunk);
    }
    return { ...assembler.end(), ...(usageSnapshot === undefined ? {} : { usageSnapshot }),
      ...(providerStopReason === undefined ? {} : { providerStopReason }) };
  }
}

type SharedOpenAiOptions = OpenAiCompatibleOptions & Omit<SharedAiBindingOptions, "provider">;

class SharedOpenAiBinding extends SharedAiBinding {
  constructor(private readonly transportOptions: SharedOpenAiOptions) {
    super({ ...transportOptions, provider: createOpenAiCompatibleProvider(transportOptions) });
  }
  protected override openCall(guard: HttpReadGuard): SharedAiCall {
    return openAiCall(this.transportOptions, guard, this.transportOptions.clock ?? systemClock);
  }
  protected override transportError(error: unknown): AiCallError {
    return httpCallError(error, "OpenAI", trimBase(this.transportOptions.baseUrl));
  }
}

/** Composition explicitly injects fetch, headers, IDs and clock; no I/O on import. */
export function createSharedOpenAiBinding(options: SharedOpenAiOptions): SharedAiBinding {
  return new SharedOpenAiBinding(options);
}
