import { describe, expect, test } from "bun:test";

import { perMillionToPerToken, perTokenToPerMillion } from "@agent-harness/app/features/models/Price";

// A price is typed per million tokens and stored as a decimal string per token: the conversion moves the decimal point in the text, so no float artefact appears.

describe("per million to per token", () => {
  test.each([
    ["3", "0.000003"],
    ["0.25", "0.00000025"],
    ["15", "0.000015"],
    ["0.3", "0.0000003"],
    ["1000000", "1"],
    ["12.5", "0.0000125"],
    ["0", "0"],
    ["0.10", "0.0000001"],
    [" 3 ", "0.000003"],
  ])("%s becomes %s", (typed, stored) => {
    expect(perMillionToPerToken(typed)).toBe(stored);
  });

  test.each([[""], ["abc"], ["-1"], ["1e3"], ["1,5"], ["3."]])("%j is not a price", (typed) => {
    expect(perMillionToPerToken(typed)).toBeNull();
  });
});

describe("per token to per million", () => {
  test.each([
    ["0.000003", "3"],
    ["0.00000025", "0.25"],
    ["0.0000125", "12.5"],
    ["1", "1000000"],
    ["0", "0"],
  ])("%s reads %s", (stored, shown) => {
    expect(perTokenToPerMillion(stored)).toBe(shown);
  });

  test("a price survives the round trip exactly", () => {
    for (const typed of ["0.07", "2.5", "18.75", "0.000001", "123456.789"]) {
      expect(perTokenToPerMillion(perMillionToPerToken(typed)!)).toBe(typed);
    }
  });
});
