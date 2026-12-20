import { isAgentError } from "@agent-harness/client-sdk";

export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function isRefusal(error: unknown): boolean {
  return isAgentError(error) && (error.status === 403 || error.code === "token_scope_forbidden" || error.code.endsWith("_forbidden"));
}
