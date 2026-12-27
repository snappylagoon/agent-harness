import { describe, expect, test } from "bun:test";

import { chunkText } from "@agent-harness/core/Chunking";
import { promptTokens } from "@agent-harness/core/Tokens";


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

describe("chunks respect the real window", () => {
  test.each([
    ["json", json(27_000)],
    ["code", code(15_000)],
    ["hex with no boundary", hex(95_000)],
  ])("every chunk of %s fits a 2,048 token window", (_name, text) => {
    const { chunks, budgetTokens } = chunkText(text, { windowTokens: WINDOW });
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(promptTokens(chunk.text)).toBeLessThanOrEqual(budgetTokens);
    }
    expect(chunks[0]?.start).toBe(0);
    expect(chunks.at(-1)?.end).toBe(text.length);
  });

  test("a dense text of megabytes is chunked in linear time", () => {
    const text = hex(2_000_000);
    const started = performance.now();
    chunkText(text, { windowTokens: WINDOW });
    expect(performance.now() - started).toBeLessThan(8_000);
  });
});
