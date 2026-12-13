import { describe, expect, test } from "bun:test";
import type { ChatRequest } from "@agent-harness/core/converters/Converter";
import { geminiConverter } from "@agent-harness/core/converters/gemini/index";
import type { Param } from "@agent-harness/core/converters/Policy";

import { agreementProblems } from "../Support";
import { sequentialIds } from "../WireSupport";

const BASE: ChatRequest = { messages: [{ role: "user", content: "hi" }] };
const TOOL = { type: "function" as const, function: { name: "f", parameters: { type: "object" } } };
const SCHEMA = { type: "json_schema" as const, json_schema: { name: "s", schema: { type: "object" } } };

const G2 = "gemini-2.0-flash"; // no thinking
const G25 = "gemini-2.5-flash"; // thinks by budget
const G25_PRO = "gemini-2.5-pro"; // cannot turn thinking off
const G3 = "gemini-3-pro-preview"; // thinks by level, logprobs refused
const G36 = "gemini-3.6-flash"; // sampling ignored, penalties an error
const G4 = "gemini-4-pro"; // no MINIMAL level

const context = (model: string, requireParameters: boolean) => ({ model: { provider: "google", id: model }, policy: { requireParameters }, media: new Map(), ids: sequentialIds() });

function convert(patch: Partial<ChatRequest>, model: string, requireParameters = false, media = new Map<string, { mediaType: string; base64: string }>()) {
  return geminiConverter.toProviderRequest({ ...BASE, ...patch }, { ...context(model, requireParameters), media });
}

describe("a hint field: dropped and reported, refused when require_parameters is true", () => {
  test.each([
    ["min_p", { min_p: 0.1 }, G25],
    ["logit_bias", { logit_bias: { "1": 2 } }, G25],
    ["repetition_penalty", { repetition_penalty: 1.2 }, G25],
    ["temperature on 3.6", { temperature: 0.3 }, G36],
    ["top_k on 3.6", { top_k: 5 }, G36],
    ["frequency_penalty on 3.6", { frequency_penalty: 0.4 }, G36],
    ["prediction", { prediction: { type: "content" as const, content: "x" } }, G25],
    ["metadata", { metadata: { k: "v" } }, G25],
    ["a server tool", { tools: [{ type: "openrouter:datetime" } as never] }, G25],
    ["service_tier scale", { service_tier: "scale" as const }, G25],
  ])("%s", (_name, patch, model) => {
    const lenient = convert(patch, model);
    expect(lenient.ok && lenient.value.report.dropped.length).toBeGreaterThan(0);
    expect(convert(patch, model, true).ok).toBe(false);
  });
});

describe("a field that would change the answer is refused whatever require_parameters says", () => {
  test.each([
    ["logprobs on Gemini 3", { logprobs: true }, G3],
    ["grammar output", { response_format: { type: "grammar" as const, grammar: "root ::= x" } }, G25],
    ["python output", { response_format: { type: "python" as const } }, G25],
    ["image output", { modalities: ["text", "image"] as ("text" | "image")[] }, G25],
    ["a forced tool with no tools", { tool_choice: "required" as const }, G25],
    ["a schema and tools together on 2.5", { tools: [TOOL], response_format: SCHEMA }, G25],
    ["an image URL nobody resolved", { messages: [{ role: "user" as const, content: [{ type: "image_url" as const, image_url: { url: "https://example.com/a.png" } }] }] }, G25],
    ["a video URL nobody resolved", { messages: [{ role: "user" as const, content: [{ type: "video_url" as const, video_url: { url: "https://example.com/v.mp4" } }] }] }, G25],
    ["audio in a format Gemini does not read", { messages: [{ role: "user" as const, content: [{ type: "input_audio" as const, input_audio: { data: "x", format: "wma" } }] }] }, G25],
    ["a tool result for a call nobody made", { messages: [{ role: "user" as const, content: "hi" }, { role: "tool" as const, tool_call_id: "x", content: "y" }] }, G25],
    ["a tool name that starts with a digit", { tools: [{ type: "function" as const, function: { name: "1f" } }] }, G25],
    ["tool arguments that are not an object", { messages: [{ role: "assistant" as const, content: null, tool_calls: [{ id: "1", type: "function" as const, function: { name: "f", arguments: "[1]" } }] }] }, G25],
    ["an effort on a model that cannot think", { reasoning: { effort: "high" as const } }, G2],
    ["an effort on an id that is not Gemini", { reasoning: { effort: "high" as const } }, "palm-2"],
    ["a token budget on a level generation", { reasoning: { max_tokens: 2000 } }, G3],
    ["no messages", { messages: [] }, G25],
  ])("%s", (_name, patch, model) => {
    for (const requireParameters of [false, true]) {
      expect(convert(patch as Partial<ChatRequest>, model, requireParameters).ok).toBe(false);
    }
  });
});

describe("effort maps to the generation's way of thinking", () => {
  const level = (model: string, reasoning: NonNullable<ChatRequest["reasoning"]>) => {
    const result = convert({ reasoning }, model);
    return result.ok ? result.value.body.generationConfig?.["thinkingConfig"] : undefined;
  };

  test.each([
    ["2.5: minimal is a budget of 512", G25, { effort: "minimal" as const }, { includeThoughts: true, thinkingBudget: 512 }],
    ["2.5: high is a budget of 24576", G25, { effort: "high" as const }, { includeThoughts: true, thinkingBudget: 24576 }],
    ["2.5 pro: max is clamped to the 32768 it can take", G25_PRO, { effort: "max" as const }, { includeThoughts: true, thinkingBudget: 32768 }],
    ["2.5 flash: max is clamped to 24576", G25, { effort: "max" as const }, { includeThoughts: true, thinkingBudget: 24576 }],
    ["2.5: a budget is passed, clamped to the model's floor", G25_PRO, { max_tokens: 50 }, { includeThoughts: true, thinkingBudget: 128 }],
    ["2.5: -1 is the dynamic budget", G25, { max_tokens: -1 }, { includeThoughts: true, thinkingBudget: -1 }],
    ["2.5 flash: off is a budget of 0", G25, { enabled: false }, { includeThoughts: false, thinkingBudget: 0 }],
    ["2.5 pro: off cannot be 0, it is the floor", G25_PRO, { effort: "none" as const }, { includeThoughts: false, thinkingBudget: 128 }],
    ["2.5: exclude keeps the budget and hides the thoughts", G25, { effort: "low" as const, exclude: true }, { includeThoughts: false, thinkingBudget: 1024 }],
    ["3: minimal is MINIMAL", G3, { effort: "minimal" as const }, { includeThoughts: true, thinkingLevel: "MINIMAL" }],
    ["3: xhigh has no level yet and is HIGH", G3, { effort: "xhigh" as const }, { includeThoughts: true, thinkingLevel: "HIGH" }],
    ["3.6: max is XHIGH", G36, { effort: "max" as const }, { includeThoughts: true, thinkingLevel: "XHIGH" }],
    ["4: minimal has no level and is LOW", G4, { effort: "minimal" as const }, { includeThoughts: true, thinkingLevel: "LOW" }],
    ["3: off is the lowest level", G3, { effort: "none" as const }, { includeThoughts: false, thinkingLevel: "MINIMAL" }],
    ["4: off is LOW", G4, { enabled: false }, { includeThoughts: false, thinkingLevel: "LOW" }],
    ["a reasoning object with no effort only asks for the thoughts", G3, {}, { includeThoughts: true }],
  ])("%s", (_name, model, reasoning, want) => {
    expect(level(model, reasoning)).toEqual(want);
  });
});

describe("what the model lists is what the converter passes", () => {
  const PROBES: { param: Param; request: ChatRequest }[] = [
    { param: "temperature", request: { ...BASE, temperature: 0.3 } },
    { param: "top_p", request: { ...BASE, top_p: 0.9 } },
    { param: "top_k", request: { ...BASE, top_k: 5 } },
    { param: "seed", request: { ...BASE, seed: 3 } },
    { param: "min_p", request: { ...BASE, min_p: 0.1 } },
    { param: "frequency_penalty", request: { ...BASE, frequency_penalty: 0.5 } },
    { param: "presence_penalty", request: { ...BASE, presence_penalty: 0.5 } },
    { param: "stop", request: { ...BASE, stop: ["x"] } },
    { param: "max_tokens", request: { ...BASE, max_tokens: 50 } },
    { param: "tools", request: { ...BASE, tools: [TOOL] } },
    { param: "tool_choice", request: { ...BASE, tools: [TOOL], tool_choice: "auto" } },
    { param: "response_format", request: { ...BASE, response_format: { type: "json_object" } } },
    { param: "reasoning", request: { ...BASE, reasoning: { effort: "low" } } },
    { param: "reasoning_effort", request: { ...BASE, reasoning_effort: "low" } },
  ];

  test.each([G2, G25, G25_PRO, G3, G36, G4, "palm-2"])("%s", (model) => {
    const ctx = context(model, false);
    expect(agreementProblems(geminiConverter, ctx.model, PROBES, ctx)).toEqual([]);
  });
});

describe("logprobs", () => {
  test("are asked as responseLogprobs, with the top count clamped to 20", () => {
    const result = convert({ logprobs: true, top_logprobs: 5 }, G25);
    expect(result.ok && result.value.body.generationConfig).toMatchObject({ responseLogprobs: true, logprobs: 5 });
  });
});
