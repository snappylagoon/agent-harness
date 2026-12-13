import { describe, expect, test } from "bun:test";

import { fuse, lexicalCoverage, queryTerms, relevanceOf } from "@agent-harness/sessions/MemoryQuery";
import { hashEmbedding } from "@agent-harness/plugin-providers/Fake";
import { cosine } from "@agent-harness/storage/orm/mikro/repositories/Memories";

describe("what a query is about", () => {
  test("stop words and short words say nothing", () => {
    expect(queryTerms("What is the capital of France?")).toEqual(["capital", "france"]);
    expect(queryTerms("Which pipeline do deploys use?")).toEqual(["pipeline", "deploys", "use"]);
    expect(queryTerms("the of an")).toEqual([]);
  });

  test("coverage is the share of the distinctive terms a statement holds", () => {
    const terms = queryTerms("blue pipeline deploys");
    expect(lexicalCoverage(terms, "Deploys go through the blue pipeline")).toBe(1);
    expect(lexicalCoverage(terms, "The pipeline is slow")).toBeCloseTo(1 / 3);
    expect(lexicalCoverage(terms, "Nothing here")).toBe(0);
    expect(lexicalCoverage([], "anything")).toBe(0);
  });
});

describe("relevance is absolute, the order is a fusion", () => {
  test("the larger of coverage and cosine, never below 0, never above 1", () => {
    expect(relevanceOf(0, null)).toBe(0);
    expect(relevanceOf(0.4, 0.2)).toBe(0.4);
    expect(relevanceOf(0.1, 0.7)).toBe(0.7);
    expect(relevanceOf(0.1, -0.5)).toBe(0.1);
    expect(relevanceOf(1, 1.2)).toBe(1);
  });

  test("a fact in both channels outranks one that tops only one", () => {
    const fused = fuse([["a", "b", "c"], ["c", "d"]]);
    expect(fused.map((one) => one.item)).toEqual(["c", "a", "b", "d"]);
    expect(fused[0]!.score).toBeGreaterThan(fused[1]!.score);
  });
});

describe("the fake embedder", () => {
  test("is deterministic, of the size the memory table holds, and near what shares words", () => {
    const a = hashEmbedding("Deploys go through the blue pipeline");
    expect(a).toHaveLength(1024);
    expect(hashEmbedding("Deploys go through the blue pipeline")).toEqual(a);
    expect(cosine(a, hashEmbedding("blue pipeline deploys"))).toBeGreaterThan(0.6);
    expect(cosine(a, hashEmbedding("Paris is lovely"))).toBeLessThan(0.1);
  });
});
