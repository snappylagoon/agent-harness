import { describe, expect, test } from "bun:test";

import { AiRole, aiIsNotePart, aiMessageText } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";

// Which parts of a message are host turn notes: the whole leading run of note-shaped texts, never the last part.

const note = (name: string) => ({ kind: "text", text: `<note name="${name}">x</note>` });
const words = { kind: "text", text: "hello" };
const message = (role: AiRole, content: object[]): AiMessage => ({ role, content }) as unknown as AiMessage;

describe("turn note parts", () => {
  const cases: ReadonlyArray<[string, AiRole, object[], boolean[], string]> = [
    ["two notes then words", AiRole.USER, [note("a"), note("b"), words], [true, true, false], "hello"],
    ["one note then words", AiRole.USER, [note("a"), words], [true, false], "hello"],
    ["only a note keeps it", AiRole.USER, [note("a")], [false], '<note name="a">x</note>'],
    ["only notes keep the last", AiRole.USER, [note("a"), note("b")], [true, false], '<note name="b">x</note>'],
    ["words first hides none", AiRole.USER, [words, note("a")], [false, false], 'hello\n<note name="a">x</note>'],
    ["an assistant hides none", AiRole.ASSISTANT, [note("a"), words], [false, false], '<note name="a">x</note>\nhello'],
  ];
  test.each(cases)("%s", (_label, role, content, hidden, text) => {
    const m = message(role, content);
    expect(content.map((_part, index) => aiIsNotePart(m, index))).toEqual(hidden);
    expect(aiMessageText(m)).toBe(text);
  });
});
