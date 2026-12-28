
import { newId } from "@agent-harness/core/Authoring";
import type { MemoryEmbedding } from "../MemoryQuery";
import type { ClaimLease } from "../repositories/Embeddings";
import { VectorOwnerKind } from "../records";
import { type SessionEnv, sessionEmbeddingOf } from "./Support";
import { CLAIM_LEASE_MS, EMBEDDING_KINDS, type EmbedOutcome, type MutableOutcome, emptyOutcome, addInto } from "./SessionEmbeddingOutcome";
import { type Counts, profileOf } from "./SessionEmbeddingModel";
import { embedFacts } from "./SessionEmbeddingFacts";
import { embedJobs } from "./SessionEmbeddingJobs";


export async function embedPending(
  env: SessionEnv,
  embedding: MemoryEmbedding,
  options: { readonly kinds?: readonly VectorOwnerKind[] } = {},
): Promise<EmbedOutcome> {
  if (env.client === null) {
    console.warn("embedder: no model client in this unit; nothing is embedded");
    return emptyOutcome();
  }
  const kinds = options.kinds ?? EMBEDDING_KINDS;
  const total = emptyOutcome();
  const counts: Counts = { calls: 0, vectors: 0, skipped: 0 };
  const profile = await profileOf(env, embedding);
  if (profile === null) {
    return total;
  }
  for (const kind of EMBEDDING_KINDS.filter((one) => kinds.includes(one))) {
    const at = env.clock.now();
    const lease: ClaimLease = { by: newId(), at, until: new Date(at.getTime() + CLAIM_LEASE_MS) };
    let pass: MutableOutcome;
    try {
      pass =
        kind === VectorOwnerKind.MemoryFact
          ? await embedFacts(env, embedding, profile, counts, lease)
          : await embedJobs(env, kind, embedding, profile, counts, lease);
    } catch (error) {
      await env.uow.rollback();
      await releaseClaims(env, lease);
      throw error;
    }
    await releaseClaims(env, lease);
    addInto(total, pass);
  }
  total.calls = counts.calls;
  total.vectors = counts.vectors;
  total.skipped = counts.skipped;
  return total;
}

async function releaseClaims(env: SessionEnv, lease: ClaimLease): Promise<void> {
  try {
    await env.uow.embeddingJobs.releaseClaims(lease.by);
    await env.uow.commit();
  } catch (error) {
    console.warn("embedder: its claims could not be released; they end with their lease", error);
  }
}

export type DrainOutcome = EmbedOutcome & { readonly passes: number };

export async function drainEmbeddings(
  env: SessionEnv,
  embedding: MemoryEmbedding,
  options: { readonly kinds?: readonly VectorOwnerKind[]; readonly maxPasses?: number } = {},
): Promise<DrainOutcome> {
  const maxPasses = options.maxPasses ?? 20;
  const total = emptyOutcome();
  let passes = 0;
  while (passes < maxPasses) {
    const pass = await embedPending(env, embedding, { kinds: options.kinds });
    await env.uow.commit();
    if (pass.claimed === 0) {
      break;
    }
    passes += 1;
    addInto(total, pass);
  }
  return { ...total, passes };
}

export async function requeueEmbeddings(
  env: SessionEnv,
  model: string,
  options: { readonly tenant?: string | null; readonly kinds?: readonly VectorOwnerKind[]; readonly maxAttempts?: number } = {},
): Promise<number> {
  const tenant = options.tenant ?? null;
  const maxAttempts = options.maxAttempts ?? sessionEmbeddingOf(env)?.maxAttempts;
  const kinds = options.kinds ?? EMBEDDING_KINDS;
  let queued = 0;
  for (const kind of kinds) {
    queued +=
      kind === VectorOwnerKind.MemoryFact
        ? await env.uow.memories.requeue(model, tenant)
        : await env.uow.embeddingJobs.requeue(model, { tenant, ownerKind: kind, ...(maxAttempts === undefined ? {} : { maxAttempts }) });
  }
  return queued;
}


export async function embedPendingMemories(env: SessionEnv, embedding: MemoryEmbedding): Promise<EmbedOutcome> {
  return await embedPending(env, embedding, { kinds: [VectorOwnerKind.MemoryFact] });
}

export async function requeueMemories(env: SessionEnv, model: string, tenant: string | null = null): Promise<number> {
  return await requeueEmbeddings(env, model, { tenant, kinds: [VectorOwnerKind.MemoryFact] });
}

export async function drainMemoryEmbedding(
  env: SessionEnv,
  embedding: MemoryEmbedding,
  options: { readonly maxPasses?: number } = {},
): Promise<DrainOutcome> {
  return await drainEmbeddings(env, embedding, { kinds: [VectorOwnerKind.MemoryFact], maxPasses: options.maxPasses });
}
