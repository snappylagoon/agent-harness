
import { zApiErrorType, zChatStreamChunk } from "@agent-harness/openrouter";
import type { ChatRequest, ChatResult, ChatStreamChunk } from "@agent-harness/openrouter";
import type { z } from "zod";

export type { ChatRequest, ChatResult, ChatStreamChunk };

export const ChatStreamChunkSchema = zChatStreamChunk;

export type ApiErrorType = z.infer<typeof zApiErrorType>;

export const ChatFinishReason = {
  ToolCalls: "tool_calls",
  Stop: "stop",
  Length: "length",
  ContentFilter: "content_filter",
  Error: "error",
} as const;
export type ChatFinishReason = (typeof ChatFinishReason)[keyof typeof ChatFinishReason];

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

export const ChatRole = { System: "system", Developer: "developer", User: "user", Assistant: "assistant", Tool: "tool" } as const;
export const ChatPartType = {
  Text: "text",
  Image: "image_url",
  Audio: "input_audio",
  Video: "video_url",
  File: "file",
} as const;
export type ChatPartType = (typeof ChatPartType)[keyof typeof ChatPartType];

export const ReasoningDetailType = {
  Summary: "reasoning.summary",
  Encrypted: "reasoning.encrypted",
  Text: "reasoning.text",
} as const;


export type Result<T, E> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };

export function ok<T>(value: T): { readonly ok: true; readonly value: T } {
  return { ok: true, value };
}

export function fail<E>(error: E): { readonly ok: false; readonly error: E } {
  return { ok: false, error };
}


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

export type ConversionRefusal = {
  readonly field: string;
  readonly message: string;
  readonly code?: string;
};

export function refusalToChatError(refusal: ConversionRefusal): ChatError {
  return chatError({ status: 400, message: `${refusal.field}: ${refusal.message}`, error_type: ChatErrorType.InvalidRequest });
}


export type ConversionReport = {
  readonly dropped: { readonly field: string; readonly reason: string }[];
  readonly emulated: { readonly field: string; readonly as: string }[];
  readonly adjusted: { readonly field: string; readonly from: unknown; readonly to: unknown; readonly reason: string }[];
};

export function emptyReport(): ConversionReport {
  return { dropped: [], emulated: [], adjusted: [] };
}


export type ModelRef = {
  readonly provider: string;
  readonly id: string;
};

export interface IdSource {
  next(prefix: string): string;
}

export type ResolvedMedia = ReadonlyMap<string, { readonly mediaType: string; readonly base64: string }>;

export interface MediaResolver {
  resolve(urls: readonly string[]): Promise<ResolvedMedia>;
}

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
  readonly id: string;
  readonly created: number;
};


export const StructuredOutputs = { Native: "native", Tool: "tool", Prompt: "prompt", None: "none" } as const;
export type StructuredOutputs = (typeof StructuredOutputs)[keyof typeof StructuredOutputs];

export type ConverterCapabilities = {
  readonly supportedParameters: ReadonlySet<string>;
  readonly detail: {
    readonly temperature?: { readonly min: number; readonly max: number };
    readonly reasoning?: { readonly efforts?: ReadonlySet<string>; readonly budget: boolean; readonly canDisable: boolean; readonly alwaysOn: boolean };
    readonly structuredOutputs?: StructuredOutputs;
    readonly toolChoice?: ReadonlySet<"auto" | "none" | "required" | "named">;
    readonly cache?: { readonly explicitPointsMax: number; readonly ttls: ReadonlySet<string>; readonly minTokens?: number };
    readonly inputParts?: ReadonlySet<ChatPartType>;
    readonly serviceTiers?: ReadonlySet<string>;
    readonly maxStop?: number;
  };
};


export interface StreamTranslator<Ev> {
  push(event: Ev): ChatStreamChunk[];
  end(): ChatStreamChunk[];
}

export interface ProviderConverter<Req, Res, Ev, Err> {
  readonly id: string;

  capabilities(model: ModelRef): ConverterCapabilities;

  toProviderRequest(
    req: ChatRequest,
    ctx: RequestContext,
  ): Result<{ readonly body: Req; readonly headers?: Record<string, string>; readonly report: ConversionReport }, ConversionRefusal>;

  fromProviderResponse(res: Res, ctx: ResponseContext): Result<ChatResult, ChatError>;

  fromProviderStream(ctx: ResponseContext): StreamTranslator<Ev>;

  errorMap(error: Err): ChatError;
}
