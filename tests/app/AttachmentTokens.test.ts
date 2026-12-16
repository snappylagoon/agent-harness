import { describe, expect, test } from "bun:test";

import { attachmentIndexOf, deletedTokens, findTokens, reconcileEdit, removeAttachmentToken, renumber, tokenInsertion } from "@agent-harness/app/features/editor/AttachmentTokens";

describe("findTokens", () => {
  test.each([
    ["", []],
    ["no token [Image] #1 [image #1]", []],
    ["[Image #1]", [{ from: 0, to: 10, number: 1 }]],
    ["a [Image #2] b [Image #10]", [{ from: 2, to: 12, number: 2 }, { from: 15, to: 26, number: 10 }]],
  ])("%j", (text, expected) => expect(findTokens(text)).toEqual(expected));
});

describe("tokenInsertion puts the tokens at the range with a space around them as needed", () => {
  test.each([
    ["", 0, 0, [1], "[Image #1] ", 11],
    ["hi", 2, 2, [1], " [Image #1] ", 14],
    ["hi ", 3, 3, [1], "[Image #1] ", 14],
    ["hi there", 2, 2, [1], " [Image #1]", 13],
    ["hi there", 3, 3, [1], "[Image #1] ", 14],
    ["a b", 1, 2, [1, 2], " [Image #1] [Image #2] ", 24],
    ["a\nb", 2, 2, [3], "[Image #3] ", 13],
  ])("%j [%i,%i) %j", (text, from, to, numbers, insert, caret) => expect(tokenInsertion(text, from, to, numbers)).toEqual({ insert, caret }));
});

describe("renumber moves the tokens above a removed number down", () => {
  test.each([
    ["[Image #1] [Image #2] [Image #3]", [2], "[Image #1] [Image #2] [Image #2]"],
    ["[Image #1] [Image #4]", [1, 2], "[Image #1] [Image #2]"],
    ["[Image #1] x", [3], "[Image #1] x"],
    ["[Image #3] [Image #3]", [1], "[Image #2] [Image #2]"],
  ])("%j without %j", (text, removed, expected) => expect(renumber(text, removed)).toBe(expected));
});

describe("removeAttachmentToken removes the token with one space and renumbers the rest", () => {
  test.each([
    ["a [Image #1] b", 1, "a b"],
    ["a [Image #1]", 1, "a"],
    ["[Image #1] b", 1, "b"],
    ["a[Image #1]b", 1, "ab"],
    ["[Image #1] [Image #2] [Image #3]", 2, "[Image #1] [Image #2]"],
    ["[Image #1] [Image #2]", 1, "[Image #1]"],
    ["no token", 1, "no token"],
  ])("%j, number %i", (text, number, expected) => expect(removeAttachmentToken(text, number)).toBe(expected));
});

describe("deletedTokens", () => {
  test.each([
    ["a [Image #1]", "a ", [1]],
    ["[Image #1] [Image #2]", "[Image #2]", [1]],
    ["[Image #1] [Image #1]", "[Image #1]", []],
    ["a", "a [Image #1]", []],
    ["[Image #2] [Image #1]", "", [1, 2]],
  ])("%j to %j", (previous, next, expected) => expect(deletedTokens(previous, next)).toEqual(expected));
});

describe("attachmentIndexOf maps a token number to the row", () => {
  test.each([
    [1, 3, 0],
    [3, 3, 2],
    [4, 3, null],
    [0, 3, null],
  ])("number %i of %i", (number, count, expected) => expect(attachmentIndexOf(number, count)).toBe(expected));
});

describe("reconcileEdit: a token deleted by hand takes its attachment", () => {
  test.each([
    ["typing", "a [Image #1]", "ab [Image #1]", 1, "ab [Image #1]", []],
    ["delete the first of two", "[Image #1] [Image #2]", " [Image #2]", 2, " [Image #1]", [0]],
    ["delete a token no attachment has", "x [Image #5] [Image #6]", "x  [Image #6]", 2, "x  [Image #6]", []],
    ["delete both", "[Image #1][Image #2]", "", 2, "", [0, 1]],
  ])("%s", (_name, previous, next, count, text, removed) => expect(reconcileEdit(previous, next, count)).toEqual({ text, removed }));
});
