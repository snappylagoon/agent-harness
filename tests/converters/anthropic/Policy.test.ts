import { describe, expect, test } from "bun:test";

import { anthropicConverter } from "@agent-harness/core/converters/anthropic/index";
import type { ChatRequest } from "@agent-harness/openrouter";

import type { Param } from "@agent-harness/core/converters/Policy";

import { agreementProblems } from "../Support";
import { sequentialIds } from "../WireSupport";

const BASE: ChatRequest = { messages: [{ role: "user", content: "hi" }] };
const TOOL = { type: "function" as const, function: { name: "f", parameters: { type: "object" } } };

function convert(patch: Partial<ChatRequest>, model: string, requireParameters: boolean) {
  return anthropicConverter.toProviderRequest({ ...BASE, ...patch }, { model: { provider: "anthropic", id: model }, policy: { requireParameters }, media: new Map(), ids: sequentialIds() });
}

const OLD = "claude-sonnet-4-5"; // budget generation: sampling, thinks by budget
const ADAPTIVE = "claude-opus-4-8"; // no sampling, thinks by effort, can be turned off
const ALWAYS = "claude-opus-5-5"; // always thinks

describe("a hint field: dropped and reported, refused when require_parameters is true", () => {
  test.each([
    ["seed", { seed: 1 }, OLD],
    ["min_p", { min_p: 0.1 }, OLD],
    ["logit_bias", { logit_bias: { "1": 2 } }, OLD],
    ["frequency_penalty", { frequency_penalty: 0.4 }, OLD],
    ["temperature on a generation without sampling", { temperature: 0.3 }, ADAPTIVE],
    ["a server tool", { tools: [{ type: "openrouter:datetime" } as never] }, OLD],
    ["service_tier flex", { service_tier: "flex" as const }, OLD],
  ])("%s", (_name, patch, model) => {
    const lenient = convert(patch, model, false);
    expect(lenient.ok && lenient.value.report.dropped.length).toBeGreaterThan(0);
    expect(convert(patch, model, true).ok).toBe(false);
  });

  test("a hint at its neutral value is no drop", () => {
    const result = convert({ frequency_penalty: 0, repetition_penalty: 1, min_p: 0 }, OLD, true);
    expect(result.ok && result.value.report.dropped).toEqual([]);
  });
});

describe("a field that would change the answer is refused whatever require_parameters says", () => {
  test.each([
    ["logprobs", { logprobs: true }, OLD],
    ["grammar output", { response_format: { type: "grammar" as const, grammar: "root ::= x" } }, OLD],
    ["python output", { response_format: { type: "python" as const } }, OLD],
    ["image output", { modalities: ["text", "image"] as ("text" | "image")[] }, OLD],
    ["a forced tool with no tools", { tool_choice: "required" as const }, OLD],
    ["a forced tool while thinking", { tools: [TOOL], tool_choice: "required" as const, reasoning: { effort: "high" as const } }, ADAPTIVE],
    ["a forced tool on a model that always thinks", { tools: [TOOL], tool_choice: "required" as const }, ALWAYS],
    ["a named tool that is not declared", { tools: [TOOL], tool_choice: { type: "function" as const, function: { name: "g" } } }, OLD],
    ["audio", { messages: [{ role: "user" as const, content: [{ type: "input_audio" as const, input_audio: { data: "x", format: "wav" } }] }] }, OLD],
    ["video", { messages: [{ role: "user" as const, content: [{ type: "video_url" as const, video_url: { url: "https://x/v.mp4" } }] }] }, OLD],
    ["a gif-less image type", { messages: [{ role: "user" as const, content: [{ type: "image_url" as const, image_url: { url: "data:image/bmp;base64,AA==" } }] }] }, OLD],
    ["a tool name with a space", { tools: [{ type: "function" as const, function: { name: "a b" } }] }, OLD],
    ["tool arguments that are not JSON", { messages: [{ role: "assistant" as const, content: null, tool_calls: [{ id: "1", type: "function" as const, function: { name: "f", arguments: "{" } }] }] }, OLD],
    ["turning thinking off on a model that always thinks", { reasoning: { enabled: false } }, ALWAYS],
    ["an effort the generation lacks", { reasoning: { effort: "xhigh" as const } }, OLD],
    ["a token budget on an effort-only generation", { reasoning: { max_tokens: 2000 } }, ADAPTIVE],
    ["a budget below the minimum", { reasoning: { max_tokens: 100 } }, OLD],
    ["reasoning on a model whose generation is unknown", { reasoning: { effort: "high" as const } }, "claude-unknown"],
    ["an assistant prefill on a generation without it", { messages: [{ role: "user" as const, content: "hi" }, { role: "assistant" as const, content: "Sure" }] }, ADAPTIVE],
    ["no messages", { messages: [] }, OLD],
  ])("%s", (_name, patch, model) => {
    for (const requireParameters of [false, true]) {
      const result = convert(patch as Partial<ChatRequest>, model, requireParameters);
      expect(result.ok).toBe(false);
    }
  });
});

describe("the sampling rules thinking adds adjust the request and say so", () => {
  test.each([
    ["temperature other than 1 while thinking is dropped", { temperature: 0.2, reasoning: { effort: "low" as const } }, OLD, "temperature", undefined],
    ["top_p below 0.95 while thinking is dropped", { top_p: 0.5, reasoning: { effort: "low" as const } }, OLD, "top_p", undefined],
    ["temperature and top_p together keep the temperature", { temperature: 0.3, top_p: 0.9 }, OLD, "top_p", 0.3],
    ["temperature above 1 is clamped", { temperature: 1.8 }, OLD, "temperature", 1],
  ])("%s", (_name, patch, model, field, kept) => {
    const result = convert(patch, model, false);
    if (!result.ok) {
      throw new Error(result.error.message);
    }
    const touched = [...result.value.report.dropped, ...result.value.report.adjusted].some((entry) => entry.field === field);
    expect(touched).toBe(true);
    expect(result.value.body.temperature).toBe(kept);
  });

  test("a budget that does not fit under max_tokens is clamped, never refused", () => {
    const result = convert({ reasoning: { max_tokens: 9000 }, max_tokens: 4096 }, OLD, true);
    expect(result.ok && result.value.body.thinking).toEqual({ type: "enabled", budget_tokens: 2048 });
  });

  test("a budget that cannot fit at all means no thinking", () => {
    const result = convert({ reasoning: { max_tokens: 2000 }, max_tokens: 1000 }, OLD, true);
    expect(result.ok && result.value.body.thinking).toBeUndefined();
  });
});

describe("effort maps to the generation's way of thinking", () => {
  test.each([
    ["budget generation: a budget", OLD, { effort: "medium" as const }, { type: "enabled", budget_tokens: 4096 }, undefined],
    ["hybrid with a budget: a budget", "claude-sonnet-4-6", { max_tokens: 3000 }, { type: "enabled", budget_tokens: 3000 }, undefined],
    ["hybrid with an effort: adaptive", "claude-sonnet-4-6", { effort: "max" as const }, { type: "adaptive", display: "summarized" }, "max"],
    ["adaptive generation: adaptive with xhigh", ADAPTIVE, { effort: "xhigh" as const }, { type: "adaptive", display: "summarized" }, "xhigh"],
    ["always generation: exclude hides the summary", ALWAYS, { effort: "low" as const, exclude: true }, { type: "adaptive", display: "omitted" }, "low"],
    ["off on an adaptive generation", ADAPTIVE, { effort: "none" as const }, { type: "disabled" }, undefined],
  ])("%s", (_name, model, reasoning, thinking, effort) => {
    const result = convert({ reasoning }, model, false);
    if (!result.ok) {
      throw new Error(result.error.message);
    }
    expect(result.value.body.thinking).toEqual(thinking as never);
    expect(result.value.body.output_config?.effort).toBe(effort);
  });
});

describe("what the model lists is what the converter passes", () => {
  const PROBES: { param: Param; request: ChatRequest }[] = [
    { param: "temperature", request: { ...BASE, temperature: 0.3 } },
    { param: "top_p", request: { ...BASE, top_p: 0.99 } },
    { param: "top_k", request: { ...BASE, top_k: 5 } },
    { param: "seed", request: { ...BASE, seed: 3 } },
    { param: "min_p", request: { ...BASE, min_p: 0.1 } },
    { param: "frequency_penalty", request: { ...BASE, frequency_penalty: 0.5 } },
    { param: "stop", request: { ...BASE, stop: ["x"] } },
    { param: "max_tokens", request: { ...BASE, max_tokens: 50 } },
    { param: "tools", request: { ...BASE, tools: [TOOL] } },
  ];

  test.each([OLD, ADAPTIVE, ALWAYS, "claude-3-5-sonnet-20241022", "claude-unknown"])("%s", (model) => {
    const context = { model: { provider: "anthropic", id: model }, policy: { requireParameters: false }, media: new Map(), ids: sequentialIds() };
    expect(agreementProblems(anthropicConverter, context.model, PROBES, context)).toEqual([]);
  });
});
