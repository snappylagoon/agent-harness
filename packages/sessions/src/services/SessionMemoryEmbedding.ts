/**
 * The facts-only calls of the embedder (`embedPendingMemories`, `requeueMemories`, `drainMemoryEmbedding`), kept for the
 * hosts and scenarios that embed facts alone. The one embedder over facts, turn edges and turn summaries is
 * `SessionEmbedding.ts` (`drainEmbeddings`); everything here is that, narrowed to the `memory_fact` kind.
 */
export { drainMemoryEmbedding, embedPendingMemories, requeueMemories } from "./SessionEmbedding";
export type { DrainOutcome, EmbedOutcome } from "./SessionEmbedding";
