import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { toChatRequest } from "@agent-harness/core/converters/Chat";
import { zChatRequest } from "@agent-harness/openrouter";

import { CASES } from "./bedrock/Cases";
import { FixtureFile, expectValidChunk, expectValidError, expectValidRequest, expectValidResult, fixtureCases, hasFixture, readFixture } from "./Support";

// One file iterates every converter's golden fixtures. Each file of a case is checked against what it must be: the OpenRouter
// side against the generated schemas, the provider side against the provider's field table (docs/CONVERTERS.md), the report
// against its shape. A converter's own test says WHAT the converter makes; this one says that what it makes is well formed.

/** The top-level fields of each provider's request: a field that is not here is one the converter invented. */
const PROVIDER_FIELDS: Readonly<Record<string, readonly string[]>> = {
  anthropic: [
    "model", "max_tokens", "messages", "system", "temperature", "top_p", "top_k", "stop_sequences", "stream", "cache_control", "thinking",
    "output_config", "service_tier", "metadata", "tools", "tool_choice",
  ],
  gemini: ["contents", "systemInstruction", "generationConfig", "safetySettings", "serviceTier", "tools", "toolConfig", "cachedContent"],
  ollama: ["model", "messages", "stream", "options", "format", "think", "tools", "keep_alive"],
  openai: [
    "model", "messages", "service_tier", "prompt_cache_key", "response_format", "temperature", "top_p", "seed", "stop", "user", "max_tokens",
    "max_completion_tokens", "tool_choice", "parallel_tool_calls", "tools", "top_k", "frequency_penalty", "presence_penalty", "stream",
    "stream_options", "reasoning", "reasoning_effort", "provider", "models", "plugins", "session_id",
  ],
  bedrock: ["modelId", "messages", "system", "inferenceConfig", "toolConfig", "additionalModelRequestFields", "guardrailConfig", "performanceConfig", "serviceTier"],
};

const PROVIDERS = ["anthropic", "gemini", "ollama", "openai"] as const;
const rows = PROVIDERS.flatMap((provider) => fixtureCases(provider).map((name) => ({ provider, name })));

describe("every fixture case of every converter", () => {
  test.each(rows)("$provider/$name: the OpenRouter side validates against the generated schemas", ({ provider, name }) => {
    if (hasFixture(provider, name, FixtureFile.RequestOpenRouter)) {
      expectValidRequest(readFixture(provider, name, FixtureFile.RequestOpenRouter));
    }
    if (hasFixture(provider, name, FixtureFile.ResultOpenRouter)) {
      const result = readFixture<{ error?: { body: unknown } }>(provider, name, FixtureFile.ResultOpenRouter);
      // a call that failed is a `{ error: { body } }` whose body is the OpenRouter error shape
      if (result.error === undefined) {
        expectValidResult(result);
      } else {
        expectValidError(result.error.body);
      }
    }
    if (hasFixture(provider, name, FixtureFile.ChunksOpenRouter)) {
      for (const chunk of readFixture<unknown[]>(provider, name, FixtureFile.ChunksOpenRouter)) {
        expectValidChunk(chunk);
      }
    }
  });

  test.each(rows.filter(({ provider, name }) => hasFixture(provider, name, FixtureFile.RequestProvider)))(
    "$provider/$name: the provider request uses only fields of the provider's table",
    ({ provider, name }) => {
      const body = readFixture<Record<string, unknown>>(provider, name, FixtureFile.RequestProvider);
      expect(Object.keys(body).filter((key) => !PROVIDER_FIELDS[provider]!.includes(key))).toEqual([]);
    },
  );

  test.each(rows.filter(({ provider, name }) => hasFixture(provider, name, FixtureFile.Report)))("$provider/$name: the report is its three lists, or the refusal", ({ provider, name }) => {
    const report = readFixture<Record<string, unknown>>(provider, name, FixtureFile.Report);
    expect(Object.keys(report).sort()).toEqual("refused" in report ? ["refused"] : ["adjusted", "dropped", "emulated"]);
  });
});

describe("the Bedrock cases", () => {
  const BEDROCK_DIR = join(import.meta.dir, "bedrock", "fixtures");
  test.each(Object.keys(CASES))("%s: the chat request validates and the Converse body uses only fields of the table", (name) => {
    const chat = toChatRequest(CASES[name]!);
    expect(chat.ok).toBe(true);
    if (chat.ok) {
      expect(zChatRequest.safeParse(chat.value).success).toBe(true);
    }
    const body = JSON.parse(readFileSync(join(BEDROCK_DIR, `${name}.json`), "utf8")) as Record<string, unknown>;
    expect(Object.keys(body).filter((key) => !PROVIDER_FIELDS["bedrock"]!.includes(key))).toEqual([]);
  });

  test("every fixture file has a case", () => {
    expect(readdirSync(BEDROCK_DIR).map((file) => file.replace(/\.json$/, "")).sort()).toEqual(Object.keys(CASES).sort());
  });
});
