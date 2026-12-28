import { createHash } from "node:crypto";
import { assertNever } from "@agent-harness/plugin-sdk";
import type { ExtractedImport, ExtractedSymbol } from "../Types";

export type CommentStyle = "c" | "hash" | "sql";

const GENERATED_PATH_RE = /(?:^|\/)(?:dist|generated)\/|\.(?:pb\.go|pb\.ts|gen\.ts|g\.dart|min\.js)$/i;
const GENERATED_HEADER_RE = /@generated\b|\bDO NOT EDIT\b/i;
const TEST_PATH_RE =
  /(?:^|\/)(?:tests?|__tests__|specs?)\/|\.(?:test|spec)\.[a-z0-9]+$|_test\.(?:go|py|rs)$/i;

const BLOOM_SEEDS = [0x811c9dc5, 0x9e3779b9, 0x85ebca6b] as const;
const EMPTY_BLOOM_HEX = "0".repeat(64);

export function splitIdentifierSegments(name: string): readonly string[] {
  const spaced = name
    .replace(/[^A-Za-z0-9]+/g, " ")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .trim();

  if (spaced.length === 0) {
    return [];
  }

  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of spaced.split(/\s+/)) {
    const lower = raw.toLowerCase();
    if (lower.length >= 2 && !seen.has(lower)) {
      seen.add(lower);
      result.push(lower);
    }
  }
  return result;
}

export function computeSurfaceSha(
  symbols: readonly ExtractedSymbol[],
  imports: readonly ExtractedImport[],
): string {
  const exportedLines: string[] = [];
  for (const sym of symbols) {
    if (sym.isExported) {
      exportedLines.push(
        `${sym.kind}|${sym.qualifiedName}|${sym.signature}|${sym.returnType ?? ""}`,
      );
    }
  }
  exportedLines.sort();

  const reExportLines: string[] = [];
  for (const imp of imports) {
    if (imp.isReExport) {
      reExportLines.push(`${imp.specifier}|${imp.importedName}|${imp.localAlias}`);
    }
  }
  reExportLines.sort();

  const payload = `S:\n${exportedLines.join("\n")}\nR:\n${reExportLines.join("\n")}`;
  return createHash("sha256").update(payload).digest("hex");
}

function bloomBitIndex(lower: string, seed: number): number {
  let h = seed >>> 0;
  for (let i = 0; i < lower.length; i++) {
    h ^= lower.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  h ^= h >>> 16;
  return h & 255;
}

export function computeRefBloom(identifiers: Iterable<string>): string {
  const bytes = new Uint8Array(32);
  let hasAny = false;
  for (const raw of identifiers) {
    const lower = raw.trim().toLowerCase();
    if (lower.length === 0) {
      continue;
    }
    hasAny = true;
    for (const seed of BLOOM_SEEDS) {
      const bit = bloomBitIndex(lower, seed);
      const idx = bit >>> 3;
      bytes[idx] = (bytes[idx] ?? 0) | (1 << (bit & 7));
    }
  }
  return hasAny ? Buffer.from(bytes).toString("hex") : EMPTY_BLOOM_HEX;
}

export function testRefBloom(bloomHex: string, identifier: string): boolean {
  const lower = identifier.trim().toLowerCase();
  if (lower.length === 0 || bloomHex.length !== 64) {
    return false;
  }
  for (const seed of BLOOM_SEEDS) {
    const bit = bloomBitIndex(lower, seed);
    const byteOffset = (bit >>> 3) * 2;
    const byteVal = Number.parseInt(bloomHex.slice(byteOffset, byteOffset + 2), 16);
    if (Number.isNaN(byteVal) || (byteVal & (1 << (bit & 7))) === 0) {
      return false;
    }
  }
  return true;
}

export function isGeneratedPath(relPath: string, headSample?: string): boolean {
  const normalized = relPath.replace(/\\/g, "/");
  if (GENERATED_PATH_RE.test(normalized)) {
    return true;
  }
  if (headSample !== undefined && headSample.length > 0) {
    const firstFiveLines = headSample.split(/\r?\n/, 5).join("\n");
    if (GENERATED_HEADER_RE.test(firstFiveLines)) {
      return true;
    }
  }
  return false;
}

export function isTestPath(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, "/");
  return TEST_PATH_RE.test(normalized);
}

function isRustLifetime(source: string, quoteIdx: number): boolean {
  const prev = quoteIdx > 0 ? source[quoteIdx - 1] : "";
  if (prev !== "&" && prev !== "<" && prev !== " " && prev !== ":" && prev !== "+") {
    return false;
  }
  let end = quoteIdx + 1;
  while (end < source.length && /[A-Za-z0-9_]/.test(source[end]!)) {
    end++;
  }
  if (end === quoteIdx + 1) {
    return false;
  }
  return source[end] !== "'";
}

function hasClosingQuoteOnLine(source: string, fromIdx: number, quote: string): boolean {
  for (let i = fromIdx; i < source.length; i++) {
    const ch = source[i]!;
    if (ch === "\n") {
      return false;
    }
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === quote) {
      return true;
    }
  }
  return false;
}

function stripCStyle(source: string): string {
  const out: string[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    const next = source[i + 1];
    if (ch === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") {
        out.push(" ");
        i++;
      }
      continue;
    }
    if (ch === "/" && next === "*") {
      out.push(" ", " ");
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) {
        out.push(source[i] === "\n" ? "\n" : " ");
        i++;
      }
      if (i < source.length) {
        out.push(" ", " ");
        i += 2;
      }
      continue;
    }
    if (ch === "`") {
      out.push("`");
      i++;
      while (i < source.length && source[i] !== "`") {
        if (source[i] === "\\" && i + 1 < source.length && source[i + 1] !== "\n") {
          out.push(" ", " ");
          i += 2;
          continue;
        }
        out.push(source[i] === "\n" ? "\n" : " ");
        i++;
      }
      if (i < source.length) {
        out.push("`");
        i++;
      }
      continue;
    }
    if (
      (ch === '"' || ch === "'") &&
      !(ch === "'" && isRustLifetime(source, i)) &&
      hasClosingQuoteOnLine(source, i + 1, ch)
    ) {
      const quote = ch;
      out.push(quote);
      i++;
      while (i < source.length && source[i] !== quote && source[i] !== "\n") {
        if (source[i] === "\\" && i + 1 < source.length && source[i + 1] !== "\n") {
          out.push(" ", " ");
          i += 2;
          continue;
        }
        out.push(" ");
        i++;
      }
      if (i < source.length && source[i] === quote) {
        out.push(quote);
        i++;
      }
      continue;
    }
    out.push(ch);
    i++;
  }
  return out.join("");
}

function stripHashStyle(source: string): string {
  const out: string[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    if (ch === "#") {
      while (i < source.length && source[i] !== "\n") {
        out.push(" ");
        i++;
      }
      continue;
    }
    const triple = source.slice(i, i + 3);
    if (triple === '"""' || triple === "'''") {
      out.push(triple);
      i += 3;
      while (i < source.length && source.slice(i, i + 3) !== triple) {
        out.push(source[i] === "\n" ? "\n" : " ");
        i++;
      }
      if (i < source.length) {
        out.push(triple);
        i += 3;
      }
      continue;
    }
    if ((ch === '"' || ch === "'") && hasClosingQuoteOnLine(source, i + 1, ch)) {
      const quote = ch;
      out.push(quote);
      i++;
      while (i < source.length && source[i] !== quote && source[i] !== "\n") {
        if (source[i] === "\\" && i + 1 < source.length && source[i + 1] !== "\n") {
          out.push(" ", " ");
          i += 2;
          continue;
        }
        out.push(" ");
        i++;
      }
      if (i < source.length && source[i] === quote) {
        out.push(quote);
        i++;
      }
      continue;
    }
    out.push(ch);
    i++;
  }
  return out.join("");
}

function stripSqlStyle(source: string): string {
  const out: string[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    const next = source[i + 1];
    if (ch === "-" && next === "-") {
      while (i < source.length && source[i] !== "\n") {
        out.push(" ");
        i++;
      }
      continue;
    }
    if (ch === "/" && next === "*") {
      out.push(" ", " ");
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) {
        out.push(source[i] === "\n" ? "\n" : " ");
        i++;
      }
      if (i < source.length) {
        out.push(" ", " ");
        i += 2;
      }
      continue;
    }
    if (ch === "'") {
      out.push("'");
      i++;
      while (i < source.length) {
        if (source[i] === "'" && source[i + 1] === "'") {
          out.push(" ", " ");
          i += 2;
          continue;
        }
        if (source[i] === "'") {
          out.push("'");
          i++;
          break;
        }
        out.push(source[i] === "\n" ? "\n" : " ");
        i++;
      }
      continue;
    }
    out.push(ch);
    i++;
  }
  return out.join("");
}

export function stripCommentsKeepLines(source: string, style: CommentStyle): string {
  switch (style) {
    case "c":
      return stripCStyle(source);
    case "hash":
      return stripHashStyle(source);
    case "sql":
      return stripSqlStyle(source);
    default:
      return assertNever(style);
  }
}
