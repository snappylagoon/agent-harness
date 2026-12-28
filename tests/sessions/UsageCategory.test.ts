import { describe, expect, test } from "bun:test";

import { AiModelPurpose } from "@agent-harness/agent";
import { EmbeddingPart, EmbeddingPurpose, OPERATION_IDS, TURN_MODEL_PURPOSES, UsageCategory, usageSourceOf } from "@agent-harness/core";

const OPERATION_CATEGORIES: Readonly<Record<string, UsageCategory>> = {
  "title.generate": UsageCategory.Other,
  "memory.extract": UsageCategory.Memory,
  "memory.recall": UsageCategory.Memory,
  "memory.resolve": UsageCategory.Memory,
  "decisions.decide": UsageCategory.Other,
  "decisions.classify": UsageCategory.Other,
  "permission.check": UsageCategory.Other,
  "summaries.session": UsageCategory.Compaction,
  "compaction.context": UsageCategory.Compaction,
  "summaries.turn": UsageCategory.TurnSummary,
  "summaries.commit": UsageCategory.Other,
  "catalogue.select": UsageCategory.Other,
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
    [EmbeddingPurpose.Message, EmbeddingPart.Messages],
    [EmbeddingPurpose.Summary, EmbeddingPart.Summaries],
    [EmbeddingPurpose.Memory, EmbeddingPart.Memories],
    [EmbeddingPurpose.Query, EmbeddingPart.Queries],
    [EmbeddingPurpose.Unowned, EmbeddingPart.Other],
  ])("%s is an embedding of %s", (purpose, part) => {
    expect(usageSourceOf(purpose)).toEqual({ category: UsageCategory.Embeddings, part });
  });

  test("a purpose nothing declares is other", () => {
    expect(usageSourceOf("constructor")).toEqual({ category: UsageCategory.Other, part: null });
  });
});
