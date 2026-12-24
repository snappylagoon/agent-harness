
import type { AiCaller } from "@agent-harness/core";
import { listAllSessions, readAttentionSeeds } from "@agent-harness/sessions/services";
import type { AttentionItem, AttentionStamps } from "../AttentionStamps";
import type { MethodsContext } from "./Context";

export type ListAttentionInput = {
  readonly caller: AiCaller;
  readonly projectId?: string | null;
  readonly noProject?: boolean | null;
  readonly topLevel?: boolean | null;
};

const ATTENTION_LIMIT = 200;

export async function listAttentionOf(ctx: MethodsContext, stamps: AttentionStamps, input: ListAttentionInput): Promise<readonly AttentionItem[]> {
  const page = await ctx.withReadEnv((env) =>
    listAllSessions(env, { caller: input.caller, projectId: input.projectId ?? null, noProject: input.noProject ?? null, topLevel: input.topLevel ?? null, limit: ATTENTION_LIMIT }),
  "sessions.attention");
  const sessions = page.items;
  return await stamps.read(
    sessions.map((session) => session.id),
    (ids) => ctx.withReadEnv((env) => readAttentionSeeds(env, input.caller, sessions.filter((session) => ids.includes(session.id))), "sessions.attention"),
  );
}
