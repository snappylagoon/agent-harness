import { AgentError, CLIENT_ERROR_CODES, isAgentError } from "@agent-harness/client-sdk";
import { WireErrorCode, httpStatusOf } from "@agent-harness/protocol";

import { UsageError } from "./Args";

export const EXIT = {
  ok: 0,
  failure: 1,
  usage: 2,
  network: 3,
  auth: 4,
  notFound: 5,
  refused: 6,
  invalid: 7,
  unsupported: 8,
  turnFailed: 9,
  approvalUnanswered: 10,
  interrupted: 130,
} as const;

export type ExitClass = keyof typeof EXIT;

const BY_STATUS: Readonly<Record<number, ExitClass>> = { 400: "invalid", 401: "auth", 403: "refused", 404: "notFound", 406: "unsupported", 408: "network", 409: "refused", 413: "invalid", 415: "invalid", 422: "invalid", 429: "refused", 501: "unsupported", 503: "network", 504: "network" };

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
  const status = error.status ?? httpStatusOf(code);
  return (status === null ? undefined : BY_STATUS[status]) ?? "failure";
}

export const exitCodeOf = (error: unknown): number => EXIT[classOf(error)];
