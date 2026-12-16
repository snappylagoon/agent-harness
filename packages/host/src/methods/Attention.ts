/** `sessions.attention`: the attention tier of the sessions the caller may view (see `AttentionStamps.ts`). */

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

/** The most sessions one read covers: the list is the sidebar's, a few hundred at most. */
const ATTENTION_LIMIT = 200;

/** Only sessions the caller may view are listed (`listAllSessions` puts the access policy in the query). */
export async function listAttentionOf(ctx: MethodsContext, stamps: AttentionStamps, input: ListAttentionInput): Promise<readonly AttentionItem[]> {
  const page = await ctx.withEnv((env) =>
    listAllSessions(env, { caller: input.caller, projectId: input.projectId ?? null, noProject: input.noProject ?? null, topLevel: input.topLevel ?? null, limit: ATTENTION_LIMIT }),
  );
  const sessions = page.items;
  return await stamps.read(
    sessions.map((session) => session.id),
    (ids) => ctx.withEnv((env) => readAttentionSeeds(env, input.caller, sessions.filter((session) => ids.includes(session.id)))),
  );
}
