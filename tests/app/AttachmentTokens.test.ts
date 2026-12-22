import { describe, expect, test } from "bun:test";

import { AttachmentTokenKind, attachmentLinkToken, remapAttachmentIds, removeAttachmentById, removeAttachmentToken, renumber, tokenInsertion } from "@agent-harness/app/features/editor/AttachmentTokens";

describe("tokenInsertion puts the tokens at the range with a space around them as needed", () => {
  test.each([
    ["", 0, 0, [1], "[Image #1] ", 11],
    ["hi", 2, 2, [1], " [Image #1] ", 14],
    ["hi ", 3, 3, [1], "[Image #1] ", 14],
    ["hi there", 2, 2, [1], " [Image #1]", 13],
    ["hi there", 3, 3, [1], "[Image #1] ", 14],
    ["a b", 1, 2, [1, 2], " [Image #1] [Image #2] ", 24],
    ["a\nb", 2, 2, [3], "[Image #3] ", 13],
    ["see ", 4, 4, [{ number: 1, kind: AttachmentTokenKind.File }], "[File #1] ", 14],
  ])("%j [%i,%i) %j", (text, from, to, numbers, insert, caret) => expect(tokenInsertion(text, from, to, numbers)).toEqual({ insert, caret }));
});

describe("renumber moves the tokens above a removed number down", () => {
  test.each([
    ["[Image #1] [Image #2] [Image #3]", [2], "[Image #1] [Image #2] [Image #2]"],
    ["[Image #1] [File #2] [File #3]", [1], "[Image #1] [File #1] [File #2]"],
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
    ["[Image #1] [File #2] [File #3]", 2, "[Image #1] [File #2]"],
    ["no token", 1, "no token"],
  ])("%j, number %i", (text, number, expected) => expect(removeAttachmentToken(text, number)).toBe(expected));
});

describe("wikilink attachment tokens", () => {
  const id1 = "3f7cef0d-a240-402d-a52a-706746dce534";
  const id2 = "8b21a9e4-1111-4222-8333-444455556666";

  test("formats image and file attachment wikilinks and removes by exact id without renumbering", () => {
    const img = attachmentLinkToken(id1, "shot.png", AttachmentTokenKind.Image);
    const doc = attachmentLinkToken(id2, "notes [v2].txt", AttachmentTokenKind.File);
    expect(img).toBe(`[Image](image:${id1})`);
    expect(doc).toBe(`[notes \\[v2\\].txt](attachment:${id2})`);
    expect(removeAttachmentById(`look ${img} ${doc} end`, id1)).toBe(`look ${doc} end`);
    expect(remapAttachmentIds(`look ${img} ${doc}`, new Map([[id1, "file_srv_1"], [id2, "file_srv_2"]]))).toBe(
      "look [Image](image:file_srv_1) [notes \\[v2\\].txt](attachment:file_srv_2)",
    );
  });
});
