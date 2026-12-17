import { describe, expect, test } from "bun:test";

import { skillsOf, textOf } from "@agent-harness/app/feed/Reducer";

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
