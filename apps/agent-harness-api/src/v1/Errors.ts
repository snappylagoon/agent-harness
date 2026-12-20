import { AiErrorCode, ChatErrorType } from "@agent-harness/core";
import { ModelApiError } from "@agent-harness/host";
import { WireErrorCode } from "@agent-harness/protocol";
import { ZodError } from "zod";

import { describeError } from "../Errors";


export type V1ErrorBody = {
  readonly error: { readonly code: number; readonly message: string; readonly metadata?: Readonly<Record<string, unknown>> };
};

export type V1Failure = { readonly status: number; readonly body: V1ErrorBody; readonly retryAfterSeconds?: number };

export const ERROR_TYPE_OF_STATUS: Readonly<Record<number, string>> = {
  400: ChatErrorType.InvalidRequest,
  401: ChatErrorType.Authentication,
  402: ChatErrorType.PaymentRequired,
  403: ChatErrorType.PermissionDenied,
  404: ChatErrorType.NotFound,
  405: ChatErrorType.InvalidRequest,
  408: ChatErrorType.Timeout,
  413: ChatErrorType.PayloadTooLarge,
  422: ChatErrorType.Unprocessable,
  429: ChatErrorType.RateLimitExceeded,
  500: ChatErrorType.Server,
  501: ChatErrorType.Server,
  502: ChatErrorType.ProviderUnavailable,
  503: ChatErrorType.ProviderUnavailable,
  529: ChatErrorType.ProviderOverloaded,
};

export const STATUS_OF_AI_CODE: Readonly<Record<string, number>> = {
  [AiErrorCode.InvalidRequest]: 400,
  [AiErrorCode.ForbiddenScope]: 403,
  [AiErrorCode.ModelNotAllowed]: 403,
  [AiErrorCode.OutputLimitExceeded]: 400,
  [AiErrorCode.DailySpendReached]: 402,
  [AiErrorCode.RateLimited]: 429,
  [AiErrorCode.GenerationNotFound]: 404,
  [AiErrorCode.KindNotImplemented]: 501,
};

export const errorTypeOfStatus = (status: number): string => ERROR_TYPE_OF_STATUS[status] ?? (status >= 500 ? ChatErrorType.Server : ChatErrorType.InvalidRequest);

export function envelope(status: number, message: string, errorType: string = errorTypeOfStatus(status), extra: Readonly<Record<string, unknown>> = {}): V1ErrorBody {
  return { error: { code: status, message, metadata: { error_type: errorType, ...extra } } };
}

const hasCode = (value: unknown): value is { readonly code: string; readonly message: string } =>
  typeof value === "object" && value !== null && typeof (value as { code?: unknown }).code === "string" && typeof (value as { message?: unknown }).message === "string";

export function v1Failure(error: unknown): V1Failure {
  if (error instanceof ModelApiError) {
    return {
      status: error.status,
      body: envelope(error.status, error.message, error.errorType, { reason: error.code }),
      ...(error.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: error.retryAfterSeconds }),
    };
  }
  if (error instanceof ZodError) {
    const issues = error.issues.map((issue) => `${issue.path.join(".") === "" ? "(body)" : issue.path.join(".")} ${issue.message}`);
    return { status: 400, body: envelope(400, `invalid request: ${issues.join("; ")}`) };
  }
  if (hasCode(error) && Object.hasOwn(STATUS_OF_AI_CODE, error.code)) {
    const status = STATUS_OF_AI_CODE[error.code]!;
    return { status, body: envelope(status, error.message, undefined, { reason: error.code }) };
  }
  const described = describeError(error);
  return { status: described.status, body: envelope(described.status, described.status >= 500 && described.error.code === WireErrorCode.InternalError ? "internal error" : described.error.message) };
}

export const invalidResponse = (what: string): V1Failure => ({ status: 502, body: envelope(502, `the ${what} the server built does not match the API schema`, ChatErrorType.Server) });
