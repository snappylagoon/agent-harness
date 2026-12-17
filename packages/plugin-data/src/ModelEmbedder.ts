import { registryClient } from "@agent-harness/plugin-providers/Resolve";
import type { IClock } from "@agent-harness/core";
import type { Context } from "@agent-harness/kernel";
import type { MemoryEmbedding } from "@agent-harness/sessions/MemoryQuery";
import type { SessionEnv } from "@agent-harness/sessions/services/Support";
import { profileOf, vectorsOf } from "@agent-harness/sessions/services/SessionEmbeddingModel";
import type { Counts, Profile } from "@agent-harness/sessions/services/SessionEmbeddingModel";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";

import type { TextEmbedder } from "./VectorPort";

/**
 * The embedder of one collection's model, over the same calls the session drain makes (`profileOf`, `vectorsOf`: batching, the
 * split of an input the window refuses, the usage recorded as the tenant's). Each call to `embed` opens one unit for the usage
 * rows only (a billed call commits at once) and holds no other lock while the model is called.
 */
export function modelEmbedder(ctx: Context, embedding: MemoryEmbedding, tenant: () => string, open: () => Promise<ISessionUnitOfWork>, clock: IClock): TextEmbedder {
  const client = registryClient(ctx.root as Context);
  let profile: Profile | null = null;
  return {
    maxAttempts: embedding.maxAttempts,
    batch: embedding.batch,
    async embed(texts) {
      const uow = await open();
      try {
        const env = { uow, client, clock } as unknown as SessionEnv;
        profile ??= await profileOf(env, embedding);
        if (profile === null) {
          return texts.map(() => null);
        }
        const counts: Counts = { calls: 0, vectors: 0, skipped: 0 };
        const slots = await vectorsOf(env, embedding, profile, texts, tenant(), counts);
        await uow.commit();
        return slots.map((slot) => (slot.state === "ok" ? slot.vector : null));
      } catch (error) {
        await uow.rollback();
        throw error;
      } finally {
        await uow[Symbol.asyncDispose]();
      }
    },
  };
}
