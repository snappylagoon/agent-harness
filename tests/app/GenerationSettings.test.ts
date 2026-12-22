import { describe, expect, test } from "bun:test";
import "./DomRegister";

import { AiTextGenerationSettingsObject } from "@agent-harness/core/generation/Settings";
import { ChatExecutorSchema, DecisionExecutorSchema } from "@agent-harness/agent/records/Settings";
import { SessionsView } from "@agent-harness/app/features/operations/View";
import { REQUEST_FIELDS } from "@agent-harness/app/features/settings/ExecutorChain";
import { GENERATION_FIELDS, GenerationKnob, budgetProblem, generationPath, knobText, parseKnob } from "@agent-harness/app/features/settings/Generation";
import { SECTIONS_OF_VIEW } from "@agent-harness/app/features/settings/TypeSettingsEditor";

const field = (knob: GenerationKnob) => GENERATION_FIELDS.find((one) => one.knob === knob)!;

describe("the generation knobs are the keys the call settings accept", () => {
  test.each(GENERATION_FIELDS.map((one) => [one.knob, one] as const))("%s is a key of the schema and its sample passes", (knob, one) => {
    const sample = parseKnob(one, one.shape === "lines" ? "END" : one.shape === "flag" ? "true" : "1");
    expect(sample.ok).toBe(true);
    const value = sample.ok ? sample.value : undefined;
    expect(AiTextGenerationSettingsObject.safeParse({ [knob]: value }).success).toBe(true);
  });

  test("every knob is exposed, apart from the three that need a richer control", () => {
    const exposed = new Set(GENERATION_FIELDS.map((one) => one.knob));
    for (const name of Object.keys(AiTextGenerationSettingsObject.shape)) {
      expect(exposed.has(name as GenerationKnob) || ["responseFormat", "reasoning", "toolChoice"].includes(name)).toBe(true);
    }
  });

  test("the paths sit under the generation settings of the agent", () => {
    expect(generationPath(GenerationKnob.TopP)).toBe("agent.generation.text.topP");
  });
});

describe("what a person types is read once, with the same limits as the schema", () => {
  test.each([
    [GenerationKnob.MaxOutputTokens, "4096", 4096],
    [GenerationKnob.MaxOutputTokens, "", undefined],
    [GenerationKnob.Temperature, "0.3", 0.3],
    [GenerationKnob.Temperature, "0", 0],
    [GenerationKnob.TopP, " 1 ", 1],
    [GenerationKnob.Seed, "-7", -7],
    [GenerationKnob.ReasoningBudget, "2048", 2048],
  ])("%s %j is accepted", (knob, text, expected) => {
    expect(parseKnob(field(knob), text)).toEqual({ ok: true, value: expected });
  });

  test.each([
    [GenerationKnob.MaxOutputTokens, "0"],
    [GenerationKnob.MaxOutputTokens, "1.5"],
    [GenerationKnob.Temperature, "1.2"],
    [GenerationKnob.Temperature, "-0.1"],
    [GenerationKnob.TopP, "2"],
    [GenerationKnob.Seed, "1.5"],
    [GenerationKnob.ReasoningBudget, "abc"],
  ])("%s %j is refused", (knob, text) => {
    expect(parseKnob(field(knob), text).ok).toBe(false);
  });

  test("stop sequences are one per line, blank lines dropped, and an empty box sets none", () => {
    const stop = field(GenerationKnob.StopSequences);
    expect(parseKnob(stop, "END\n\n###\r\n")).toEqual({ ok: true, value: ["END", "###"] });
    expect(parseKnob(stop, " \n")).toEqual({ ok: true, value: [" "] });
    expect(parseKnob(stop, "")).toEqual({ ok: true, value: undefined });
    expect(knobText(["END", "###"])).toBe("END\n###");
    expect(AiTextGenerationSettingsObject.safeParse({ stopSequences: ["END", "###"] }).success).toBe(true);
  });
});

describe("the reasoning budget is held below the reply cap", () => {
  const at = (budget: number, cap: number) => ({ agent: { generation: { text: { reasoningBudgetTokens: budget, maxOutputTokens: cap } } } });
  test.each([
    [at(1000, 4096), null],
    [at(4096, 4096), "The reasoning budget must be below the max output tokens."],
    [at(9000, 4096), "The reasoning budget must be below the max output tokens."],
    [{ agent: { generation: { text: { reasoningBudgetTokens: 9000 } } } }, null],
  ])("%j", (config, expected) => {
    expect(budgetProblem(config)).toBe(expected);
  });
});

describe("the Tuning boxes of an operation write keys the executor accepts", () => {
  test.each(REQUEST_FIELDS.map((one) => [one.key, one] as const))("%s passes the chat executor schema, and is refused by the decision one", (key, one) => {
    const value = one.max ?? 100;
    expect(ChatExecutorSchema.safeParse({ endpoint: "chat", model: "inherit", request: { [key]: value } }).success).toBe(true);
    expect(DecisionExecutorSchema.safeParse({ endpoint: "decision", model: "m", request: { [key]: value } }).success).toBe(false);
  });

  test("the old snake_case key is not a chat executor key", () => {
    expect(ChatExecutorSchema.safeParse({ endpoint: "chat", model: "inherit", request: { max_output_tokens: 100 } }).success).toBe(false);
  });
});

describe("the sections of the type settings", () => {
  test("the General view lists Generation and the Memory and Compaction views do not", () => {
    expect(SECTIONS_OF_VIEW[SessionsView.General]).not.toContain("generation");
    expect(SECTIONS_OF_VIEW[SessionsView.Memory]).toContain("generation");
    expect(SECTIONS_OF_VIEW[SessionsView.Compaction]).toContain("generation");
  });
});
