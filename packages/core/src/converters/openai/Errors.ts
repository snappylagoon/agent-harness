/**
 * OpenAI errors (`{error:{message,type,param,code}}`) to OpenRouter errors. OpenRouter's own bodies already carry the kind in
 * `metadata.error_type`, and pass through as they are.
 */

import { ChatErrorType, chatError } from "../Converter";
import type { ApiErrorType, ChatError } from "../Converter";
import { openAiRecord } from "./OpenAiWire";
import type { OpenAiFailure } from "./OpenAiWire";

/** The error codes of OpenAI worth their own kind, spelled once. */
export const OpenAiCode = {
  ContextLengthExceeded: "context_length_exceeded",
  InsufficientQuota: "insufficient_quota",
  ServerIsOverloaded: "server_is_overloaded",
} as const;

const STATUS_PAYMENT_REQUIRED = 402;
const STATUS_OVERLOADED = 529;

const BY_STATUS: Readonly<Record<number, ApiErrorType>> = {
  401: ChatErrorType.Authentication,
  402: ChatErrorType.PaymentRequired,
  403: ChatErrorType.PermissionDenied,
  404: ChatErrorType.NotFound,
  408: ChatErrorType.Timeout,
  413: ChatErrorType.PayloadTooLarge,
  422: ChatErrorType.Unprocessable,
  429: ChatErrorType.RateLimitExceeded,
  503: ChatErrorType.ProviderUnavailable,
  504: ChatErrorType.Timeout,
};

export function openAiErrorMap(failure: OpenAiFailure): ChatError {
  const error = openAiRecord(openAiRecord(failure.body)["error"]);
  const metadata = openAiRecord(error["metadata"]);
  const message = typeof error["message"] === "string" ? error["message"] : typeof failure.body === "string" ? failure.body : `HTTP ${failure.status}`;
  if (typeof metadata["error_type"] === "string") {
    const status = typeof error["code"] === "number" ? error["code"] : failure.status;
    const providerCode = typeof metadata["provider_code"] === "string" ? metadata["provider_code"] : undefined;
    return chatError({
      status,
      message,
      error_type: metadata["error_type"] as ApiErrorType,
      ...(providerCode === undefined ? {} : { provider_code: providerCode }),
      retryable: status === 429 || status >= 500,
    });
  }
  const code = typeof error["code"] === "string" ? error["code"] : undefined;
  const withCode = code === undefined ? {} : { provider_code: code };
  if (code === OpenAiCode.ContextLengthExceeded) {
    return chatError({ status: 400, message, error_type: ChatErrorType.ContextLengthExceeded, ...withCode });
  }
  if (code === OpenAiCode.InsufficientQuota) {
    return chatError({ status: STATUS_PAYMENT_REQUIRED, message, error_type: ChatErrorType.PaymentRequired, ...withCode });
  }
  if (code === OpenAiCode.ServerIsOverloaded) {
    return chatError({ status: STATUS_OVERLOADED, message, error_type: ChatErrorType.ProviderOverloaded, retryable: true, ...withCode });
  }
  const retryable = failure.status === 429 || failure.status >= 500;
  const kind = BY_STATUS[failure.status] ?? (failure.status >= 500 ? ChatErrorType.Server : ChatErrorType.InvalidRequest);
  return chatError({ status: failure.status, message, error_type: kind, retryable, ...withCode });
}
