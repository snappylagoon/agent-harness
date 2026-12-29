/**
 * Where a turn's spend came from: the wire values of a call's `category`, `part` and `kind`.
 * Which ledger purpose belongs to which is owned by `core/src/UsageCategory.ts`.
 */
export const UsageCategory = {
  Model: "model",
  /** What runs before a model call to build its context. */
  Context: "context",
  Compaction: "compaction",
  TurnSummary: "turn_summary",
  /** Learning: extraction and resolution. Recall is context preparation. */
  Memory: "memory",
  Embeddings: "embeddings",
  Other: "other",
} as const;
export type UsageCategory = (typeof UsageCategory)[keyof typeof UsageCategory];

/**
 * The case of context preparation, or what was embedded. `Other` is file text and every embedding that no turn owns.
 */
export const UsagePart = {
  MemoryRecall: "memory_recall",
  ToolSelection: "tool_selection",
  Messages: "messages",
  Summaries: "summaries",
  Memories: "memories",
  Queries: "queries",
  Other: "other",
} as const;
export type UsagePart = (typeof UsagePart)[keyof typeof UsagePart];

/** The kind of model call: the endpoint it went to. */
export const UsageCallKind = { Chat: "chat", Embedding: "embedding", Rerank: "rerank", Decision: "decision", Extraction: "extraction" } as const;
export type UsageCallKind = (typeof UsageCallKind)[keyof typeof UsageCallKind];
