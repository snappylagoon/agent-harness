import type { ErrorBody } from "@agent-harness/protocol";

/** Codes the SDK raises itself (the server's codes are in the protocol's error table). */
export const CLIENT_ERROR_CODES = {
  /** The request never got an answer: DNS, refused, reset, a socket that dropped and did not come back. */
  network: "network_error",
  /** The caller's `AbortSignal` fired. */
  aborted: "aborted",
  /** The server answered something that is not the envelope. */
  badResponse: "bad_response",
  /** The params do not match the method's schema; nothing was sent. */
  invalidParams: "invalid_params",
  /** The method has no transport this client can use (a `ws` method without a subscription, a missing `WebSocket`). */
  unsupported: "unsupported",
  /** The socket stayed silent past the heartbeat window. */
  heartbeat: "heartbeat_timeout",
  /** A job of the model API was not terminal when `timeoutMs` ran out. */
  pollTimeout: "poll_timeout",
} as const;

export type AgentErrorInit = {
  readonly code: string;
  readonly message: string;
  /** The HTTP status, or null when there was none (a socket, an in-process dispatch, a network failure). */
  readonly status?: number | null;
  readonly details?: Readonly<Record<string, unknown>> | null;
  readonly requestId?: string | null;
  readonly cause?: unknown;
};

/** Every failure of a client call: a server error keeps its stable `code`, `message` and `details`. */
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

  /** From an envelope's (or a response frame's) `error` member. */
  static fromBody(body: ErrorBody, status: number | null = null, requestId: string | null = null): AgentError {
    return new AgentError({ code: body.code, message: body.message, status, details: body.details, requestId });
  }
}

export const isAgentError = (value: unknown): value is AgentError => value instanceof AgentError;

const isErrorBody = (value: unknown): value is ErrorBody =>
  typeof value === "object" && value !== null && typeof (value as ErrorBody).code === "string" && typeof (value as ErrorBody).message === "string";

/** Anything thrown becomes an AgentError (an abort keeps its meaning). */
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
