// An Anthropic failure -> the OpenRouter error: status, `error_type`, the provider's own code, and whether another try can help.
import { ChatErrorType } from "../Converter";
import type { ApiErrorType, ChatError } from "../Converter";
import { OPENROUTER_STATUSES, asRecord, statusError } from "../WireHelpers";

/** What goes wrong at the wire: an HTTP status with its JSON body, or an `error` event from inside a stream (no status). */
export type AnthropicFailure = { readonly status?: number; readonly body?: unknown };

type Row = { readonly status: number; readonly errorType: ApiErrorType; readonly retryable?: boolean };

/** A 409 has no OpenRouter status of its own: it is a precondition that a retry can meet. */
const PRECONDITION_FAILED: ApiErrorType = "precondition_failed";

/** `error.type` -> OpenRouter status and `error_type`. */
const BY_TYPE: Readonly<Record<string, Row>> = {
  invalid_request_error: { status: 400, errorType: ChatErrorType.InvalidRequest },
  authentication_error: { status: 401, errorType: ChatErrorType.Authentication },
  billing_error: { status: 402, errorType: ChatErrorType.PaymentRequired },
  permission_error: { status: 403, errorType: ChatErrorType.PermissionDenied },
  not_found_error: { status: 404, errorType: ChatErrorType.NotFound },
  conflict_error: { status: 400, errorType: PRECONDITION_FAILED, retryable: true },
  request_too_large: { status: 413, errorType: ChatErrorType.PayloadTooLarge },
  rate_limit_error: { status: 429, errorType: ChatErrorType.RateLimitExceeded },
  api_error: { status: 500, errorType: ChatErrorType.Server },
  timeout_error: { status: 524, errorType: ChatErrorType.Timeout },
  overloaded_error: { status: 529, errorType: ChatErrorType.ProviderOverloaded },
};

/** The same, from the HTTP status alone, when the body names no type. */
const TYPE_OF_STATUS: Readonly<Record<number, string>> = {
  400: "invalid_request_error",
  401: "authentication_error",
  402: "billing_error",
  403: "permission_error",
  404: "not_found_error",
  409: "conflict_error",
  413: "request_too_large",
  429: "rate_limit_error",
  500: "api_error",
  504: "timeout_error",
  529: "overloaded_error",
};

/** A 400 says why in prose only; two of its causes have their own `error_type`. */
function refinedType(message: string, row: Row): ApiErrorType {
  if (row.errorType !== ChatErrorType.InvalidRequest) {
    return row.errorType;
  }
  if (/prompt is too long|exceed(s|ed)? the context window|context (window|length)/i.test(message)) {
    return ChatErrorType.ContextLengthExceeded;
  }
  if (/max_tokens/i.test(message) && /maximum|exceed|too large|greater than/i.test(message)) {
    return ChatErrorType.MaxTokensExceeded;
  }
  return row.errorType;
}

export function anthropicError(failure: AnthropicFailure): ChatError {
  const body = asRecord(failure.body);
  const inner = asRecord(body?.["error"]);
  const type = typeof inner?.["type"] === "string" ? inner["type"] : undefined;
  const requestId = typeof body?.["request_id"] === "string" ? body["request_id"] : undefined;
  const text = typeof inner?.["message"] === "string" ? inner["message"] : "the provider returned an error";
  const message = requestId === undefined ? text : `${text} (request_id: ${requestId})`;
  const key = type !== undefined && BY_TYPE[type] !== undefined ? type : failure.status === undefined ? undefined : TYPE_OF_STATUS[failure.status];
  const row = key === undefined ? undefined : BY_TYPE[key];
  if (row === undefined) {
    const status = failure.status !== undefined && OPENROUTER_STATUSES.has(failure.status) ? failure.status : 500;
    return statusError(status, message, ChatErrorType.Unmapped, type);
  }
  return statusError(row.status, message, refinedType(text, row), type ?? key, row.retryable);
}
