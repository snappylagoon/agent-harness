import { describe, expect, test } from "bun:test";

import { CommandOrigin } from "@agent-harness/kernel";
import { CommandRefused, parseCommandFile } from "@agent-harness/plugin-commands";


const hintOf = (front: string): string | undefined => parseCommandFile(`---\ndescription: d\n${front}\n---\nDo it`, "x.md", [], "x", CommandOrigin.Plugin).entry.argumentHint;

describe("argument-hint of a command file", () => {
  test.each<[what: string, front: string, expected: string]>([
    ["a quoted string", 'argument-hint: "[focus]"', "[focus]"],
    ["a bare [word], which YAML reads as a list", "argument-hint: [focus]", "[focus]"],
    ["a bare list of words", "argument-hint: [name, kind]", "[name, kind]"],
    ["a list with a number", "argument-hint: [3]", "[3]"],
  ])("%s", (_what, front, expected) => {
    expect(hintOf(front)).toBe(expected);
  });

  test("a mapping is still refused", () => {
    expect(() => hintOf("argument-hint: { a: 1 }")).toThrow(CommandRefused);
  });
});
