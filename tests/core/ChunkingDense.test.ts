import { describe, expect, test } from "bun:test";

import { chunkText } from "@agent-harness/core/Chunking";
import { denseTextTokens } from "@agent-harness/core/ChunkTokens";
import { roughTextTokens } from "@agent-harness/core/Tokens";

// The live check (docs/specs/reports/LIVE_SEARCH_CHECK.md, 1): on a 2,048 token window (nomic-embed-text) the chunks of JSON, code and hex all
// overflowed, because the rough count says 0.25 tokens a character for letters and digits. The REAL tokens a character below were
// measured through Ollama's `prompt_eval_count` on nomic-embed-text (see ChunkTokens.ts).

const WINDOW = 2_048;
let seed = 11;
const random = (): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const pick = (alphabet: string, size: number): string => Array.from({ length: size }, () => alphabet[Math.floor(random() * alphabet.length)]).join("");
const hex = (size: number): string => pick("0123456789abcdef", size);

const json = (bytes: number): string => {
  const rows = [];
  for (let id = 0; JSON.stringify(rows).length < bytes; id += 1) {
    rows.push({ id, name: `item-${id}`, tags: ["a", "b"], price: 12.5 + id, active: id % 2 === 0, ref: hex(8) });
  }
  return JSON.stringify(rows);
};
const code = (bytes: number): string => {
  const lines: string[] = [];
  for (let at = 0; lines.join("\n").length < bytes; at += 1) {
    lines.push(`export function handler${at}(request: Request, state: State): Result { return state.items.get(request.params["id"] ?? "") ?? { ok: false, code: ${at} }; }`);
  }
  return lines.join("\n");
};

/** Real tokens a character, measured on nomic-embed-text: a chunk of this kind must be under the window by this rate. */
const REAL_PER_CHAR = { json: 0.68, code: 0.34, hex: 0.72, digits: 0.63, prose: 0.34 } as const;

describe("the chunker's default estimate", () => {
  test("prose without identifiers and with little punctuation costs what the rough count says", () => {
    const prose = "The customer pays invoices by wire transfer on the first Monday of every month, and the team files them by hand. ".repeat(20);
    expect(denseTextTokens(prose)).toBe(roughTextTokens(prose));
  });

  test.each([
    ["json", json(6_000)],
    ["hex", hex(4_000)],
    ["digits", pick("0123456789", 4_000)],
    ["code", code(6_000)],
  ])("%s is estimated at no less than 0.9 of its real tokens", (kind, text) => {
    const real = text.length * REAL_PER_CHAR[kind as keyof typeof REAL_PER_CHAR];
    expect(denseTextTokens(text) / real).toBeGreaterThanOrEqual(0.9);
  });
});

describe("chunks respect the real window", () => {
  test.each([
    ["json", json(27_000), REAL_PER_CHAR.json],
    ["code", code(15_000), REAL_PER_CHAR.code],
    ["hex with no boundary", hex(95_000), REAL_PER_CHAR.hex],
  ])("every chunk of %s fits a 2,048 token window", (_name, text, rate) => {
    const { chunks } = chunkText(text, { windowTokens: WINDOW });
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.text.length * rate).toBeLessThanOrEqual(WINDOW);
    }
    // nothing dropped: the chunks cover the whole text
    expect(chunks[0]?.start).toBe(0);
    expect(chunks.at(-1)?.end).toBe(text.length);
  });

  test("the chunks of prose are not smaller than before", () => {
    const prose = "Deploys go through the blue pipeline. ".repeat(2_000);
    const { chunks } = chunkText(prose, { windowTokens: WINDOW });
    const rough = chunkText(prose, {
      windowTokens: WINDOW,
      counter: (messages) => messages.reduce((sum, message) => sum + 4 + roughTextTokens(message.content.map((part) => (part.kind === "text" ? part.text : "")).join("")), 0),
    });
    expect(chunks.length).toBe(rough.chunks.length);
  });

  test("a dense text of megabytes is chunked in linear time", () => {
    const text = hex(2_000_000);
    const started = performance.now();
    chunkText(text, { windowTokens: WINDOW });
    expect(performance.now() - started).toBeLessThan(8_000);
  });
});
