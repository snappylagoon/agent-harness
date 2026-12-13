import { describe, expect, test } from "bun:test";
import { unzipSync } from "fflate";

import { DEFAULT_FILE_LIMITS } from "@agent-harness/sessions/files/Extractor";
import { FileExtractionError } from "@agent-harness/sessions/files/Extractor";
import { docxExtractor, xlsxExtractor } from "@agent-harness/plugin-extractors";

import { declareSize, docx, para, xlsx, zip } from "./Fixtures";

// The safety rules of docs/EXTRACTION.md, one behaviour each. These run the extractors in this thread: the worker adds a
// time limit, not a different parser.
const limits = { ...DEFAULT_FILE_LIMITS };
const read = (bytes: Uint8Array, limit = limits) => docxExtractor.extract({ bytes, mediaType: "docx" }, limit);

async function refusal(promise: Promise<unknown>): Promise<FileExtractionError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(FileExtractionError);
    return error as FileExtractionError;
  }
  throw new Error("expected a refusal");
}

describe("zip limits", () => {
  test("a declared size over maxUnzippedBytes is refused before anything is inflated", async () => {
    // Only the header is read for this: the entry is never inflated.
    const archive = declareSize(docx(para("x")), 10 * 1024 * 1024);
    const error = await refusal(read(archive, { ...limits, maxUnzippedBytes: 1024 * 1024 }));
    expect([error.code, error.limit]).toEqual(["limit_exceeded", "maxUnzippedBytes"]);
  });

  test("a declared ratio over maxCompressionRatio is refused", async () => {
    const bomb = docx(para("x"), { "word/padding.bin": new Uint8Array(5 * 1024 * 1024) });
    const error = await refusal(read(bomb));
    expect([error.code, error.limit]).toEqual(["limit_exceeded", "maxCompressionRatio"]);
  });

  test("a header that lies about the size does not get past: inflating stops at the claim", async () => {
    const archive = declareSize(docx(para("x".repeat(5000))), 2000);
    const error = await refusal(read(archive));
    expect([error.code, error.limit]).toEqual(["limit_exceeded", "maxUnzippedBytes"]);
  });

  test("the bytes that really come out are capped by the budget, not by what the headers add up to", async () => {
    const text = `<w:p><w:r><w:t>${"a".repeat(20_000)}</w:t></w:r></w:p>`;
    const error = await refusal(read(docx(text), { ...limits, maxUnzippedBytes: 10_000, maxCompressionRatio: 10_000 }));
    expect(error.limit).toBe("maxUnzippedBytes");
  });
});

describe("entry names", () => {
  test("a traversal or absolute name is ignored, never read and never written", async () => {
    const archive = docx(para("safe"), { "../evil.xml": "<x/>", "/abs.xml": "<x/>", "a\\b.xml": "<x/>" });
    const result = await read(archive);
    expect(result.units[0]?.text).toBe("safe");
  });

  test("a part reached only by a traversing name is missing", async () => {
    const archive = zip({ "../word/document.xml": "<document><body/></document>" });
    expect((await refusal(read(archive))).code).toBe("corrupt");
  });
});

describe("xml", () => {
  const external = '<?xml version="1.0"?><!DOCTYPE d [<!ENTITY x SYSTEM "file:///etc/passwd">]><w:document xmlns:w="w"><w:body><w:p><w:r><w:t>&x;</w:t></w:r></w:p></w:body></w:document>';
  const laughs =
    '<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;"><!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;">]><w:document xmlns:w="w"><w:body><w:p><w:r><w:t>&lol3;</w:t></w:r></w:p></w:body></w:document>';
  test.each([
    ["an external entity", external],
    ["a billion laughs expansion", laughs],
  ])("%s is refused", async (_label, xml) => {
    const error = await refusal(read(zip({ "word/document.xml": xml })));
    expect([error.code, error.message]).toEqual(["corrupt", expect.stringContaining("DTD")]);
  });

  test("the predefined entities and character references still decode", async () => {
    const result = await read(docx(para("a &amp; b &#65; &lt;")));
    expect(result.units[0]?.text).toBe("a & b A <");
  });

  test("an xlsx part with an entity declaration is refused too", async () => {
    const archive = zip({ ...unzipSync(xlsx([{ name: "S", rows: [] }])), "xl/sharedStrings.xml": '<!DOCTYPE s [<!ENTITY a "b">]><sst/>' });
    expect((await refusal(xlsxExtractor.extract({ bytes: archive, mediaType: "xlsx" }, limits))).code).toBe("corrupt");
  });
});

