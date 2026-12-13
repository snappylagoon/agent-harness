/**
 * The one embedder: `embedPending` and `drainEmbeddings` give vectors to four kinds of owner, `requeueEmbeddings` queues them
 * again after a model change. The code is split by what it does; the module header with the pass's units, the claim lease, the
 * retry and attempt rules and the lock order is on `SessionEmbeddingDrain.ts`, which runs a pass:
 *
 * - `SessionEmbeddingDrain`: `embedPending`, `drainEmbeddings`, `requeueEmbeddings`, the facts-only calls (and the header).
 * - `SessionEmbeddingFacts`: the facts' claim, embed, write and resolve.
 * - `SessionEmbeddingJobs`: the edges' and summaries' claim, plan, embed and write.
 * - `SessionEmbeddingModel`: the calls to the model and the attempt a failed owner is charged.
 * - `SessionEmbeddingOutcome`: what a pass reports, and the constants.
 *
 * This file re-exports what it exported, so every import of it still works.
 */

export {
  embedPending,
  drainEmbeddings,
  requeueEmbeddings,
  embedPendingMemories,
  requeueMemories,
  drainMemoryEmbedding,
} from "./SessionEmbeddingDrain";
export type { DrainOutcome } from "./SessionEmbeddingDrain";
export { MAX_SPLIT_DEPTH } from "./SessionEmbeddingModel";
export { CLAIM_LEASE_MS, EMBEDDING_KINDS, EMBEDDING_PURPOSE, MAX_INPUTS_PER_PASS, NO_SESSION } from "./SessionEmbeddingOutcome";
export type { EmbedOutcome, KindOutcome } from "./SessionEmbeddingOutcome";
