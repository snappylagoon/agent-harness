import type { AiCaller } from "@agent-harness/core";
import { readSessionActivity, type SessionActivityEntry } from "@agent-harness/sessions/services";
import type { MethodsContext } from "./Context";

export type ListActivityInput = { readonly caller: AiCaller };

export async function listActivityOf(ctx: MethodsContext, tenant: string, processSessionIds: readonly string[], input: ListActivityInput): Promise<readonly SessionActivityEntry[]> {
  return await ctx.withReadEnv((env) => readSessionActivity(env, { caller: input.caller, tenant, processSessionIds }), "sessions.activity");
}
