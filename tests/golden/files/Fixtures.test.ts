import { describe, expect, test } from "bun:test";
import { inflateSync } from "node:zlib";

import { defaultExtractors, DOCX, PDF, PPTX, XLSX } from "@agent-harness/plugin-extractors";
import { FileExtractors } from "@agent-harness/sessions/files/Extractor";

import { docxWith, fixtureBytes, markerOf, NOTES_MARKER, nonceWord, pdfWith, PDF_MARKER, pngOfWord, pptxWith, xlsxWith } from "./Fixtures";

// OFFLINE: the fixtures of G11 to G13 are what they say they are (magic bytes, the marker is recoverable by the real extractors).

const registry = defaultExtractors().reduce((all, one) => all.register(one), new FileExtractors());
const textOf = async (bytes: Uint8Array, mediaType: string): Promise<string> => (await registry.extract({ bytes, mediaType }, {})).units.map((unit) => unit.text).join("\n");
const startsWith = (bytes: Uint8Array, magic: readonly number[]): boolean => magic.every((byte, at) => bytes[at] === byte);

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46];
const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];

describe("generated documents", () => {
  test.each([
    ["docx", docxWith, DOCX, ZIP_MAGIC],
    ["pptx", pptxWith, PPTX, ZIP_MAGIC],
    ["xlsx", xlsxWith, XLSX, ZIP_MAGIC],
    ["pdf", pdfWith, PDF, PDF_MAGIC],
  ])("%s: the right magic bytes, and the extractors read the marker back", async (_name, make, mediaType, magic) => {
    const marker = markerOf("zq");
    const bytes = make(marker);
    expect(bytes.length).toBeGreaterThan(0);
    expect(startsWith(bytes, magic)).toBe(true);
    expect(await textOf(bytes, mediaType)).toContain(marker);
  });

  test("two markers differ", () => {
    expect(markerOf("zq")).not.toBe(markerOf("zq"));
  });
});

describe("the PNG of a word", () => {
  test("a valid grey PNG: signature, size, one deflated row per line, both black and white pixels", () => {
    const { bytes, width, height } = pngOfWord(nonceWord());
    expect(startsWith(bytes, [137, 80, 78, 71, 13, 10, 26, 10])).toBe(true);
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    expect({ width: view.getUint32(16), height: view.getUint32(20) }).toEqual({ width, height });
    const length = view.getUint32(33);
    const raw = inflateSync(bytes.subarray(41, 41 + length));
    expect(raw.length).toBe((width + 1) * height);
    expect(new Set(raw.filter((_, at) => at % (width + 1) !== 0))).toEqual(new Set([0, 255]));
    expect(bytes.length).toBeLessThan(20_000);
  });

  test("the word has the letters asked for, and a letter without a glyph is refused", () => {
    expect(nonceWord(8)).toMatch(/^[A-Z]{8}$/);
    expect(() => pngOfWord("a1")).toThrow("no glyph");
  });
});

describe("committed files", () => {
  test("marker.pdf is a PDF with the text layer marker, under 2 KB", async () => {
    const bytes = await fixtureBytes("marker.pdf");
    expect(startsWith(bytes, PDF_MAGIC)).toBe(true);
    expect(bytes.length).toBeLessThan(2048);
    expect(await textOf(bytes, PDF)).toContain(PDF_MARKER);
  });

  test("notes.txt holds the marker line", async () => {
    expect(new TextDecoder().decode(await fixtureBytes("notes.txt"))).toContain(NOTES_MARKER);
  });

  test.each([
    ["corrupt.pdf", PDF, "corrupt"],
    ["legacy.doc", "application/msword", "unsupported"],
  ])("%s is refused by the extractors with %s", async (name, mediaType, code) => {
    await expect(textOf(await fixtureBytes(name), mediaType)).rejects.toMatchObject({ code });
  });
});
