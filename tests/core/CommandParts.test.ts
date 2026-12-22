import { describe, expect, test } from "bun:test";

import { AiMessageSchema, aiIsDisplayOnlyPart, aiMessageForModel, aiMessageModelText, aiMessageSentText, aiMessageSkills, aiMessageText } from "@agent-harness/core";
import { EmbeddingSkipReason, embeddingInputsOf } from "@agent-harness/core/EmbeddingInputs";
import { textInEmbeddingOut } from "@agent-harness/core/models/Capabilities";
import { transcript } from "@agent-harness/core/operations/Inputs";
import { partTokens, roughMessageTokens } from "@agent-harness/core/Tokens";
import { TEXT_SOURCE_KINDS } from "@agent-harness/protocol/TextSourceKind";


const line = { kind: "text", text: "/review src/a.ts", source: { kind: "command_line", name: "review" } };
const expansion = { kind: "text", text: "Review the changes. src/a.ts", source: { kind: "command", name: "review" } };
const promptPart = { kind: "text", text: "\n\n[Prompt: review]\nReview the changes.\n[/Prompt]", source: { kind: "prompt", name: "review" } };
const skill = { kind: "text", text: "\n\n[Skill: a]\nDo a.\n[/Skill]", source: { kind: "skill", name: "a" } };
const plain = { kind: "text", text: "Review the changes. src/a.ts" };
const note = { kind: "text", text: '<note name="n">x</note>' };
const message = (...content: object[]) => AiMessageSchema.parse({ id: "m1", role: "user", content });

describe("one message read five ways", () => {
  test.each<[name: string, content: object[], shown: string, modelText: string, sent: string, skills: number]>([
    ["a command", [line, expansion], "/review src/a.ts", "Review the changes. src/a.ts", "Review the changes. src/a.ts", 0],
    ["a command and a skill", [line, expansion, skill], "/review src/a.ts", "Review the changes. src/a.ts", `Review the changes. src/a.ts${skill.text}`, 1],
    ["a note and a command", [note, line, expansion], "/review src/a.ts", "Review the changes. src/a.ts", "Review the changes. src/a.ts", 0],
    ["a message from before (one plain part)", [plain], "Review the changes. src/a.ts", "Review the changes. src/a.ts", "Review the changes. src/a.ts", 0],
    ["a skill and no command", [{ kind: "text", text: "hi" }, skill], "hi", "hi", `hi${skill.text}`, 1],
    ["a prompt pill and a skill", [{ kind: "text", text: "!review $a" }, promptPart, skill], "!review $a", `!review $a\n${promptPart.text}`, `!review $a\n${promptPart.text}${skill.text}`, 1],
  ])("%s", (_name, content, shown, modelText, sent, skills) => {
    const one = message(...content);
    expect(aiMessageText(one)).toBe(shown);
    expect(aiMessageModelText(one)).toBe(modelText);
    expect(aiMessageSentText(one)).toBe(sent);
    expect(aiMessageSkills(one)).toHaveLength(skills);
  });

  test("the command's expansion is not a skill: the skill list never names it", () => {
    expect(aiMessageSkills(message(line, expansion)).map((part) => part.source?.name)).toEqual([]);
  });
});

describe("what the model is sent", () => {
  test("a message without the typed line or references, the same object when there is none", () => {
    expect(aiMessageForModel(message(line, expansion)).content).toEqual(message(expansion).content);
    const withRefs = AiMessageSchema.parse({ id: "m1", role: "user", content: [plain], references: [{ kind: "prompt", id: "review" }] });
    expect(aiMessageForModel(withRefs).references).toBeUndefined();
    const kept = message(plain, skill);
    expect(aiMessageForModel(kept)).toBe(kept);
  });

  test.each<[name: string, part: object, display: boolean]>([
    ["the typed line", line, true],
    ["the expansion", expansion, false],
    ["a skill body", skill, false],
    ["plain text", plain, false],
  ])("%s: display only is %p, and it costs tokens only when it is not", (_name, part, display) => {
    const one = message(part, { kind: "text", text: "x" }).content[0]!;
    expect(aiIsDisplayOnlyPart(one)).toBe(display);
    expect(partTokens(one) === 0).toBe(display);
  });

  test("the typed line costs the model nothing", () => {
    expect(roughMessageTokens(message(line, expansion))).toBe(roughMessageTokens(message(plain)));
  });
});

describe("search and operations", () => {
  test("the typed line is indexed for search; prompt and command expansions are skipped", () => {
    const done = embeddingInputsOf(message(line, expansion), textInEmbeddingOut({ inputTokens: 100, dimensions: [256] }));
    expect(done.inputs.map((one) => one.input)).toEqual(["/review src/a.ts"]);
    expect(done.skipped).toEqual([{ partIndex: 1, kind: "text", reason: EmbeddingSkipReason.CommandExpansion }]);
    const promptDone = embeddingInputsOf(message({ kind: "text", text: "!review src/a.ts" }, promptPart), textInEmbeddingOut({ inputTokens: 100, dimensions: [256] }));
    expect(promptDone.inputs.map((one) => one.input)).toEqual(["!review src/a.ts"]);
    expect(promptDone.skipped).toEqual([{ partIndex: 1, kind: "text", reason: EmbeddingSkipReason.PromptExpansion }]);
  });

  test("the transcript an operation reads notes prompt and skill blocks concisely", () => {
    expect(transcript([message(line, expansion, skill)])).toBe("[m1] user: Review the changes. src/a.ts (loaded the skill a)");
    expect(transcript([message({ kind: "text", text: "!review" }, promptPart, skill)])).toBe("[m1] user: !review (used the prompt review) (loaded the skill a)");
    expect(transcript([message(plain)])).toBe("[m1] user: Review the changes. src/a.ts");
  });
});

describe("the wire strings", () => {
  test("the kinds of a text source", () => {
    expect([...TEXT_SOURCE_KINDS]).toEqual(["skill", "prompt", "command", "command_line"]);
  });

  test.each(["file", "folder", "link"])("a source kind %s is refused", (kind) => {
    expect(AiMessageSchema.safeParse({ role: "user", content: [{ kind: "text", text: "x", source: { kind, name: "n" } }] }).success).toBe(false);
  });
});
