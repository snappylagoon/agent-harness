import { describe, expect, test } from "bun:test";

import type { ChatRequest, ProviderConverter, ChatResult, ChatStreamChunk } from "@agent-harness/core/converters/Converter";
import { fixtureCases, hasFixture, readFixture, expectStreamEqualsResult, expectUsageArithmetic, expectValidChunk, expectValidError, expectValidRequest, expectValidResult } from "../Support";
import { FixtureFile } from "../Support";

const STREAM_PROVIDER = "stream.provider.ndjson";

type AnyConverter = ProviderConverter<unknown, never, never, never>;

/**
 * Every case folder of a provider is one golden case: the request converts to the recorded provider body and report (or is
 * refused with the recorded refusal), the recorded answer to the recorded result, the recorded stream to the recorded chunks
 * (and the chunks add up to the result of the same answer), each recorded failure to its error; everything the converter
 * emits validates against the generated schemas.
 */
export function describeFixtures(
  provider: string,
  converterFor: (name: string) => { converter: AnyConverter; modelOf: (name: string) => string },
  responseContext: { id: string; created: number },
): void {
  const ids = (): { next: (prefix: string) => string } => {
    let n = 0;
    return { next: (prefix) => `${prefix}_${n++}` };
  };
  const ctxOf = (id: string) => ({ model: { provider, id }, ids: ids(), ...responseContext });

  describe(`${provider} golden fixtures`, () => {
    for (const name of fixtureCases(provider)) {
      const { converter, modelOf } = converterFor(name);
      const model = modelOf(name);

      if (hasFixture(provider, name, FixtureFile.RequestOpenRouter)) {
        test(`${name}: the request`, () => {
          const request = readFixture<ChatRequest>(provider, name, FixtureFile.RequestOpenRouter);
          expectValidRequest(request);
          const recorded = readFixture<Record<string, unknown>>(provider, name, FixtureFile.Report);
          const strict = name.includes("require-parameters");
          const converted = converter.toProviderRequest(request, { model: { provider, id: model }, policy: { requireParameters: strict }, media: new Map(), ids: ids() });
          if ("refused" in recorded) {
            expect(converted.ok).toBe(false);
            expect(converted.ok ? null : (converted.error as unknown)).toEqual(recorded["refused"] as never);
            return;
          }
          expect(converted.ok).toBe(true);
          if (converted.ok) {
            expect(converted.value.body).toEqual(readFixture(provider, name, FixtureFile.RequestProvider));
            expect(converted.value.report as unknown).toEqual(recorded as never);
          }
        });
      }

      if (hasFixture(provider, name, FixtureFile.ResponseProvider)) {
        test(`${name}: the answer`, () => {
          const recorded = readFixture<ChatResult | { error: unknown }>(provider, name, FixtureFile.ResultOpenRouter);
          const converted = converter.fromProviderResponse(readFixture<never>(provider, name, FixtureFile.ResponseProvider), ctxOf(model));
          if ("error" in recorded) {
            expect(converted.ok ? null : converted.error).toEqual(recorded.error as never);
            return;
          }
          expect(converted.ok ? converted.value : converted.error).toEqual(recorded);
          expectValidResult(recorded);
          if (recorded.usage !== undefined) {
            expectUsageArithmetic(recorded.usage);
          }
        });
      }

      if (hasFixture(provider, name, STREAM_PROVIDER)) {
        test(`${name}: the stream`, () => {
          const translator = converter.fromProviderStream(ctxOf(model));
          const chunks: ChatStreamChunk[] = [];
          for (const event of readFixture<never[]>(provider, name, STREAM_PROVIDER)) {
            chunks.push(...translator.push(event));
          }
          chunks.push(...translator.end());
          expect(chunks).toEqual(readFixture(provider, name, FixtureFile.ChunksOpenRouter));
          for (const chunk of chunks) {
            expectValidChunk(chunk);
          }
          const last = chunks[chunks.length - 1];
          expect(last?.usage === undefined || last.choices.length === 0).toBe(true);
          if (hasFixture(provider, name, FixtureFile.ResultOpenRouter)) {
            expectStreamEqualsResult(chunks, readFixture<ChatResult>(provider, name, FixtureFile.ResultOpenRouter));
          }
        });
      }

      for (let n = 1; hasFixture(provider, name, `error.${n}.provider.json`); n++) {
        test(`${name}: failure ${n}`, () => {
          const mapped: unknown = converter.errorMap(readFixture<never>(provider, name, `error.${n}.provider.json`));
          const recorded = readFixture(provider, name, `error.${n}.openrouter.json`);
          expect(mapped).toEqual(recorded as never);
          expectValidError((recorded as { body: unknown }).body);
        });
      }
    }
  });
}
