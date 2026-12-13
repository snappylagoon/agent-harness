import { PatternError } from "@agent-harness/core";
import { SessionRefused } from "../Errors";

/** A pattern refusal of the shared compilers (`core/PatternSearch.ts`) as the session side's own; anything else is rethrown. */
export function refused(error: unknown): unknown {
  return error instanceof PatternError ? new SessionRefused(error.code, error.message, error.detail) : error;
}
