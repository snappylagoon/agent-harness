import type { AiFailure } from "@snappylagoon/ai/contracts";
import { AiErrorCode } from "../../ErrorCodes";
import type { AiCallError } from "../../Errors";
import { callErrorOfChat } from "../../converters/Boundary";
import { ChatErrorType, chatError } from "../../converters/Converter";
import { requestError } from "../Errors";
import { aiCallError } from "../../generation/Result";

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
  const mapped = callErrorOfChat(chatError({ status: failure.status ?? status, error_type: errorType,
    message: failure.message, retryable: failure.retryable,
    ...(failure.code === "protocol" ? { provider_code: AiErrorCode.StreamError } : {}),
  }));
  return failure.retryAfterMs === undefined ? mapped : aiCallError({ ...mapped, retryAfterMs: failure.retryAfterMs });
}
