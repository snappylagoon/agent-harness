import { describe, expect, test } from "bun:test";
import { insertPhraseAt, mapCaret, resolveTranscriptCommit, type DraftEdit, type TranscriptCommit } from "@agent-harness/app/features/dictation/Commit";

const insert = (draft: string, caret: number): TranscriptCommit => ({ kind: "insert", draft, caret });

test.each<[string, string, number, DraftEdit[], string, string, number]>([
  ["caret in the middle", "hello world", 5, [], "big", "hello big world", 9],
  ["between two words", "ab", 1, [], "x", "a x b", 4],
  ["start of draft", "world", 0, [], "hi", "hi world", 3],
  ["empty draft, text trimmed", "", 0, [], "  hi  ", "hi", 2],
  ["end after whitespace", "hello ", 6, [], "hi", "hello hi", 8],
  ["edit before the caret shifts it", "XXhello world", 5, [{ start: 0, deleted: 0, inserted: 2 }], "big", "XXhello big world", 11],
  ["edit after the caret leaves it", "hello worldabc", 5, [{ start: 11, deleted: 0, inserted: 3 }], "big", "hello big worldabc", 9],
  ["insertion at the caret leaves it", "hello!! world", 5, [{ start: 5, deleted: 0, inserted: 2 }], "big", "hello big!! world", 9],
  ["edit spanning the caret clamps to its start", "hello  world", 8, [{ start: 6, deleted: 5, inserted: 0 }], "big", "hello big world", 9],
  ["edits that cancel out", "hello world", 5, [{ start: 0, deleted: 0, inserted: 3 }, { start: 0, deleted: 3, inserted: 0 }], "big", "hello big world", 9],
  ["CJK on the left", "你好", 2, [], "world", "你好world", 7],
  ["CJK on the right", "你好", 0, [], "hi", "hi你好", 2],
  ["CJK on both sides", "你好世界", 2, [], "ok", "你好ok世界", 4],
  ["CJK text after a word", "hello", 5, [], "你好", "hello你好", 7],
  ["after an opening quote", 'say "', 5, [], "hi", 'say "hi', 7],
  ["after an opening bracket", "(", 1, [], "x", "(x", 2],
  ["before a closing bracket", "a)", 1, [], "b", "a b)", 3],
  ["astral character on the left", "\u{1F600}", 2, [], "hi", "\u{1F600} hi", 5],
  ["astral character on the right", "\u{1F600}", 0, [], "hi", "hi \u{1F600}", 3],
  ["caret past the end is clamped", "ab", 10, [], "x", "ab x", 4],
])("insert: %s", (_name, draft, caret, edits, text, expectedDraft, expectedCaret) => {
  expect(resolveTranscriptCommit({ draft, caret, edits, text, sessionChanged: false })).toEqual(insert(expectedDraft, expectedCaret));
});

test.each<[string, string, string, boolean, TranscriptCommit]>([
  ["empty text", "abc", "", false, { kind: "noop" }],
  ["whitespace-only text", "abc", " \n\t ", true, { kind: "noop" }],
  ["session changed", "abc", " hi ", true, { kind: "clipboard", text: "hi" }],
  ["box cleared while recording", "", " hi ", false, { kind: "clipboard", text: "hi" }],
])("no insert: %s", (_name, draft, text, sessionChanged, expected) => {
  expect(resolveTranscriptCommit({ draft, caret: 3, edits: [], text, sessionChanged })).toEqual(expected);
});

test("mapCaret applies edits in order", () => {
  expect(mapCaret(5, [{ start: 0, deleted: 0, inserted: 4 }, { start: 20, deleted: 2, inserted: 0 }])).toBe(9);
});

describe("insertPhraseAt", () => {
  test.each([
    ["into an empty draft", "", 0, "Hello", { draft: "Hello", caret: 5, start: 0, end: 5 }],
    ["after a word: a space before", "go", 2, "now", { draft: "go now", caret: 6, start: 2, end: 6 }],
    ["before a word: a space after, left out of the span", "tail", 0, "head", { draft: "head tail", caret: 5, start: 0, end: 4 }],
    ["a closing mark needs no space", "go", 2, ",", { draft: "go,", caret: 3, start: 2, end: 3 }],
    ["the text is trimmed", "", 0, "  hi  ", { draft: "hi", caret: 2, start: 0, end: 2 }],
    ["the index is clamped", "ab", 9, "c", { draft: "ab c", caret: 4, start: 2, end: 4 }],
  ])("%s", (_n, draft, at, text, expected) => {
    expect(insertPhraseAt(draft, at, text)).toEqual(expected);
  });
});
