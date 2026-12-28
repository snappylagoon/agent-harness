/**
 * Where a turn's spend came from: the wire values of a call's `category` and `part`.
 * Which ledger purpose belongs to which is owned by `core/src/UsageCategory.ts`.
 */
export const UsageCategory = {
  Model: "model",
  Compaction: "compaction",
  TurnSummary: "turn_summary",
  Memory: "memory",
  Embeddings: "embeddings",
  Other: "other",
} as const;
export type UsageCategory = (typeof UsageCategory)[keyof typeof UsageCategory];

/** What was embedded. `Other` is file text and every embedding that no turn owns. */
export const EmbeddingPart = { Messages: "messages", Summaries: "summaries", Memories: "memories", Queries: "queries", Other: "other" } as const;
export type EmbeddingPart = (typeof EmbeddingPart)[keyof typeof EmbeddingPart];
