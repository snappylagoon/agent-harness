import { describe, expect, test } from "bun:test";

import { TEXT_SOURCE_KINDS } from "@agent-harness/protocol/TextSourceKind";
import { AiMessage, Message } from "@agent-harness/protocol/wire/Views";
import { isHiddenContextPart, skillsOf, textOf } from "@agent-harness/app/feed/Reducer";
import { textOfEntry } from "@agent-harness/app/features/chat/useQueue";

const note = { kind: "text", text: '<note name="n">x</note>' };
const typed = { kind: "text", text: "use $a and $b" };
const skill = (name: string) => ({ kind: "text", text: `\n\n[Skill: ${name}]\nbody\n[/Skill]`, source: { kind: "skill", name } });

const commandLine = { kind: "text", text: "/review src/a.ts", source: { kind: "command_line", name: "review" } };
const commandText = { kind: "text", text: "Review the changes. src/a.ts", source: { kind: "command", name: "review" } };

describe("the parts the app hides", () => {
  test.each<[name: string, part: Record<string, unknown>, hidden: boolean]>([
    ["typed text", typed, false],
    ["a skill body", skill("a"), true],
    ["a command's expansion", commandText, true],
    ["the line typed for a command", commandLine, false],
    ["a file", { kind: "file", mediaType: "text/plain" }, false],
  ])("%s: hidden is %p", (_name, part, hidden) => {
    expect(isHiddenContextPart(part)).toBe(hidden);
  });
});

describe("reading a stored message", () => {
  test.each<[name: string, message: Record<string, unknown>, text: string, skills: string[]]>([
    ["a user message with a note, the typed text and two skills", { role: "user", content: [note, typed, skill("a"), skill("b")] }, "use $a and $b", ["a", "b"]],
    ["a user message with no skill part", { role: "user", content: [typed] }, "use $a and $b", []],
    ["an assistant message", { role: "assistant", content: [typed] }, "use $a and $b", []],
    ["a prompt command: the typed line is shown, the expansion is not", { role: "user", content: [commandLine, commandText] }, "/review src/a.ts", []],
    ["a prompt command, a note and a skill", { role: "user", content: [note, commandLine, commandText, skill("a")] }, "/review src/a.ts", ["a"]],
    ["a message from before: the expansion alone is the text", { role: "user", content: [{ kind: "text", text: "Review the changes. src/a.ts" }] }, "Review the changes. src/a.ts", []],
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
    ["a prompt command", [commandLine, commandText], "/review src/a.ts", []],
  ])("the transcript keeps the source: %s", (_name, content, text, skills) => {
    const message = Message.parse(stored(content)).message as unknown as Record<string, unknown>;
    expect(textOf(message)).toBe(text);
    expect(skillsOf(message)).toEqual(skills);
  });

  test.each(TEXT_SOURCE_KINDS)("a text part with the source kind %s is accepted and kept", (kind) => {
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
    ["a prompt command: the typed line, not the expansion", [commandLine, commandText], "/review src/a.ts"],
  ])("a queued message shows and edits only what was typed: %s", (_name, content, text) => {
    const entry = { content: AiMessage.parse({ role: "user", content }) };
    expect(textOfEntry(entry as never)).toBe(text);
  });
});
