import { extname } from "node:path";
import { DEFAULT_MAX_FILE_BYTES, ParseStatus } from "../Names";
import type { ExtractedFile, LanguageExtractor } from "../Types";
import { PolyglotExtractor } from "./PolyglotExtractor";
import { computeRefBloom, computeSurfaceSha } from "./Surface";
import { TsJsExtractor } from "./TsJsExtractor";

export const EXTRACTOR_VERSION = "0.1.0-tier0";

const EXTENSION_LANGUAGE_MAP: Readonly<Record<string, string>> = {
  ".ts": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".tsx": "tsx",
  ".js": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".jsx": "jsx",
  ".py": "python",
  ".go": "go",
  ".rs": "rust",
  ".sql": "sql",
  ".md": "markdown",
  ".mdx": "markdown",
};

const EMPTY_SURFACE_SHA = computeSurfaceSha([], []);
const EMPTY_BLOOM_HEX = computeRefBloom([]);

const TS_JS_EXTRACTOR = new TsJsExtractor();
const POLYGLOT_EXTRACTOR = new PolyglotExtractor();

const LANGUAGE_DISPATCH: ReadonlyMap<string, LanguageExtractor> = (() => {
  const map = new Map<string, LanguageExtractor>();
  for (const extractor of [TS_JS_EXTRACTOR, POLYGLOT_EXTRACTOR]) {
    for (const lang of extractor.languages) {
      map.set(lang, extractor);
    }
  }
  return map;
})();

export function detectLanguage(relPath: string): string | null {
  const ext = extname(relPath).toLowerCase();
  return EXTENSION_LANGUAGE_MAP[ext] ?? null;
}

function countLines(content: string): number {
  if (content.length === 0) return 0;
  let count = 1;
  for (let i = 0; i < content.length; i++) {
    if (content.charCodeAt(i) === 10) count++;
  }
  return count;
}

function emptyExtractedFile(
  language: string,
  parseStatus: ParseStatus,
  lineCount: number,
  parseError?: string,
): ExtractedFile {
  return {
    language,
    parseStatus,
    lineCount,
    surfaceSha: EMPTY_SURFACE_SHA,
    refBloomHex: EMPTY_BLOOM_HEX,
    symbols: [],
    imports: [],
    refs: [],
    ...(parseError !== undefined ? { parseError } : {}),
  };
}

export function extractFile(relPath: string, content: string, maxBytes?: number): ExtractedFile {
  const limit = maxBytes ?? DEFAULT_MAX_FILE_BYTES;
  const byteLength = Buffer.byteLength(content, "utf8");
  const language = detectLanguage(relPath);

  if (byteLength > limit) {
    return emptyExtractedFile(language ?? "unknown", ParseStatus.SkippedLarge, countLines(content));
  }

  if (language === null) {
    return emptyExtractedFile("unknown", ParseStatus.Unsupported, countLines(content));
  }

  const extractor = LANGUAGE_DISPATCH.get(language);
  if (!extractor) {
    return emptyExtractedFile(language, ParseStatus.Unsupported, countLines(content));
  }

  try {
    return extractor.extract(relPath, content, language);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return emptyExtractedFile(language, ParseStatus.Partial, countLines(content), message);
  }
}
