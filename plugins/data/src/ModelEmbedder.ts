import type {
  IClock,
  EmbeddingCounts as Counts,
  EmbeddingProfile as Profile,
  MemoryEmbedding,
  SessionEnv,
  ISessionUnitOfWork,
} from "@agent-harness/plugin-sdk";
import type { Context } from "@agent-harness/plugin-sdk";
import { dataBindings, registryClient } from "./HostBindings";
import type { TextEmbedder } from "./VectorPort";

export function modelEmbedder(ctx: Context, embedding: MemoryEmbedding, tenant: () => string, open: () => Promise<ISessionUnitOfWork>, clock: IClock): TextEmbedder {
  const client = registryClient(ctx.root);
  let profile: Profile | null = null;
  return {
    maxAttempts: embedding.maxAttempts,
    batch: embedding.batch,
    async embed(texts) {
      const uow = await open();
      try {
        const env = { uow, client, clock } as unknown as SessionEnv;
        profile ??= await dataBindings().profileOf(env, embedding);
        if (profile === null) {
          return texts.map(() => null);
        }
        const counts: Counts = { calls: 0, vectors: 0, skipped: 0 };
        const slots = await dataBindings().vectorsOf(env, embedding, profile, texts, tenant(), counts);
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
