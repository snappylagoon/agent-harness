import { describe, expect, test } from "bun:test";

import { UserPromptOrigin } from "@agent-harness/kernel";
import { UserPromptRefused, parseUserPromptFile } from "@agent-harness/plugin-prompts";


const hintOf = (front: string): string | undefined =>
  parseUserPromptFile(`---\ndescription: d\n${front}\n---\nDo it`, "x.md", [], "x", UserPromptOrigin.Plugin).entry.argumentHint;

describe("argument-hint of a user prompt file", () => {
  test.each<[what: string, front: string, expected: string]>([
    ["a quoted string", 'argument-hint: "[focus]"', "[focus]"],
    ["a bare [word], which YAML reads as a list", "argument-hint: [focus]", "[focus]"],
    ["a bare list of words", "argument-hint: [name, kind]", "[name, kind]"],
    ["a list with a number", "argument-hint: [3]", "[3]"],
  ])("%s", (_what, front, expected) => {
    expect(hintOf(front)).toBe(expected);
  });

  test("a mapping is still refused", () => {
    expect(() => hintOf("argument-hint: { a: 1 }")).toThrow(UserPromptRefused);
  });
});
