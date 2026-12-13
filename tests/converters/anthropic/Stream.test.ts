import { readFileSync } from "node:fs";

import { describe, expect, test } from "bun:test";

import { anthropicConverter, createAnthropicSseDecoder } from "@agent-harness/core/converters/anthropic/index";
import { assembleChunks } from "@agent-harness/core/converters/ChunkAssembler";
import type { ChatStreamChunk } from "@agent-harness/core/converters/Converter";

import { FixtureFile, expectStreamEqualsResult, expectValidChunk, fixtureCases, hasFixture, readFixture } from "../Support";
import { cut, fixturePath, goldenNdjson, sequentialIds } from "../WireSupport";

const DIR = import.meta.dir;
const ctx = () => ({ model: { provider: "anthropic", id: "claude-x" }, id: "gen-1", created: 1_700_000_000, ids: sequentialIds() });

/** The stream's bytes, cut every `size` bytes, through the SSE decoder and the translator. */
function run(bytes: Uint8Array, size: number): ChatStreamChunk[] {
  const decoder = createAnthropicSseDecoder();
  const translator = anthropicConverter.fromProviderStream(ctx());
  const chunks: ChatStreamChunk[] = [];
  for (const piece of cut(bytes, size)) {
    decoder.push(piece).forEach((event) => chunks.push(...translator.push(event)));
  }
  decoder.end().forEach((event) => chunks.push(...translator.push(event)));
  chunks.push(...translator.end());
  return chunks;
}

const STREAM_FILE = "stream.provider.sse";
const streams = fixtureCases("anthropic").filter((name) => hasFixture("anthropic", name, STREAM_FILE));
const bytesOf = (name: string): Uint8Array => new Uint8Array(readFileSync(fixturePath(DIR, name, STREAM_FILE)));

describe("a Messages stream becomes chat chunks (golden fixtures)", () => {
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

  test.each(streams.filter((name) => hasFixture("anthropic", name, FixtureFile.ResponseProvider)))("%s: the chunks add up to the whole answer", (name) => {
    const whole = anthropicConverter.fromProviderResponse(readFixture("anthropic", name, FixtureFile.ResponseProvider), ctx());
    if (!whole.ok) {
      throw new Error("the whole answer failed");
    }
    expectStreamEqualsResult(run(bytesOf(name), 0), whole.value);
  });
});

const errorOf = (chunks: readonly ChatStreamChunk[]) => chunks.find((chunk) => chunk.error !== undefined)?.error;

describe("what goes wrong in a stream", () => {
  test("an error event after HTTP 200 is an in-band error chunk that ends the stream", () => {
    const chunks = run(bytesOf("stream_error"), 0);
    expect(errorOf(chunks)).toMatchObject({ code: 529, metadata: { error_type: "provider_overloaded", provider_code: "overloaded_error" } });
    const folded = assembleChunks(chunks);
    expect(folded.choices[0]?.finish_reason).toBe("error");
    expect(folded.choices[0]?.message.content).toBe("Partial");
  });

  test("a stream that ends before message_stop is an error, never a quiet success", () => {
    const head = new TextEncoder().encode(`event: message_start\ndata: {"type":"message_start","message":{"id":"m","model":"c","usage":{"input_tokens":1}}}\n\n`);
    expect(errorOf(run(head, 0))).toMatchObject({ metadata: { error_type: "server" } });
  });

  test("an event that is not JSON is an error", () => {
    const bytes = new TextEncoder().encode("event: message_start\ndata: {oops\n\n");
    expect(errorOf(run(bytes, 0))).toBeDefined();
  });
});
