// A Gemini failure -> the OpenRouter error. Google spells the same failure two ways: the gRPC status (`INVALID_ARGUMENT`) in the
// classic body `{error:{code:400,message,status}}`, and a snake_case code (`invalid_request`) on the AI Studio errors page. Both are read.
import { ChatErrorType } from "../Converter";
import type { ApiErrorType, ChatError } from "../Converter";
import { OPENROUTER_STATUSES, asRecord, statusError } from "../WireHelpers";

/** What goes wrong at the wire: an HTTP status with its JSON body, or an `error` payload from inside a stream (no status). */
export type GeminiFailure = { readonly status?: number; readonly body?: unknown };

type Row = { readonly status: number; readonly errorType: ApiErrorType; readonly retryable?: boolean };

const PRECONDITION_FAILED: ApiErrorType = "precondition_failed";
const INVALID: Row = { status: 400, errorType: ChatErrorType.InvalidRequest };
const PRECONDITION: Row = { status: 400, errorType: PRECONDITION_FAILED };
const THROTTLED: Row = { status: 429, errorType: ChatErrorType.RateLimitExceeded };
const TIMEOUT: Row = { status: 524, errorType: ChatErrorType.Timeout };

/** gRPC status or snake_case code -> OpenRouter status and `error_type`. */
const BY_NAME: Readonly<Record<string, Row>> = {
  INVALID_ARGUMENT: INVALID,
  invalid_request: INVALID,
  parameter_unknown: INVALID,
  OUT_OF_RANGE: INVALID,
  out_of_range: INVALID,
  UNIMPLEMENTED: INVALID,
  unimplemented: INVALID,
  FAILED_PRECONDITION: PRECONDITION,
  failed_precondition: PRECONDITION,
  ALREADY_EXISTS: PRECONDITION,
  already_exists: PRECONDITION,
  ABORTED: { ...PRECONDITION, retryable: true },
  aborted: { ...PRECONDITION, retryable: true },
  UNAUTHENTICATED: { status: 401, errorType: ChatErrorType.Authentication },
  authentication: { status: 401, errorType: ChatErrorType.Authentication },
  payment_required: { status: 402, errorType: ChatErrorType.PaymentRequired },
  PERMISSION_DENIED: { status: 403, errorType: ChatErrorType.PermissionDenied },
  permission_denied: { status: 403, errorType: ChatErrorType.PermissionDenied },
  NOT_FOUND: { status: 404, errorType: ChatErrorType.NotFound },
  not_found: { status: 404, errorType: ChatErrorType.NotFound },
  model_not_found: { status: 404, errorType: ChatErrorType.NotFound },
  RESOURCE_EXHAUSTED: THROTTLED,
  rate_limit_exceeded: THROTTLED,
  quota_exceeded: THROTTLED,
  too_many_requests: THROTTLED,
  CANCELLED: { status: 408, errorType: ChatErrorType.Timeout },
  cancelled: { status: 408, errorType: ChatErrorType.Timeout },
  INTERNAL: { status: 500, errorType: ChatErrorType.Server },
  api_error: { status: 500, errorType: ChatErrorType.Server },
  UNAVAILABLE: { status: 503, errorType: ChatErrorType.ProviderUnavailable },
  service_unavailable: { status: 503, errorType: ChatErrorType.ProviderUnavailable },
  DEADLINE_EXCEEDED: TIMEOUT,
  deadline_exceeded: TIMEOUT,
};

/** The same, from the HTTP status (or the numeric `code`) alone. */
const BY_STATUS: Readonly<Record<number, Row>> = {
  400: INVALID,
  401: BY_NAME["UNAUTHENTICATED"] as Row,
  402: BY_NAME["payment_required"] as Row,
  403: BY_NAME["PERMISSION_DENIED"] as Row,
  404: BY_NAME["NOT_FOUND"] as Row,
  409: PRECONDITION,
  416: INVALID,
  429: THROTTLED,
  499: BY_NAME["CANCELLED"] as Row,
  500: BY_NAME["INTERNAL"] as Row,
  501: INVALID,
  503: BY_NAME["UNAVAILABLE"] as Row,
  504: TIMEOUT,
};

/** A 400 about the size of the prompt has its own `error_type`. [U: exact wording] */
function refinedType(message: string, row: Row): ApiErrorType {
  if (row.errorType === ChatErrorType.InvalidRequest && /token count|exceeds the maximum number of tokens|input token(s)? (count|limit)/i.test(message)) {
    return ChatErrorType.ContextLengthExceeded;
  }
  return row.errorType;
}

export function geminiError(failure: GeminiFailure): ChatError {
  const body = asRecord(failure.body);
  const inner = asRecord(body?.["error"]) ?? body;
  const named = [inner?.["status"], inner?.["code"]].find((value): value is string => typeof value === "string" && BY_NAME[value] !== undefined);
  const numeric = typeof inner?.["code"] === "number" ? inner["code"] : undefined;
  const message = typeof inner?.["message"] === "string" ? inner["message"] : "the provider returned an error";
  const row = (named === undefined ? undefined : BY_NAME[named]) ?? (numeric === undefined ? undefined : BY_STATUS[numeric]) ?? (failure.status === undefined ? undefined : BY_STATUS[failure.status]);
  const providerCode = named ?? (typeof inner?.["status"] === "string" ? inner["status"] : undefined);
  if (row === undefined) {
    const status = failure.status !== undefined && OPENROUTER_STATUSES.has(failure.status) ? failure.status : 500;
    return statusError(status, message, ChatErrorType.Unmapped, providerCode);
  }
  return statusError(row.status, message, refinedType(message, row), providerCode, row.retryable);
}

/** The prompt itself was blocked (`promptFeedback.blockReason`, no candidate): the caller's input is the cause. */
export function blockedPromptError(reason: string, message?: string): ChatError {
  return statusError(400, message ?? `the prompt was blocked: ${reason}`, ChatErrorType.ContentPolicyViolation, reason);
}
