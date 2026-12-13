// A Bedrock failure -> the OpenRouter error. A service error is named by its exception (`ThrottlingException`); inside a stream the
// event-stream member name is the same with a lower-case first letter.
import { isContextOverflow } from "../../bindings/Errors";
import { ChatErrorType } from "../Converter";
import type { ApiErrorType, ChatError } from "../Converter";
import { statusError } from "../WireHelpers";

/** What goes wrong at the wire: the exception's name and message (an SDK exception or an in-stream event), and an HTTP status when known. */
export type BedrockFailure = { readonly name: string; readonly message: string; readonly status?: number };

type Row = { readonly status: number; readonly errorType: ApiErrorType; readonly retryable: boolean };

/** Exception name -> OpenRouter status and `error_type`. */
const BY_NAME: Readonly<Record<string, Row>> = {
  ThrottlingException: { status: 429, errorType: ChatErrorType.RateLimitExceeded, retryable: true },
  TooManyRequestsException: { status: 429, errorType: ChatErrorType.RateLimitExceeded, retryable: true },
  ServiceQuotaExceededException: { status: 429, errorType: ChatErrorType.RateLimitExceeded, retryable: false },
  ValidationException: { status: 400, errorType: ChatErrorType.InvalidRequest, retryable: false },
  AccessDeniedException: { status: 403, errorType: ChatErrorType.PermissionDenied, retryable: false },
  ResourceNotFoundException: { status: 404, errorType: ChatErrorType.NotFound, retryable: false },
  ModelTimeoutException: { status: 524, errorType: ChatErrorType.Timeout, retryable: true },
  ServiceUnavailableException: { status: 503, errorType: ChatErrorType.ProviderUnavailable, retryable: true },
  ModelNotReadyException: { status: 503, errorType: ChatErrorType.ProviderUnavailable, retryable: true },
  InternalServerException: { status: 500, errorType: ChatErrorType.Server, retryable: true },
  ModelErrorException: { status: 500, errorType: ChatErrorType.Server, retryable: true },
  ModelStreamErrorException: { status: 500, errorType: ChatErrorType.Server, retryable: true },
};

export function bedrockError(failure: BedrockFailure): ChatError {
  const name = failure.name.slice(0, 1).toUpperCase() + failure.name.slice(1);
  const row = BY_NAME[name];
  if (row === undefined) {
    return statusError(failure.status ?? 500, failure.message, ChatErrorType.Unmapped, name);
  }
  const errorType = name === "ValidationException" && isContextOverflow(failure.message) ? ChatErrorType.ContextLengthExceeded : row.errorType;
  return statusError(row.status, failure.message, errorType, name, row.retryable);
}
