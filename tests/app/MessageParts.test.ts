import { describe, expect, test } from "bun:test";

import { CONTEXT_REFERENCE_KINDS } from "@agent-harness/core/ContextReferenceKind";
import { AiMessage, Message } from "@agent-harness/protocol/wire/Views";
import { skillsOf, textOf } from "@agent-harness/app/feed/Reducer";
import { textOfEntry } from "@agent-harness/app/features/chat/useQueue";

const note = { kind: "text", text: '<note name="n">x</note>' };
const typed = { kind: "text", text: "use $a and $b" };
const skill = (name: string) => ({ kind: "text", text: `\n\n[Skill: ${name}]\nbody\n[/Skill]`, source: { kind: "skill", name } });

describe("reading a stored message", () => {
  test.each<[name: string, message: Record<string, unknown>, text: string, skills: string[]]>([
    ["a user message with a note, the typed text and two skills", { role: "user", content: [note, typed, skill("a"), skill("b")] }, "use $a and $b", ["a", "b"]],
    ["a user message with no skill part", { role: "user", content: [typed] }, "use $a and $b", []],
    ["an assistant message", { role: "assistant", content: [typed] }, "use $a and $b", []],
  ])("%s", (_name, message, text, skills) => {
    expect(textOf(message)).toBe(text);
    expect(skillsOf(message)).toEqual(skills);
  });
});

// The same messages after the wire schemas (`Message` of sessions.transcript and turns.get, `AiMessage` of a queued request): the demo
// backend skips the wire, so only this proves the `source` tag is not stripped on its way to the app.
describe("a message after the wire schema", () => {
  const stored = (content: unknown[]) => ({ id: "m1", turn_id: "t1", sequence: 1, created_at: "2031-05-06T07:08:09Z", message: { role: "user", content } });

  test.each<[name: string, content: unknown[], text: string, skills: string[]]>([
    ["a note, the typed text and a skill", [note, typed, skill("a")], "use $a and $b", ["a"]],
    ["two skills, in order", [typed, skill("b"), skill("a")], "use $a and $b", ["b", "a"]],
    ["no skill", [typed], "use $a and $b", []],
  ])("the transcript keeps the source: %s", (_name, content, text, skills) => {
    const message = Message.parse(stored(content)).message as unknown as Record<string, unknown>;
    expect(textOf(message)).toBe(text);
    expect(skillsOf(message)).toEqual(skills);
  });

  test.each(CONTEXT_REFERENCE_KINDS)("a text part with the source kind %s is accepted and kept", (kind) => {
    const part = { kind: "text", text: "x", source: { kind, name: "n" } };
    expect(Message.parse(stored([part])).message.content[0]).toEqual(part);
  });

  test.each<[name: string, source: unknown]>([
    ["an unknown kind", { kind: "link", name: "n" }],
    ["no name", { kind: "skill" }],
  ])("a source with %s is refused", (_name, source) => {
    expect(Message.safeParse(stored([{ kind: "text", text: "x", source }])).success).toBe(false);
  });

  test.each<[name: string, content: unknown[], text: string]>([
    ["a skill part", [typed, skill("a")], "use $a and $b"],
    ["a note and a skill part", [note, typed, skill("a"), skill("b")], "use $a and $b"],
    ["no skill part", [typed], "use $a and $b"],
  ])("a queued message shows and edits only what was typed: %s", (_name, content, text) => {
    const entry = { content: AiMessage.parse({ role: "user", content }) };
    expect(textOfEntry(entry as never)).toBe(text);
  });
});
