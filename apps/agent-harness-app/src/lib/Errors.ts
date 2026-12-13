import { isAgentError } from "@agent-harness/client-sdk";

/** The text of anything thrown. */
export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** A refusal for lack of rights (a scope the token lacks, or a `*_forbidden` code): a screen hides what the person may not use instead of showing an error. */
export function isRefusal(error: unknown): boolean {
  return isAgentError(error) && (error.status === 403 || error.code === "token_scope_forbidden" || error.code.endsWith("_forbidden"));
}
