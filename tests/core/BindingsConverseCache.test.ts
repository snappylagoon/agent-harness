import { describe, expect, test } from "bun:test";

import { claudeProfile } from "@agent-harness/core/bindings/bedrock/Claude";
import { converseRequest } from "@agent-harness/core/bindings/bedrock/Converse";
import type { Wire } from "@agent-harness/core/bindings/bedrock/Converse";
import { bedrockCacheWrite1hTokens } from "@agent-harness/core/converters/bedrock";
import { claudeCacheMinTokens } from "@agent-harness/core/bindings/bedrock/Describe";
import { isAiCallError } from "@agent-harness/core/generation/index";
import { AiCacheTtl, AiCachePointSchema, AiRole } from "@agent-harness/core/Messages";
import { WEATHER_TOOL, text, textContext, userMessage } from "./BindingsSupport";

const POINT = { kind: "cache_point" };
const ONE_HOUR = { kind: "cache_point", ttl: AiCacheTtl.OneHour };

/** A request with a system block and a tool, a cache point where each flag says, of the given lifetime. */
function built(where: { system?: boolean; tools?: boolean; message?: boolean }, point: Record<string, unknown> = POINT): Wire {
  const context = {
    ...textContext({
      modelId: "eu.anthropic.claude-sonnet-4-6",
      system: "be brief",
      messages: [userMessage(text("hi"), ...(where.message ? [point] : []))],
      tools: [WEATHER_TOOL],
      settings: { reasoning: "off" },
    }),
    ...(where.system ? { systemCachePoint: AiCachePointSchema.parse(point) } : {}),
    ...(where.tools ? { toolsCachePoint: AiCachePointSchema.parse(point) } : {}),
  };
  const request = converseRequest(context);
  if (isAiCallError(request)) {
    throw new Error(request.message);
  }
  return request;
}

const DEFAULT = { cachePoint: { type: "default" } };
const HOUR = { cachePoint: { type: "default", ttl: AiCacheTtl.OneHour } };
const toolsOf = (request: Wire): unknown[] => (request["toolConfig"] as { tools: unknown[] }).tools;
const contentOf = (request: Wire): unknown[] => (request["messages"] as { content: unknown[] }[])[0]!.content;

describe("Converse request: where the cache points go", () => {
  // message-end only is what a request carried before: no system point, no tool point, no ttl key
  const cases: { name: string; where: Parameters<typeof built>[0]; point?: Record<string, unknown>; system: unknown[]; tools: number; content: unknown[] }[] = [
    { name: "message end only", where: { message: true }, system: [{ text: "be brief" }], tools: 1, content: [{ text: "hi" }, DEFAULT] },
    { name: "and the system", where: { message: true, system: true }, system: [{ text: "be brief" }, DEFAULT], tools: 1, content: [{ text: "hi" }, DEFAULT] },
    { name: "and the tools", where: { message: true, tools: true }, system: [{ text: "be brief" }], tools: 2, content: [{ text: "hi" }, DEFAULT] },
    { name: "all three", where: { message: true, system: true, tools: true }, system: [{ text: "be brief" }, DEFAULT], tools: 2, content: [{ text: "hi" }, DEFAULT] },
    { name: "none", where: {}, system: [{ text: "be brief" }], tools: 1, content: [{ text: "hi" }] },
  ];
  test.each(cases)("$name", ({ where, system, tools, content }) => {
    const request = built(where);
    expect(request["system"]).toEqual(system);
    expect(toolsOf(request)).toHaveLength(tools);
    expect(contentOf(request)).toEqual(content);
    if (tools === 2) {
      expect(toolsOf(request)[1]).toEqual(DEFAULT);
    }
  });

  test("a 1-hour point carries the ttl on every block, and only then", () => {
    const request = built({ message: true, system: true, tools: true }, ONE_HOUR);
    expect(request["system"]).toEqual([{ text: "be brief" }, HOUR]);
    expect(toolsOf(request)[1]).toEqual(HOUR);
    expect(contentOf(request)).toEqual([{ text: "hi" }, HOUR]);
  });
});

describe("Converse usage: the 1-hour writes", () => {
  const base = { inputTokens: 5, outputTokens: 1, cacheWriteInputTokens: 300 };
  const rows: [string, Wire, number | undefined][] = [
    ["no details: nothing claimed", base, undefined],
    ["5m and 1h entries: the 1h one", { ...base, cacheDetails: [{ ttl: "5m", inputTokens: 200 }, { ttl: "1h", inputTokens: 100 }] }, 100],
    ["details with no 1h entry: none", { ...base, cacheDetails: [{ ttl: "5m", inputTokens: 300 }] }, 0],
  ];
  test.each(rows)("%s", (_name, raw, expected) => {
    expect(bedrockCacheWrite1hTokens(raw) ?? undefined).toBe(expected);
  });
});

describe("documented minimum cacheable prefix of a Claude model", () => {
  const rows: [string, number | undefined][] = [
    ["eu.anthropic.claude-opus-4-7", 4096],
    ["anthropic.claude-haiku-4-5-20251001-v1:0", 4096],
    ["anthropic.claude-opus-4-8", 1024],
    ["global.anthropic.claude-sonnet-4-6", 1024],
    ["anthropic.claude-sonnet-5", 1024],
    ["anthropic.claude-sonnet-5-5", 512],
    ["anthropic.claude-haiku-5-5", 512],
    ["anthropic.claude-opus-5-5", 512],
    // the table does not list it: unknown, so nothing is built on it
    ["eu.anthropic.claude-sonnet-4-5-20250929-v1:0", undefined],
  ];
  test.each(rows)("%s", (id, minimum) => {
    expect(claudeCacheMinTokens(claudeProfile(id)!)).toBe(minimum);
  });
});
