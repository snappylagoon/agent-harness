import { describe, expect, test } from "bun:test";

import type { RerankResult } from "@agent-harness/openrouter";

import { band, dropBelow, pickAbove, readRerank, rerankRequest } from "@agent-harness/core/decisions/index";

const documents = [
  { id: "a", text: "alpha" },
  { id: "b", text: "beta" },
  { id: "c", text: "gamma" },
];
const result = (...scores: [number, number][]): RerankResult => ({
  model: "m",
  results: scores.map(([index, relevance_score]) => ({ index, relevance_score, document: { text: "" } })),
});

describe("band", () => {
  test.each([
    [0.9, "pick"],
    [0.8, "pick"],
    [0.5, "uncertain"],
    [0.2, "drop"],
    [0.1, "drop"],
    [Number.NaN, "uncertain"],
  ] as const)("a score of %s is %s", (score, expected) => {
    expect(band(score, 0.8, 0.2)).toBe(expected);
  });

  test("thresholds the wrong way round are refused", () => {
    expect(() => band(0.5, 0.2, 0.8)).toThrow(RangeError);
  });
});

describe("the request and the reading", () => {
  test("the request sends the texts and keeps the ids with the caller", () => {
    expect(rerankRequest({ model: "m", query: "q", documents, topN: 2 })).toEqual({
      model: "m",
      query: "q",
      documents: ["alpha", "beta", "gamma"],
      top_n: 2,
    });
  });

  test("scores come back by id, best first, with the picks and drops", () => {
    const reading = readRerank(documents, result([0, 0.3], [2, 0.95], [1, 0.1]));
    expect(reading).toMatchObject({ status: "ok" });
    const ranked = reading.status === "ok" ? reading.ranked : [];
    expect(ranked.map((entry) => entry.id)).toEqual(["c", "a", "b"]);
    expect(pickAbove(ranked, 0.8).map((entry) => entry.id)).toEqual(["c"]);
    expect(dropBelow(ranked, 0.2).map((entry) => entry.id)).toEqual(["b"]);
  });

  test.each([
    ["an index that points at no document", result([5, 0.5])],
    ["a document scored twice", result([0, 0.5], [0, 0.6])],
    ["a score that is not a number", result([0, Number.NaN])],
  ])("%s is invalid", (_name, bad) => {
    expect(readRerank(documents, bad)).toMatchObject({ status: "invalid" });
  });
});
