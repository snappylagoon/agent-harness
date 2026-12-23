import { describe, expect, test } from "bun:test";

import { anthropicConverter } from "@agent-harness/core/converters/anthropic/index";
import type { ChatRequest } from "@agent-harness/openrouter";

import { sequentialIds } from "../WireSupport";

// A model behind an Anthropic-compatible gateway whose id is not a Claude id (for example a Gemini model).
const MODEL = "vendor-model-0043";
const ctx = { model: { provider: "gateway", id: MODEL }, policy: { requireParameters: false }, media: new Map(), ids: sequentialIds() };

function bodyOf(extra: Partial<ChatRequest>): Record<string, unknown> {
  const request = { model: MODEL, max_tokens: 32000, messages: [{ role: "user", content: "hi" }], ...extra } as ChatRequest;
  const converted = anthropicConverter.toProviderRequest(request, ctx);
  if (!converted.ok) {
    throw new Error(converted.error.message);
  }
  return converted.value.body as Record<string, unknown>;
}

describe("a model whose id is not a Claude id is asked to think in the budget form", () => {
  test.each([
    { name: "low effort", reasoning: { effort: "low" }, thinking: { type: "enabled", budget_tokens: 1024 } },
    { name: "medium effort", reasoning: { effort: "medium" }, thinking: { type: "enabled", budget_tokens: 4096 } },
    { name: "high effort", reasoning: { effort: "high" }, thinking: { type: "enabled", budget_tokens: 4096 * 4 } },
    { name: "an explicit budget", reasoning: { max_tokens: 3000 }, thinking: { type: "enabled", budget_tokens: 3000 } },
    { name: "enabled with no level", reasoning: { enabled: true }, thinking: { type: "enabled", budget_tokens: 4096 } },
    { name: "a budget that does not fit", reasoning: { max_tokens: 40000 }, thinking: { type: "enabled", budget_tokens: 32000 - 2048 } },
    { name: "hidden thoughts", reasoning: { effort: "low", exclude: true }, thinking: { type: "enabled", budget_tokens: 1024, display: "omitted" } },
  ])("$name", ({ reasoning, thinking }) => {
    const body = bodyOf({ reasoning });
    expect(body["thinking"]).toEqual(thinking);
    expect(body["output_config"]).toBeUndefined();
  });

  test.each([
    { name: "nothing asked", reasoning: undefined },
    { name: "effort none", reasoning: { effort: "none" } },
    { name: "disabled", reasoning: { enabled: false } },
  ])("sends no thinking field when $name", ({ reasoning }) => {
    expect(bodyOf(reasoning === undefined ? {} : { reasoning })["thinking"]).toBeUndefined();
  });
});
