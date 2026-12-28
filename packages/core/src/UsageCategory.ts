/**
 * The one owner of where a ledger row's spend came from. A row says it with its `purpose` (an operation id,
 * a model purpose of the turn's own calls, or an embedding purpose); every purpose has exactly one category.
 */
import { EmbeddingPart, UsageCategory } from "@agent-harness/protocol/UsageCategory";

import { OPERATIONS } from "./operations/Names";

export { EmbeddingPart, UsageCategory };

export const EmbeddingPurpose = {
  Message: "embedding_message",
  Summary: "embedding_summary",
  Memory: "embedding_memory",
  Query: "embedding_query",
  /** Also the purpose of every embedding row written before the parts existed. */
  Unowned: "memory_embedding",
} as const;
export type EmbeddingPurpose = (typeof EmbeddingPurpose)[keyof typeof EmbeddingPurpose];

/** The purposes of the turn's own model calls (`AiModelPurpose`). */
export const TURN_MODEL_PURPOSES: readonly string[] = ["turn", "repair", "route"];

export type UsageSource = { readonly category: UsageCategory; readonly part: EmbeddingPart | null };

const EMBEDDING_PARTS: Readonly<Record<EmbeddingPurpose, EmbeddingPart>> = {
  [EmbeddingPurpose.Message]: EmbeddingPart.Messages,
  [EmbeddingPurpose.Summary]: EmbeddingPart.Summaries,
  [EmbeddingPurpose.Memory]: EmbeddingPart.Memories,
  [EmbeddingPurpose.Query]: EmbeddingPart.Queries,
  [EmbeddingPurpose.Unowned]: EmbeddingPart.Other,
};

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
  if (Object.hasOwn(EMBEDDING_PARTS, purpose)) return { category: UsageCategory.Embeddings, part: EMBEDDING_PARTS[purpose as EmbeddingPurpose] };
  return { category: categoryOfOperation(purpose), part: null };
}
