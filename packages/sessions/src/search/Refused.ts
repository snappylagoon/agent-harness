import { PatternError } from "@agent-harness/core";
import { SessionRefused } from "../Errors";

export function refused(error: unknown): unknown {
  return error instanceof PatternError ? new SessionRefused(error.code, error.message, error.detail) : error;
}
