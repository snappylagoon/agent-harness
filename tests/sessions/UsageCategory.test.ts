import { describe, expect, test } from "bun:test";

import { AiModelPurpose } from "@agent-harness/agent";
import { UsagePart, EmbeddingPurpose, OPERATION_IDS, TURN_MODEL_PURPOSES, UsageCallKind, UsageCategory, usageCallKind, usageSourceOf } from "@agent-harness/core";

const OPERATION_CATEGORIES: Readonly<Record<string, UsageCategory>> = {
  "title.generate": UsageCategory.Other,
  "memory.extract": UsageCategory.Memory,
  "memory.recall": UsageCategory.Context,
  "memory.resolve": UsageCategory.Memory,
  "decisions.decide": UsageCategory.Other,
  "decisions.classify": UsageCategory.Other,
  "permission.check": UsageCategory.Other,
  "summaries.session": UsageCategory.Compaction,
  "compaction.context": UsageCategory.Compaction,
  "summaries.turn": UsageCategory.TurnSummary,
  "summaries.commit": UsageCategory.Other,
  "catalogue.select": UsageCategory.Context,
};

describe("every ledger purpose has one category", () => {
  test("each operation, named: a new one must be added here", () => {
    expect(Object.fromEntries(OPERATION_IDS.map((id) => [id, usageSourceOf(id).category]))).toEqual(OPERATION_CATEGORIES);
  });

  test("the turn's own model calls are the model's", () => {
    expect([...TURN_MODEL_PURPOSES].sort()).toEqual(Object.values(AiModelPurpose).sort());
    for (const purpose of TURN_MODEL_PURPOSES) expect(usageSourceOf(purpose)).toEqual({ category: UsageCategory.Model, part: null });
  });

  test.each([
    [EmbeddingPurpose.Message, UsagePart.Messages],
    [EmbeddingPurpose.Summary, UsagePart.Summaries],
    [EmbeddingPurpose.Memory, UsagePart.Memories],
    [EmbeddingPurpose.Query, UsagePart.Queries],
    [EmbeddingPurpose.Unowned, UsagePart.Other],
  ])("%s is an embedding of %s", (purpose, part) => {
    expect(usageSourceOf(purpose)).toEqual({ category: UsageCategory.Embeddings, part });
  });

  test.each([
    ["memory.recall", UsagePart.MemoryRecall],
    [EmbeddingPurpose.Recall, UsagePart.MemoryRecall],
    ["catalogue.select", UsagePart.ToolSelection],
  ])("%s prepares the context: %s", (purpose, part) => {
    expect(usageSourceOf(purpose)).toEqual({ category: UsageCategory.Context, part });
  });

  test.each([
    [EmbeddingPurpose.Recall, null, UsageCallKind.Embedding],
    ["turn", null, UsageCallKind.Chat],
    ["memory.recall", "rerank", UsageCallKind.Rerank],
    ["memory.resolve", "decision", UsageCallKind.Decision],
    ["catalogue.select", null, UsageCallKind.Chat],
  ] as const)("%s by %s is a %s call", (purpose, endpoint, kind) => {
    expect(usageCallKind(purpose, endpoint)).toBe(kind);
  });

  test("a purpose nothing declares is other", () => {
    expect(usageSourceOf("constructor")).toEqual({ category: UsageCategory.Other, part: null });
  });
});
