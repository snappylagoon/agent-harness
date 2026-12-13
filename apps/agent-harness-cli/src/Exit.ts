import { AgentError, CLIENT_ERROR_CODES, isAgentError } from "@agent-harness/client-sdk";
import { WireErrorCode, httpStatusOf } from "@agent-harness/protocol";

import { UsageError } from "./Args";

/** Exit codes by class of failure: a script tells "not found" from "refused" from "no server" without reading text. */
export const EXIT = {
  ok: 0,
  /** Anything else: a server fault, an unexpected error. */
  failure: 1,
  /** A wrong command line. */
  usage: 2,
  /** No answer: refused, reset, a socket that did not come back, a server that is not there. */
  network: 3,
  /** No token, a wrong token, a token without the scope. */
  auth: 4,
  /** The session, turn, file or fact does not exist (or is not yours to see). */
  notFound: 5,
  /** Known and refused: forbidden, wrong state, a conflict, a limit. */
  refused: 6,
  /** The params or the input are wrong. */
  invalid: 7,
  /** The server or the client cannot do it (not implemented, protocol version). */
  unsupported: 8,
  /** The turn ran and did not end in a final answer (failed, canceled, exhausted, timed out). */
  turnFailed: 9,
  /** A turn asked for an approval or an answer nobody could give (`--on-approval fail`, or no terminal): it was denied and the turn canceled. */
  approvalUnanswered: 10,
  /** Interrupted (Ctrl+C). */
  interrupted: 130,
} as const;

export type ExitClass = keyof typeof EXIT;

// What a code means, by its own name: the wire's error table has about two hundred codes, and the suffix says the class.
// 408, 503 and 504: the server did not answer in time or is not ready, so retryable (class network). 429: rate limited, known and refused.
const BY_STATUS: Readonly<Record<number, ExitClass>> = { 400: "invalid", 401: "auth", 403: "refused", 404: "notFound", 406: "unsupported", 408: "network", 409: "refused", 413: "invalid", 415: "invalid", 422: "invalid", 429: "refused", 501: "unsupported", 503: "network", 504: "network" };

/** The class of a failure: a code the SDK raises, then the shape of a server code, then its HTTP status (the response's, or the protocol's table for the code). */
export function classOf(error: unknown): ExitClass {
  if (error instanceof UsageError) {
    return "usage";
  }
  if (!isAgentError(error)) {
    return "failure";
  }
  return classOfError(error);
}

function classOfError(error: AgentError): ExitClass {
  const code = error.code;
  const sdk: Readonly<Record<string, ExitClass>> = {
    [CLIENT_ERROR_CODES.network]: "network",
    [CLIENT_ERROR_CODES.heartbeat]: "network",
    [CLIENT_ERROR_CODES.aborted]: "interrupted",
    [CLIENT_ERROR_CODES.invalidParams]: "invalid",
    [CLIENT_ERROR_CODES.unsupported]: "unsupported",
    [CLIENT_ERROR_CODES.badResponse]: "failure",
  };
  const named = sdk[code];
  if (named !== undefined) {
    return named;
  }
  if (code === WireErrorCode.Unauthenticated || code.startsWith("auth_") || code.startsWith("token_")) {
    return "auth";
  }
  if (code === WireErrorCode.NotImplemented || code === WireErrorCode.MethodNotFound || code === WireErrorCode.MethodNotAllowed || code === WireErrorCode.ProtocolVersionUnsupported) {
    return "unsupported";
  }
  if (code.endsWith("_not_found") || code === "not_found") {
    return "notFound";
  }
  if (code.startsWith("invalid_") || code === WireErrorCode.PayloadTooLarge) {
    return "invalid";
  }
  // an in-process call has no HTTP status: the protocol's error table has the one the server would have sent
  const status = error.status ?? httpStatusOf(code);
  return (status === null ? undefined : BY_STATUS[status]) ?? "failure";
}

export const exitCodeOf = (error: unknown): number => EXIT[classOf(error)];
