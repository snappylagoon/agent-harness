import { deflateSync } from "node:zlib";

import { bytesOf, docx, para, pdf, pdfText, pptx, xlsx } from "../../extractors/Fixtures";

/**
 * The fixtures of the file golden tests (G11 to G13): a PNG that holds a random word as letters (a vision model has to read it), and
 * the Office documents, each holding a random marker. Nothing here reads the network or a credential. The committed files
 * (`tests/fixtures/files/`) hold a fixed marker; the generated ones a new one per call.
 */

/** The fixed markers of the committed files. */
export const NOTES_MARKER = "GOLDEN-NOTES-MARKER-4F7A";
export const PDF_MARKER = "GOLDEN-PDF-MARKER-9K2Q";

export const FIXTURE_DIR = new URL("../../fixtures/files/", import.meta.url);

/** A new marker: lower-case letters and digits only, so an extractor or a screen leaves it alone. */
export const markerOf = (prefix: string): string => `${prefix}${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;

// ── the PNG ─────────────────────────────────────────────────────────────────────

/** A 5x7 bitmap font: seven rows of five bits per letter. Only letters that do not look alike are used for a nonce. */
const GLYPHS: Readonly<Record<string, readonly number[]>> = {
  A: [0b01110, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001],
  B: [0b11110, 0b10001, 0b10001, 0b11110, 0b10001, 0b10001, 0b11110],
  D: [0b11110, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b11110],
  E: [0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b11111],
  F: [0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b10000],
  H: [0b10001, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001],
  K: [0b10001, 0b10010, 0b10100, 0b11000, 0b10100, 0b10010, 0b10001],
  L: [0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b11111],
  M: [0b10001, 0b11011, 0b10101, 0b10101, 0b10001, 0b10001, 0b10001],
  N: [0b10001, 0b11001, 0b10101, 0b10011, 0b10001, 0b10001, 0b10001],
  P: [0b11110, 0b10001, 0b10001, 0b11110, 0b10000, 0b10000, 0b10000],
  R: [0b11110, 0b10001, 0b10001, 0b11110, 0b10100, 0b10010, 0b10001],
  T: [0b11111, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100],
  U: [0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110],
  X: [0b10001, 0b10001, 0b01010, 0b00100, 0b01010, 0b10001, 0b10001],
  Y: [0b10001, 0b10001, 0b01010, 0b00100, 0b00100, 0b00100, 0b00100],
  Z: [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b10000, 0b11111],
};
const LETTERS = Object.keys(GLYPHS);

/** The edit distance of two words: a model reading a block-letter picture may take one letter for another. */
export function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    }
    row = next;
  }
  return row[b.length]!;
}

/** A random word of `length` letters of the font. */
export function nonceWord(length = 6): string {
  const random = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(random, (byte) => LETTERS[byte % LETTERS.length]).join("");
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return c >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of bytes) {
    c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(bytesOf(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

export type Png = { readonly bytes: Uint8Array; readonly width: number; readonly height: number };

/** The word as black block letters on white (8-bit grey PNG, no dependency). `scale` is the pixels of a font dot. */
export function pngOfWord(word: string, scale = 10): Png {
  const margin = 2;
  const cells = word.length * 6 - 1 + margin * 2;
  const width = cells * scale;
  const height = (7 + margin * 2) * scale;
  const raw = new Uint8Array((width + 1) * height).fill(255);
  for (let y = 0; y < height; y += 1) {
    raw[y * (width + 1)] = 0; // the filter byte of the row: none
  }
  [...word].forEach((letter, at) => {
    const rows = GLYPHS[letter];
    if (rows === undefined) {
      throw new Error(`no glyph for ${letter}`);
    }
    rows.forEach((bits, row) => {
      for (let col = 0; col < 5; col += 1) {
        if ((bits >> (4 - col)) & 1) {
          for (let dy = 0; dy < scale; dy += 1) {
            for (let dx = 0; dx < scale; dx += 1) {
              const x = (margin + at * 6 + col) * scale + dx;
              const y = (margin + row) * scale + dy;
              raw[y * (width + 1) + 1 + x] = 0;
            }
          }
        }
      }
    });
  });
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 0, 0, 0, 0], 8); // 8 bits, grey, deflate, filter 0, no interlace
  const signature = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const parts = [signature, chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", new Uint8Array())];
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }
  return { bytes, width, height };
}

// ── the documents ───────────────────────────────────────────────────────────────

export const docxWith = (marker: string): Uint8Array => docx(para("Plan", "Heading1") + para(`The reference code is ${marker}.`));
export const pptxWith = (marker: string): Uint8Array => pptx([{ title: "Plan", body: [`The reference code is ${marker}.`] }]);
export const xlsxWith = (marker: string): Uint8Array => xlsx([{ name: "Plan", rows: ['<c r="A1" t="s"><v>0</v></c>'] }], [`The reference code is ${marker}.`]);
export const pdfWith = (marker: string): Uint8Array => pdf([[pdfText(72, 700, `The reference code is ${marker}.`)]]);

/** The bytes of a committed fixture (`tests/fixtures/files/<name>`). */
export const fixtureBytes = async (name: string): Promise<Uint8Array> => new Uint8Array(await Bun.file(new URL(name, FIXTURE_DIR)).arrayBuffer());
