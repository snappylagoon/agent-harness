import { expect, test } from "bun:test";
import { adaptReasoningEffort, reasoningChoices, localReasoningChoice, providerDisplayName } from "@agent-harness/core/ModelSelection";
import { checkChat } from "@agent-harness/core/Execution";
import { defaultClient } from "@agent-harness/core/bindings/Defaults";
import { isAiCallError } from "@agent-harness/core/generation/Result";
import type { ChatRequest } from "@agent-harness/core/converters/Converter";
import { createOpenAiConverter, OpenAiDialect } from "@agent-harness/core/converters/openai";

test.each(["max", "ultra", "persistent"])("keeps advertised native effort %s exactly", effort => {
  expect(adaptReasoningEffort(effort, { supportedEfforts: ["max", "ultra", "persistent"] })).toBe(effort);
});

test.each([
  ["off", "off"], ["low", "low"], ["medium", "high"], ["high", "high"], ["xhigh", "max"],
  ["minimal", "low"], ["max", "max"],
] as const)("low/high/max native capabilities adapt %s to %s", (local, native) => {
  expect(adaptReasoningEffort(local, { supportedEfforts: new Set(["off", "low", "high", "max"]) })).toBe(native);
});

test.each([
  ["optional", { supportedEfforts: ["off", "low", "high"] }, ["off", "low", "medium", "high", "xhigh"], "off", "levels"],
  ["mandatory", { mandatory: true, supportedEfforts: ["off", "high"] }, ["low", "medium", "high", "xhigh"], "medium", "levels"],
  ["enabled default", { defaultEnabled: true, supportedEfforts: ["off", "low"] }, ["off", "low", "medium", "high", "xhigh"], "medium", "levels"],
  ["disabled with enabled preselection", { defaultEnabled: false, defaultEffort: "high", supportedEfforts: ["off", "low", "high"] }, ["off", "low", "medium", "high", "xhigh"], "off", "levels"],
  ["legacy default", { supportedEfforts: ["off", "low", "max"], defaultEffort: "max" }, ["off", "low", "medium", "high", "xhigh"], "xhigh", "levels"],
  ["non-reasoning", { supportedEfforts: [] }, [], null, "none"],
  ["Off only", { supportedEfforts: ["off"] }, [], null, "none"],
  ["unknown", {}, [], null, "unknown"],
  ["unencoded set", { supportedEfforts: {} }, [], null, "unknown"],
] as const)("%s advertises honest local choices", (_name, capabilities, efforts, defaultEffort, kind) => {
  const actual: { readonly efforts: readonly string[]; readonly defaultEffort: string | null; readonly kind: string } = reasoningChoices(capabilities);
  expect(actual).toEqual({ efforts, defaultEffort, kind });
});

test.each([
  ["off", { mandatory: true, supportedEfforts: ["off", "high"] }],
  ["low", { supportedEfforts: [] }], ["high", {}], ["warp", { supportedEfforts: ["high"] }],
])("unsupported %s is never invented", (effort, capabilities) => {
  expect(adaptReasoningEffort(effort, capabilities)).toBeUndefined();
});

test.each([["minimal", "low"], ["max", "xhigh"], ["medium", "medium"]])("legacy local label %s displays %s", (before, after) => {
  expect(localReasoningChoice(before)).toBe(after);
});

test.each([["openrouter", "OpenRouter"], ["deepseek", "DeepSeek"], ["custom-proxy", "custom-proxy"], ["constructor", "constructor"]])("serving provider %s displays %s", (id, name) => {
  expect(providerDisplayName(id)).toBe(name);
});

test.each([["off", undefined], ["low", "low"], ["medium", "high"], ["high", "high"], ["xhigh", "max"]])("shipped DeepSeek %s reaches its native converter after validation", async (local, native) => {
  const resolved = await defaultClient().resolve("deepseek:deepseek-flash");
  if (isAiCallError(resolved)) throw new Error(resolved.message);
  const request = { messages: [{ role: "user", content: "Hi" }], reasoning: { effort: local } } as ChatRequest;
  const checked = checkChat(resolved.capabilities, request);
  if (isAiCallError(checked)) throw new Error(checked.message);
  const result = createOpenAiConverter({ dialect: OpenAiDialect.DeepSeek }).toProviderRequest(checked.request, {
    model: { provider: "openai", id: resolved.model.id }, policy: { requireParameters: true }, media: new Map(), ids: { next: (prefix) => prefix },
  });
  expect(result.ok && result.value.body).toMatchObject({ thinking: { type: local === "off" ? "disabled" : "enabled" } });
  expect(result.ok && result.value.body["reasoning_effort"]).toBe(native);
});
