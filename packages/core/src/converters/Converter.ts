/**
 * The provider converter contract: every provider is a pure converter to and from the OpenRouter chat shape
 * (`ChatRequest`, `ChatResult`, `ChatStreamChunk`). Converters do no I/O, read no clock and draw no random number: ids
 * come in through `IdSource`, media bytes through `ResolvedMedia`. Transport, signing and retry stay in the bindings.
 *
 * OpenRouter-shaped objects keep snake_case in TypeScript (AGENTS.md, naming rule).
 */

import { zApiErrorType, zChatStreamChunk } from "@agent-harness/openrouter";
import type { ChatRequest, ChatResult, ChatStreamChunk } from "@agent-harness/openrouter";
import type { z } from "zod";

export type { ChatRequest, ChatResult, ChatStreamChunk };

/** The validator of one stream chunk (the generated schema; there is no second definition). */
export const ChatStreamChunkSchema = zChatStreamChunk;

/** What the generated spec calls `ApiErrorType`: its stable error kinds. */
export type ApiErrorType = z.infer<typeof zApiErrorType>;

/** The finish reasons of a chat choice, spelled once. */
export const ChatFinishReason = {
  ToolCalls: "tool_calls",
  Stop: "stop",
  Length: "length",
  ContentFilter: "content_filter",
  Error: "error",
} as const;
export type ChatFinishReason = (typeof ChatFinishReason)[keyof typeof ChatFinishReason];

/** The error kinds a converter produces, spelled once (a subset of the spec's `ApiErrorType`). */
export const ChatErrorType = {
  ContextLengthExceeded: "context_length_exceeded",
  MaxTokensExceeded: "max_tokens_exceeded",
  Authentication: "authentication",
  PermissionDenied: "permission_denied",
  PaymentRequired: "payment_required",
  RateLimitExceeded: "rate_limit_exceeded",
  ProviderOverloaded: "provider_overloaded",
  ProviderUnavailable: "provider_unavailable",
  InvalidRequest: "invalid_request",
  InvalidPrompt: "invalid_prompt",
  NotFound: "not_found",
  PayloadTooLarge: "payload_too_large",
  Unprocessable: "unprocessable",
  ContentPolicyViolation: "content_policy_violation",
  Refusal: "refusal",
  Server: "server",
  Timeout: "timeout",
  Unmapped: "unmapped",
} as const satisfies Record<string, ApiErrorType>;
export type ChatErrorType = (typeof ChatErrorType)[keyof typeof ChatErrorType];

/** The role and part types of the chat shape, spelled once. */
export const ChatRole = { System: "system", Developer: "developer", User: "user", Assistant: "assistant", Tool: "tool" } as const;
export const ChatPartType = {
  Text: "text",
  Image: "image_url",
  Audio: "input_audio",
  Video: "video_url",
  File: "file",
} as const;
export type ChatPartType = (typeof ChatPartType)[keyof typeof ChatPartType];

/** The `reasoning_details` types of the chat shape, spelled once. */
export const ReasoningDetailType = {
  Summary: "reasoning.summary",
  Encrypted: "reasoning.encrypted",
  Text: "reasoning.text",
} as const;

// -- results ------------------------------------------------------------------------------------------------------

export type Result<T, E> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };

export function ok<T>(value: T): { readonly ok: true; readonly value: T } {
  return { ok: true, value };
}

export function fail<E>(error: E): { readonly ok: false; readonly error: E } {
  return { ok: false, error };
}

// -- errors -------------------------------------------------------------------------------------------------------

/** An OpenRouter error: the HTTP status, the body, and whether another attempt can help. */
export type ChatError = {
  readonly status: number;
  readonly body: {
    readonly error: {
      readonly code: number;
      readonly message: string;
      readonly metadata: { readonly error_type: ApiErrorType; readonly provider_code?: string };
    };
  };
  readonly retryable: boolean;
};

/** A `ChatError` from its parts; the body's `code` is the status. */
export function chatError(fields: {
  readonly status: number;
  readonly message: string;
  readonly error_type: ApiErrorType;
  readonly provider_code?: string;
  readonly retryable?: boolean;
}): ChatError {
  const metadata = fields.provider_code === undefined ? { error_type: fields.error_type } : { error_type: fields.error_type, provider_code: fields.provider_code };
  return { status: fields.status, body: { error: { code: fields.status, message: fields.message, metadata } }, retryable: fields.retryable ?? false };
}

/** A request a converter will not send: before any network call, naming the field. */
export type ConversionRefusal = {
  readonly field: string;
  readonly message: string;
  /** The harness error code a binding reports it under (`AiErrorCode`); the wire says `invalid_request` either way. */
  readonly code?: string;
};

/** The refusal as the 400 error a client sees: `invalid_request`, the field in the message. */
export function refusalToChatError(refusal: ConversionRefusal): ChatError {
  return chatError({ status: 400, message: `${refusal.field}: ${refusal.message}`, error_type: ChatErrorType.InvalidRequest });
}

// -- the report ---------------------------------------------------------------------------------------------------

/** What a conversion did to the request beyond a 1:1 mapping. A harness extension: it is not on the wire `ChatResult`. */
export type ConversionReport = {
  readonly dropped: { readonly field: string; readonly reason: string }[];
  readonly emulated: { readonly field: string; readonly as: string }[];
  readonly adjusted: { readonly field: string; readonly from: unknown; readonly to: unknown; readonly reason: string }[];
};

export function emptyReport(): ConversionReport {
  return { dropped: [], emulated: [], adjusted: [] };
}

// -- ports and context --------------------------------------------------------------------------------------------

/** The model a converter talks to: the provider's own id, never the harness-level one. */
export type ModelRef = {
  readonly provider: string;
  readonly id: string;
};

/** Injected ids: the converter never draws a random number. */
export interface IdSource {
  next(prefix: string): string;
}

/** A media file fetched and inlined by the transport, keyed by the url the request named. */
export type ResolvedMedia = ReadonlyMap<string, { readonly mediaType: string; readonly base64: string }>;

/** The port that fetches what a provider cannot take by url (size and SSRF limits are its business). Async: a converter never calls it. */
export interface MediaResolver {
  resolve(urls: readonly string[]): Promise<ResolvedMedia>;
}

/** Every url (or data URI) of a media part in a request, in order: what a transport asks its `MediaResolver` for. */
export function chatMediaUrls(req: ChatRequest): string[] {
  const urls: string[] = [];
  for (const message of req.messages) {
    const content = "content" in message ? message.content : undefined;
    if (!Array.isArray(content)) {
      continue;
    }
    for (const part of content) {
      if (part.type === ChatPartType.Image) {
        urls.push((part as { image_url: { url: string } }).image_url.url);
      } else if (part.type === ChatPartType.Video) {
        urls.push((part as { video_url: { url: string } }).video_url.url);
      }
    }
  }
  return urls;
}

export type RequestContext = {
  readonly model: ModelRef;
  readonly policy: { readonly requireParameters: boolean };
  readonly media: ResolvedMedia;
  readonly ids: IdSource;
  readonly cachedContent?: string;
};

export type ResponseContext = {
  readonly model: ModelRef;
  readonly ids: IdSource;
  /** The id and creation time of the `ChatResult` / chunks: injected, never read from a clock. */
  readonly id: string;
  readonly created: number;
};

// -- capabilities -------------------------------------------------------------------------------------------------

/** The structured-output support of a model, best to worst. */
export const StructuredOutputs = { Native: "native", Tool: "tool", Prompt: "prompt", None: "none" } as const;
export type StructuredOutputs = (typeof StructuredOutputs)[keyof typeof StructuredOutputs];

/**
 * What a converter passes for a model. `supportedParameters` is OpenRouter's own `Parameter` enum and is what `models.list`
 * publishes; `detail` is finer (values and ranges). What is advertised equals what the converter really passes.
 */
export type ConverterCapabilities = {
  readonly supportedParameters: ReadonlySet<string>;
  readonly detail: {
    readonly temperature?: { readonly min: number; readonly max: number };
    /** `efforts` absent: any effort is honoured when `reasoning` is supported. */
    readonly reasoning?: { readonly efforts?: ReadonlySet<string>; readonly budget: boolean; readonly canDisable: boolean; readonly alwaysOn: boolean };
    readonly structuredOutputs?: StructuredOutputs;
    readonly toolChoice?: ReadonlySet<"auto" | "none" | "required" | "named">;
    readonly cache?: { readonly explicitPointsMax: number; readonly ttls: ReadonlySet<string>; readonly minTokens?: number };
    /** The content part types the model reads; `text` is always readable. */
    readonly inputParts?: ReadonlySet<ChatPartType>;
    readonly serviceTiers?: ReadonlySet<string>;
    readonly maxStop?: number;
  };
};

// -- the interface ------------------------------------------------------------------------------------------------

/** A stateful per-call translator: push provider events, get zero or more chunks; `end()` flushes the final usage and finish chunks. */
export interface StreamTranslator<Ev> {
  push(event: Ev): ChatStreamChunk[];
  end(): ChatStreamChunk[];
}

export interface ProviderConverter<Req, Res, Ev, Err> {
  readonly id: string;

  /** Pure: derived from the model and its catalogue entry. */
  capabilities(model: ModelRef): ConverterCapabilities;

  /** `ChatRequest` to the provider's request. Never throws for user input: a refusal is a value. */
  toProviderRequest(
    req: ChatRequest,
    ctx: RequestContext,
  ): Result<{ readonly body: Req; readonly headers?: Record<string, string>; readonly report: ConversionReport }, ConversionRefusal>;

  /** The provider's non-stream answer to a `ChatResult`. */
  fromProviderResponse(res: Res, ctx: ResponseContext): Result<ChatResult, ChatError>;

  fromProviderStream(ctx: ResponseContext): StreamTranslator<Ev>;

  /** Any provider failure (HTTP status and body, SDK exception, in-stream error event) to an OpenRouter error. */
  errorMap(error: Err): ChatError;
}
