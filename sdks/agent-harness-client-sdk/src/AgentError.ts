import type { ErrorBody } from "@agent-harness/protocol/transport";

export const CLIENT_ERROR_CODES = {
  network: "network_error",
  aborted: "aborted",
  badResponse: "bad_response",
  invalidParams: "invalid_params",
  unsupported: "unsupported",
  heartbeat: "heartbeat_timeout",
  pollTimeout: "poll_timeout",
} as const;

export type AgentErrorInit = {
  readonly code: string;
  readonly message: string;
  readonly status?: number | null;
  readonly details?: Readonly<Record<string, unknown>> | null;
  readonly requestId?: string | null;
  readonly cause?: unknown;
};

export class AgentError extends Error {
  readonly code: string;
  readonly status: number | null;
  readonly details: Readonly<Record<string, unknown>> | null;
  readonly requestId: string | null;

  constructor(init: AgentErrorInit) {
    super(init.message, init.cause === undefined ? undefined : { cause: init.cause });
    this.name = "AgentError";
    this.code = init.code;
    this.status = init.status ?? null;
    this.details = init.details ?? null;
    this.requestId = init.requestId ?? null;
  }

  static fromBody(body: ErrorBody, status: number | null = null, requestId: string | null = null): AgentError {
    return new AgentError({ code: body.code, message: body.message, status, details: body.details, requestId });
  }
}

export const isAgentError = (value: unknown): value is AgentError => value instanceof AgentError;

const isErrorBody = (value: unknown): value is ErrorBody =>
  typeof value === "object" && value !== null && typeof (value as ErrorBody).code === "string" && typeof (value as ErrorBody).message === "string";

export function toAgentError(error: unknown): AgentError {
  if (error instanceof AgentError) {
    return error;
  }
  if (isErrorBody(error)) {
    return AgentError.fromBody({ code: error.code, message: error.message, details: error.details ?? null });
  }
  if (error instanceof Error && error.name === "AbortError") {
    return new AgentError({ code: CLIENT_ERROR_CODES.aborted, message: "The call was aborted", cause: error });
  }
  const message = error instanceof Error ? error.message : String(error);
  return new AgentError({ code: CLIENT_ERROR_CODES.network, message, cause: error });
}
