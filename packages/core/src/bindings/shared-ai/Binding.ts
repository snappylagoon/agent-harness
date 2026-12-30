import { toHarnessStream } from "@snappylagoon/ai/adapters/harness";
import type { AiFailure, AiProvider, TokenUsage } from "@snappylagoon/ai/contracts";
import { stream } from "@snappylagoon/ai/generation";
import { createOpenAiCompatibleProvider } from "@snappylagoon/ai/providers/openai-compatible";
import type { OpenAiCompatibleOptions } from "@snappylagoon/ai/providers/openai-compatible";

import { AiErrorCode } from "../../ErrorCodes";
import type { AiCallError } from "../../Errors";
import { BINDING_SHAPE_CHAT } from "../../Execution";
import type { ChatRoute, ChatStreamItem, IAiBinding } from "../../Execution";
import { ChunkAssembler } from "../../converters/ChunkAssembler";
import { ChatStreamChunkSchema, emptyReport } from "../../converters/Converter";
import type { ChatRequest, ChatResult } from "../../converters/Converter";
import { requestError } from "../Errors";
import { toSharedAiRequest } from "./Request";
import { sharedAiError } from "./Errors";
export { sharedAiError } from "./Errors";
import { createReadGuard, DEFAULT_READ_TIMEOUT, httpCallError } from "../http/HttpCall";
import type { HttpReadGuard } from "../http/HttpCall";
import { openAiCall } from "./OpenAiCall";
import { trimBase } from "../http/HttpBinding";

export interface SharedAiBindingOptions {
  readonly provider: AiProvider;
  /** Seconds of server silence, matching the existing HTTP binding. */
  readonly readTimeout?: number;
  readonly nextId: () => string;
  readonly nowSeconds: () => number;
  /** Explicit observer required by the shared bridge for non-USD costs. */
  readonly onUsage?: (usage: TokenUsage) => void;
}
type SharedAiCall = { readonly provider: AiProvider; readonly mapError: (failure: AiFailure) => AiCallError };

/** Opt-in adapter. Existing provider selection and bindings are unchanged. */
export class SharedAiBinding implements IAiBinding {
  readonly shape = BINDING_SHAPE_CHAT;
  constructor(private readonly options: SharedAiBindingOptions) {
    const timeout = options.readTimeout ?? DEFAULT_READ_TIMEOUT;
    if (!Number.isFinite(timeout) || timeout < 0) throw new RangeError("Invalid shared AI read timeout");
  }

  protected openCall(_guard: HttpReadGuard): SharedAiCall {
    return { provider: this.options.provider, mapError: sharedAiError };
  }

  protected transportError(error: unknown): AiCallError {
    return httpCallError(error, "Shared AI", this.options.provider.id);
  }

  async *stream(request: ChatRequest, route: ChatRoute, signal?: AbortSignal): AsyncGenerator<ChatStreamItem> {
    if (signal?.aborted) { yield requestError(AiErrorCode.Canceled, "shared AI call canceled"); return; }
    if (route.model.provider !== this.options.provider.id) {
      yield requestError(AiErrorCode.InvalidRequest, "shared AI provider differs from the resolved route"); return;
    }
    const converted = toSharedAiRequest(request, route.model);
    if (!converted.ok) { yield requestError(AiErrorCode.UnsupportedSetting, `${converted.error.field}: ${converted.error.message}`); return; }
    route.onReport?.(emptyReport());
    const guard = createReadGuard((this.options.readTimeout ?? DEFAULT_READ_TIMEOUT) * 1000, signal);
    let close: (() => Promise<unknown>) | undefined;
    try {
      const call = this.openCall(guard);
      // Harness owns retries. One request, one error projection and one cleanup owner.
      const events = stream(call.provider, converted.value, { signal: guard.signal, retry: { maxAttempts: 1 } });
      const pieces = toHarnessStream(events, { id: this.options.nextId(), created: this.options.nowSeconds(),
        model: route.model.id, mapError: failure => signal?.aborted
          ? requestError(AiErrorCode.Canceled, "shared AI call canceled")
          : guard.signal.aborted ? this.transportError(guard.signal.reason) : call.mapError(failure),
        ...(this.options.onUsage === undefined ? {} : { onUsage: this.options.onUsage }) });
      close = () => pieces.return(undefined);
      while (true) {
        guard.arm();
        const next = await pieces.next();
        if (next.done) return;
        const item = next.value;
        if (!("chunk" in item)) { yield item; return; }
        const checked = ChatStreamChunkSchema.safeParse(item.chunk);
        if (!checked.success) { yield requestError(AiErrorCode.StreamError, "shared AI returned an invalid OpenRouter chunk"); return; }
        yield { chunk: checked.data };
      }
    } finally {
      // Abort before requesting return, so a blocked provider cannot hold cleanup open.
      guard.release();
      await close?.();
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

type SharedOpenAiOptions = OpenAiCompatibleOptions & Omit<SharedAiBindingOptions, "provider">;

class SharedOpenAiBinding extends SharedAiBinding {
  constructor(private readonly transportOptions: SharedOpenAiOptions) {
    super({ ...transportOptions, provider: createOpenAiCompatibleProvider(transportOptions) });
  }
  protected override openCall(guard: HttpReadGuard): SharedAiCall {
    return openAiCall(this.transportOptions, guard);
  }
  protected override transportError(error: unknown): AiCallError {
    return httpCallError(error, "OpenAI", trimBase(this.transportOptions.baseUrl));
  }
}

/** Composition explicitly injects fetch, headers, IDs and clock; no I/O on import. */
export function createSharedOpenAiBinding(options: SharedOpenAiOptions): SharedAiBinding {
  return new SharedOpenAiBinding(options);
}
