import { ERROR_TABLE, WireErrorCode, responseStatusOf } from "@agent-harness/protocol";
import type { ErrorBody } from "@agent-harness/protocol";
import { UnknownSettingError } from "@agent-harness/host";
import { ZodError } from "zod";


export const statusOfCode = responseStatusOf;

export class ApiError extends Error {
  constructor(
    readonly code: WireErrorCode,
    message: string,
    readonly details: Readonly<Record<string, unknown>> | null = null,
  ) {
    super(message);
    this.name = "ApiError";
  }

  static fromBody(body: ErrorBody): ApiError {
    return new ApiError(body.code as WireErrorCode, body.message, body.details);
  }

  get status(): number {
    return statusOfCode(this.code);
  }
}

export type ErrorResult = { readonly status: number; readonly error: ErrorBody };

const hasCode = (value: unknown): value is { readonly code: string; readonly message: string; readonly detail?: unknown } =>
  typeof value === "object" && value !== null && typeof (value as { code?: unknown }).code === "string" && typeof (value as { message?: unknown }).message === "string";

export function describeError(error: unknown): ErrorResult {
  if (error instanceof ApiError) {
    return { status: error.status, error: { code: error.code, message: error.message, details: error.details === null ? null : { ...error.details } } };
  }
  if (error instanceof ZodError) {
    const issues = error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }));
    return { status: statusOfCode(WireErrorCode.InvalidParams), error: { code: WireErrorCode.InvalidParams, message: `invalid params: ${issues.map((issue) => `${issue.path === "" ? "(body)" : issue.path} ${issue.message}`).join("; ")}`, details: { issues } } };
  }
  if (error instanceof UnknownSettingError) {
    return { status: statusOfCode(WireErrorCode.UnknownSetting), error: { code: WireErrorCode.UnknownSetting, message: error.message, details: { key: error.key, matches: [...error.matches] } } };
  }
  if (hasCode(error) && Object.hasOwn(ERROR_TABLE, error.code)) {
    const detail = error.detail;
    const details = typeof detail === "object" && detail !== null && !Array.isArray(detail) ? { ...(detail as Record<string, unknown>) } : null;
    return { status: statusOfCode(error.code), error: { code: error.code, message: error.message, details } };
  }
  console.error(`api: unhandled ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`);
  return describeError(new ApiError(WireErrorCode.InternalError, "internal error"));
}
