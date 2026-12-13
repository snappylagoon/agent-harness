import { describe, expect, test } from "bun:test";

import { defaultExtractors } from "@agent-harness/plugin-extractors";
import { FileExtractionError, FileExtractors } from "@agent-harness/sessions/files/Extractor";
import type { IFileExtractor } from "@agent-harness/sessions/files/Extractor";

import { bytesOf, DOCX, PPTX, XLSX } from "./Fixtures";
import { echoExtractor, exitingExtractor, hangingExtractor, manyExtractor, refusingExtractor, throwingExtractor } from "./Fakes";

const registry = (): FileExtractors => defaultExtractors().reduce((all, one) => all.register(one), new FileExtractors());

async function refusal(promise: Promise<unknown>): Promise<FileExtractionError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(FileExtractionError);
    return error as FileExtractionError;
  }
  throw new Error("expected a refusal");
}

describe("the registry chooses by media type", () => {
  const cases: readonly (readonly [mediaType: string, name: string])[] = [
    ["text/plain", "text"],
    ["Text/Markdown; charset=utf-8", "text"],
    ["application/json", "text"],
    ["application/vnd.api+json", "text"],
    [DOCX, "docx"],
    [PPTX, "pptx"],
    [XLSX, "xlsx"],
    ["application/msword", "legacy-office"],
    ["application/pdf", "pdf"],
  ];
  test.each(cases)("%s goes to %s", (mediaType, name) => {
    expect(registry().find(mediaType)?.name).toBe(name);
  });

  test("a media type nobody takes is unsupported", async () => {
    const error = await refusal(registry().extract({ bytes: bytesOf("x"), mediaType: "image/png" }));
    expect(error.code).toBe("unsupported");
  });

  test("the extractor registered last wins", () => {
    const mine: IFileExtractor = { ...echoExtractor, name: "mine", handles: (type) => type === "text/plain" };
    expect(registry().register(mine).find("text/plain")?.name).toBe("mine");
  });
});

describe("the limits of a call", () => {
  test("a file over maxBytes is too_large and names the limit", async () => {
    const error = await refusal(registry().extract({ bytes: bytesOf("abcdef"), mediaType: "text/plain" }, { maxBytes: 5 }));
    expect([error.code, error.limit]).toEqual(["too_large", "maxBytes"]);
  });

  test("units and characters past the caps are cut and flagged, even from an extractor that ignores them", async () => {
    const extractors = new FileExtractors().register(manyExtractor);
    const cut = await extractors.extract({ bytes: bytesOf(""), mediaType: "application/x-many" }, { maxUnits: 3 });
    expect([cut.units.length, cut.truncated, cut.warnings.join()]).toEqual([3, true, expect.stringContaining("maxUnits")]);
    const chars = await extractors.extract({ bytes: bytesOf(""), mediaType: "application/x-many" }, { maxChars: 6 });
    expect([chars.units.map((unit) => unit.text), chars.truncated]).toEqual([["abcd", "ab"], true]);
  });
});

describe("the worker", () => {
  const extractors = new FileExtractors({ limits: { timeoutMs: 20_000 } });
  [echoExtractor, hangingExtractor, throwingExtractor, exitingExtractor, refusingExtractor].forEach((one) => extractors.register(one));

  test("bytes go in and plain JSON comes out", async () => {
    const result = await extractors.extract({ bytes: new Uint8Array(7), mediaType: "application/x-echo" });
    expect(result.units[0]?.text).toBe("7");
  });

  test("an extractor that hangs is stopped at timeoutMs, and the next file still works", async () => {
    const started = performance.now();
    const error = await refusal(extractors.extract({ bytes: bytesOf("x"), mediaType: "application/x-hang" }, { timeoutMs: 700 }));
    expect([error.code, error.limit]).toEqual(["timeout", "timeoutMs"]);
    expect(performance.now() - started).toBeLessThan(10_000);
    expect((await extractors.extract({ bytes: new Uint8Array(2), mediaType: "application/x-echo" })).units[0]?.text).toBe("2");
  }, 30_000);

  const failures: readonly (readonly [label: string, mediaType: string, code: string, text: string])[] = [
    ["an error nobody typed is corrupt", "application/x-throw", "corrupt", "boom"],
    ["a worker that ends without answering is corrupt", "application/x-exit", "corrupt", "without an answer"],
    ["a typed refusal crosses the boundary with its limit", "application/x-refuse", "limit_exceeded", "too many"],
  ];
  test.each(failures)("%s", async (_label, mediaType, code, text) => {
    const error = await refusal(extractors.extract({ bytes: bytesOf("x"), mediaType }));
    expect([error.code, error.message]).toEqual([code, expect.stringContaining(text)]);
  }, 30_000);
});
