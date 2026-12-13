import { describe, expect, test } from "bun:test";
import { geminiConverter, geminiProfile } from "@agent-harness/core/converters/gemini/index";

describe("a Gemini model id has the abilities of its generation", () => {
  test.each([
    ["gemini-2.0-flash", { thinking: "none", sampling: true, penalties: true, logprobs: true, schemaWithTools: false }],
    ["gemini-2.5-flash", { thinking: "budget", budget: { min: 0, max: 24576, canDisable: true }, logprobs: true }],
    ["models/gemini-2.5-pro", { thinking: "budget", budget: { min: 128, max: 32768, canDisable: false } }],
    ["gemini-2.5-flash-lite", { thinking: "budget", budget: { min: 512, max: 24576, canDisable: true } }],
    ["gemini-3-pro-preview", { thinking: "level", sampling: true, logprobs: false, schemaWithTools: true, requiresSignature: true, minimalLevel: true, xhighLevel: false }],
    ["gemini-3.1-pro", { thinking: "level", sampling: true, xhighLevel: false }],
    ["gemini-3.6-flash", { thinking: "level", sampling: false, penalties: false, xhighLevel: true, minimalLevel: true }],
    ["projects/p/locations/l/publishers/google/models/gemini-4-pro", { thinking: "level", sampling: false, penalties: false, minimalLevel: false, xhighLevel: true }],
  ])("%s", (id, want) => {
    expect(geminiProfile(id)).toMatchObject(want);
  });

  test("anything else is not Gemini", () => {
    expect(geminiProfile("gpt-5")).toBeNull();
    expect(geminiProfile("gemini")).toBeNull();
  });
});

describe("supported_parameters follow what the converter really passes", () => {
  const supported = (id: string) => geminiConverter.capabilities({ provider: "google", id }).supportedParameters;

  test.each([
    ["gemini-2.5-flash", ["temperature", "top_k", "frequency_penalty", "logprobs", "reasoning", "seed", "tools"], ["min_p", "repetition_penalty", "logit_bias"]],
    ["gemini-2.0-flash", ["temperature", "logprobs", "tools"], ["reasoning", "reasoning_effort", "include_reasoning"]],
    ["gemini-3-pro-preview", ["temperature", "reasoning", "frequency_penalty"], ["logprobs", "top_logprobs"]],
    ["gemini-3.6-flash", ["reasoning", "tools", "response_format"], ["temperature", "top_p", "top_k", "frequency_penalty", "presence_penalty", "logprobs"]],
    ["palm-2", ["tools", "response_format"], ["temperature", "reasoning"]],
  ])("%s", (id, has, lacks) => {
    has.forEach((name) => expect(supported(id).has(name)).toBe(true));
    lacks.forEach((name) => expect(supported(id).has(name)).toBe(false));
  });
});
