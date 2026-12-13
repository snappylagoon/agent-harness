import { readFileSync } from "node:fs";

import { describe, expect, test } from "bun:test";
import { assembleChunks } from "@agent-harness/core/converters/ChunkAssembler";
import type { ChatStreamChunk } from "@agent-harness/core/converters/Converter";
import { createGeminiSseDecoder, geminiConverter } from "@agent-harness/core/converters/gemini/index";

import { FixtureFile, expectStreamEqualsResult, expectValidChunk, fixtureCases, hasFixture, readFixture } from "../Support";
import { cut, fixturePath, goldenNdjson, sequentialIds } from "../WireSupport";

const DIR = import.meta.dir;
const STREAM_FILE = "stream.provider.sse";
const ctx = (singleToolCall = false) => ({ model: { provider: "google", id: "gemini-x" }, id: "gen-1", created: 1_700_000_000, ids: sequentialIds(), singleToolCall });

/** The stream's bytes, cut every `size` bytes, through the SSE decoder and the translator. */
function run(bytes: Uint8Array, size: number, singleToolCall = false): ChatStreamChunk[] {
  const decoder = createGeminiSseDecoder();
  const translator = geminiConverter.fromProviderStream(ctx(singleToolCall));
  const chunks: ChatStreamChunk[] = [];
  for (const piece of cut(bytes, size)) {
    decoder.push(piece).forEach((event) => chunks.push(...translator.push(event)));
  }
  decoder.end().forEach((event) => chunks.push(...translator.push(event)));
  chunks.push(...translator.end());
  return chunks;
}

const streams = fixtureCases("gemini").filter((name) => hasFixture("gemini", name, STREAM_FILE));
const bytesOf = (name: string): Uint8Array => new Uint8Array(readFileSync(fixturePath(DIR, name, STREAM_FILE)));
const errorOf = (chunks: readonly ChatStreamChunk[]) => chunks.find((chunk) => chunk.error !== undefined)?.error;

describe("a generateContent stream becomes chat chunks (golden fixtures)", () => {
  test.each(streams)("%s", (name) => {
    const chunks = run(bytesOf(name), 0);
    goldenNdjson(fixturePath(DIR, name, FixtureFile.ChunksOpenRouter), chunks);
    chunks.forEach(expectValidChunk);
  });

  test.each(streams)("%s gives the same chunks however the bytes are cut", (name) => {
    const whole = run(bytesOf(name), 0);
    for (const size of [1, 3, 7, 64]) {
      expect(run(bytesOf(name), size)).toEqual(whole);
    }
  });

  test.each(streams.filter((name) => hasFixture("gemini", name, FixtureFile.ResponseProvider)))("%s: the chunks add up to the whole answer", (name) => {
    const whole = geminiConverter.fromProviderResponse(readFixture("gemini", name, FixtureFile.ResponseProvider), ctx());
    if (!whole.ok) {
      throw new Error("the whole answer failed");
    }
    expectStreamEqualsResult(run(bytesOf(name), 0), whole.value);
  });

  test("parallel_tool_calls false keeps the first function call of the stream only", () => {
    const folded = assembleChunks(run(bytesOf("thinking_tools"), 0, true));
    expect(folded.choices[0]?.message.tool_calls?.length).toBe(1);
  });
});

describe("what goes wrong in a stream", () => {
  test("an error payload after HTTP 200 is an in-band error chunk that ends the stream", () => {
    const chunks = run(bytesOf("stream_error"), 0);
    expect(errorOf(chunks)).toMatchObject({ code: 503, metadata: { error_type: "provider_unavailable", provider_code: "UNAVAILABLE" } });
    const folded = assembleChunks(chunks);
    expect(folded.choices[0]?.finish_reason).toBe("error");
    expect(folded.choices[0]?.message.content).toBe("Partial");
  });

  test("a stream that ends with no finish reason is an error, never a quiet success", () => {
    const head = new TextEncoder().encode(`data: {"candidates":[{"content":{"role":"model","parts":[{"text":"Hi"}]}}]}\n\n`);
    expect(errorOf(run(head, 0))).toMatchObject({ metadata: { error_type: "server" } });
  });

  test("a blocked prompt is a 400 content_policy_violation chunk", () => {
    const bytes = new TextEncoder().encode(`data: {"promptFeedback":{"blockReason":"PROHIBITED_CONTENT"}}\n\n`);
    expect(errorOf(run(bytes, 0))).toMatchObject({ code: 400, metadata: { error_type: "content_policy_violation", provider_code: "PROHIBITED_CONTENT" } });
  });

  test("an event that is not JSON is an error", () => {
    expect(errorOf(run(new TextEncoder().encode("data: {oops\n\n"), 0))).toBeDefined();
  });
});
