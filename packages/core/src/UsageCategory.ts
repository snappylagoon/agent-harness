/**
 * The one owner of where a ledger row's spend came from. A row says it with its `purpose` (an operation id,
 * a model purpose of the turn's own calls, or an embedding purpose); every purpose has exactly one category.
 */
import { UsageCallKind, UsageCategory, UsagePart } from "@agent-harness/protocol/UsageCategory";

import { OPERATIONS } from "./operations/Names";

export { UsageCallKind, UsageCategory, UsagePart };

export const EmbeddingPurpose = {
  Message: "embedding_message",
  Summary: "embedding_summary",
  Memory: "embedding_memory",
  Query: "embedding_query",
  /** The query embedding of memory recall: context preparation, unlike a search tool's. */
  Recall: "recall_query",
  /** Also the purpose of every embedding row written before the parts existed. */
  Unowned: "memory_embedding",
} as const;
export type EmbeddingPurpose = (typeof EmbeddingPurpose)[keyof typeof EmbeddingPurpose];

/** The purposes of the turn's own model calls (`AiModelPurpose`). */
export const TURN_MODEL_PURPOSES: readonly string[] = ["turn", "repair", "route"];

export type UsageSource = { readonly category: UsageCategory; readonly part: UsagePart | null };

const EMBEDDING_PARTS: Readonly<Record<Exclude<EmbeddingPurpose, typeof EmbeddingPurpose.Recall>, UsagePart>> = {
  [EmbeddingPurpose.Message]: UsagePart.Messages,
  [EmbeddingPurpose.Summary]: UsagePart.Summaries,
  [EmbeddingPurpose.Memory]: UsagePart.Memories,
  [EmbeddingPurpose.Query]: UsagePart.Queries,
  [EmbeddingPurpose.Unowned]: UsagePart.Other,
};

/** What builds the context of a model call, each with its case. */
const CONTEXT_PARTS: Readonly<Record<string, UsagePart>> = {
  [OPERATIONS["memory.recall"].id]: UsagePart.MemoryRecall,
  [OPERATIONS["catalogue.select"].id]: UsagePart.ToolSelection,
  [EmbeddingPurpose.Recall]: UsagePart.MemoryRecall,
};

export function isEmbeddingPurpose(purpose: string): boolean {
  return (Object.values(EmbeddingPurpose) as readonly string[]).includes(purpose);
}

/** `endpoint` is that of the operation attempt which made the call; null when none is recorded. */
export function usageCallKind(purpose: string, endpoint: string | null): UsageCallKind {
  if (isEmbeddingPurpose(purpose)) return UsageCallKind.Embedding;
  return (Object.values(UsageCallKind) as readonly string[]).includes(endpoint ?? "") ? (endpoint as UsageCallKind) : UsageCallKind.Chat;
}

function categoryOfOperation(id: string): UsageCategory {
  const operation = Object.hasOwn(OPERATIONS, id) ? OPERATIONS[id as keyof typeof OPERATIONS] : null;
  if (operation === null) return UsageCategory.Other;
  if (operation.id === OPERATIONS["summaries.turn"].id) return UsageCategory.TurnSummary;
  // The session summary is what a compaction puts in place of the earlier turns.
  if (operation.id === OPERATIONS["summaries.session"].id) return UsageCategory.Compaction;
  if (operation.aspect === OPERATIONS["compaction.context"].aspect) return UsageCategory.Compaction;
  return operation.aspect === OPERATIONS["memory.extract"].aspect ? UsageCategory.Memory : UsageCategory.Other;
}

export function usageSourceOf(purpose: string): UsageSource {
  if (TURN_MODEL_PURPOSES.includes(purpose)) return { category: UsageCategory.Model, part: null };
  if (Object.hasOwn(CONTEXT_PARTS, purpose)) return { category: UsageCategory.Context, part: CONTEXT_PARTS[purpose]! };
  if (Object.hasOwn(EMBEDDING_PARTS, purpose)) return { category: UsageCategory.Embeddings, part: EMBEDDING_PARTS[purpose as keyof typeof EMBEDDING_PARTS] };
  return { category: categoryOfOperation(purpose), part: null };
}
