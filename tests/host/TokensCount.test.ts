import { describe, expect, test } from "bun:test";

import { TokenCountMethod, countTexts, roughTextTokens } from "@agent-harness/core";
import { countTokens } from "../../packages/host/src/methods/Tokens";

// `tokens.count`: one estimate per text, in order, from the one shared counter; a real counter can replace it through `countTexts`.
describe("tokens.count", () => {
  test("counts each text in order with the estimate method", () => {
    const answer = countTokens({ texts: ["", "hello world", "{\"a\":1}"] });
    expect(answer.method).toBe(TokenCountMethod.Estimate);
    expect(answer.counts).toEqual(["", "hello world", "{\"a\":1}"].map(roughTextTokens));
  });

  test("countTexts takes a real counter in place of the estimator", () => {
    expect(countTexts(["a", "bcd"], (text) => text.length)).toEqual([1, 3]);
  });

  test.each([
    ["no text", []],
    ["too many texts", Array.from({ length: 101 }, () => "x")],
    ["a text that is too long", ["x".repeat(500_001)]],
  ])("refuses %s", (_name, texts) => {
    expect(() => countTokens({ texts })).toThrow();
  });
});
