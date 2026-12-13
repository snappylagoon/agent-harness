/**
 * Ollama failures to OpenRouter errors. An Ollama body is `{"error": "..."}`; the status says the rest: 404 is a model that
 * is not pulled, 429 and 5xx are worth another attempt, and a refusal that reads like a size limit is a context overflow.
 */

import { AiErrorCode } from "../../ErrorCodes";
import { isContextOverflow } from "../../bindings/Errors";
import { ChatErrorType, chatError } from "../Converter";
import type { ApiErrorType, ChatError } from "../Converter";
import { ollamaRecord } from "./OllamaWire";
import type { OllamaFailure } from "./OllamaWire";

const SERVER_TYPES: Readonly<Record<number, ApiErrorType>> = {
  503: ChatErrorType.ProviderUnavailable,
  504: ChatErrorType.Timeout,
};

const CLIENT_TYPES: Readonly<Record<number, ApiErrorType>> = {
  401: ChatErrorType.Authentication,
  403: ChatErrorType.PermissionDenied,
  408: ChatErrorType.Timeout,
  413: ChatErrorType.PayloadTooLarge,
  422: ChatErrorType.Unprocessable,
};

/** The text of an Ollama error body: its `error`, or the body itself when it is not JSON. */
export function ollamaErrorDetail(text: string): string {
  try {
    const parsed: unknown = JSON.parse(text);
    const error = ollamaRecord(parsed)["error"];
    return String(error ?? text);
  } catch {
    return text;
  }
}

export function ollamaErrorMap(failure: OllamaFailure): ChatError {
  const detail = ollamaErrorDetail(failure.text);
  const status = failure.status;
  if (status === 404) {
    return chatError({
      status,
      message: `${detail}; run \`ollama pull ${failure.modelId}\``,
      error_type: ChatErrorType.NotFound,
      provider_code: AiErrorCode.ModelNotPulled,
    });
  }
  if (status === 429) {
    return chatError({ status, message: detail, error_type: ChatErrorType.RateLimitExceeded, provider_code: "http_429", retryable: true });
  }
  if (status >= 500) {
    return chatError({ status, message: detail, error_type: SERVER_TYPES[status] ?? ChatErrorType.Server, provider_code: `http_${status}`, retryable: true });
  }
  if (isContextOverflow(detail)) {
    return chatError({ status: 400, message: detail, error_type: ChatErrorType.ContextLengthExceeded, provider_code: AiErrorCode.ContextOverflow });
  }
  return chatError({ status, message: detail, error_type: CLIENT_TYPES[status] ?? ChatErrorType.InvalidRequest, provider_code: `http_${status}` });
}
