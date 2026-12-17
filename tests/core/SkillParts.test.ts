import { describe, expect, test } from "bun:test";

import { AiMessageSchema, aiMessageSentText, aiMessageSkills, aiMessageText } from "@agent-harness/core";
import { EmbeddingSkipReason, embeddingInputsOf } from "@agent-harness/core/EmbeddingInputs";
import { textInEmbeddingOut } from "@agent-harness/core/models/Capabilities";
import { transcript } from "@agent-harness/core/operations/Inputs";

// A text part with a `source` is a skill body the host added: sent to the model, not what the person typed.

const skill = { kind: "text", text: "\n\n[Skill: a]\nDo a.\n[/Skill]", source: { kind: "skill", name: "a" } };
const message = AiMessageSchema.parse({ role: "user", content: [{ kind: "text", text: "hi $a" }, skill] });

describe("a text part with a skill source", () => {
  test("it is not embedded for search: the typed text is, the body is skipped", () => {
    const done = embeddingInputsOf(message, textInEmbeddingOut({ inputTokens: 100, dimensions: [256] }));
    expect(done.inputs.map((one) => one.input)).toEqual(["hi $a"]);
    expect(done.skipped).toEqual([{ partIndex: 1, kind: "text", reason: EmbeddingSkipReason.SkillBody }]);
  });

  test("the transcript an operation reads (facts, summary) names the skill and does not repeat the body", () => {
    expect(transcript([AiMessageSchema.parse({ id: "m1", role: "user", content: [{ kind: "text", text: "hi $a" }, skill] })])).toBe("[m1] user: hi $a (loaded the skill a)");
  });

  test("a person reads the typed text only; the model is sent both; the helper returns the sourced part", () => {
    expect(aiMessageText(message)).toBe("hi $a");
    expect(aiMessageSentText(message)).toBe(`hi $a${skill.text}`);
    expect(aiMessageSkills(message).map((part) => part.source)).toEqual([{ kind: "skill", name: "a" }]);
  });

  test("an unsourced text part round-trips with no source key", () => {
    const plain = AiMessageSchema.parse({ role: "user", content: [{ kind: "text", text: "hi" }] });
    expect(JSON.stringify(AiMessageSchema.parse(JSON.parse(JSON.stringify(plain))).content)).toBe('[{"kind":"text","text":"hi"}]');
  });
});
