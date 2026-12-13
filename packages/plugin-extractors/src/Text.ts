import { bareMediaType } from "@agent-harness/sessions/files/Extractor";
import type { IExtraction, IFileExtractor, IFileInput, IFileLimits } from "@agent-harness/sessions/files/Extractor";

import { UnitBuilder } from "./Units";

const VERSION = "1";

/** Text-like media types: `text/*`, JSON, YAML, XML and the `+json` and `+xml` suffixes. */
export function isTextLike(mediaType: string): boolean {
  return (
    mediaType.startsWith("text/") ||
    mediaType === "application/json" ||
    mediaType === "application/xml" ||
    mediaType === "application/yaml" ||
    mediaType === "application/x-yaml" ||
    mediaType === "application/x-ndjson" ||
    mediaType.endsWith("+json") ||
    mediaType.endsWith("+xml")
  );
}

/** Text from bytes: UTF-8 (BOM dropped), UTF-16 with a BOM, and for invalid UTF-8 windows-1252 with a warning. */
export function decodeText(bytes: Uint8Array, warnings: string[]): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  }
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  }
  const start = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(start));
  } catch {
    warnings.push("bytes are not valid UTF-8: decoded as windows-1252");
    return new TextDecoder("windows-1252").decode(bytes.subarray(start));
  }
}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "-", mdash: "-", hellip: "..." };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body.startsWith("#")) {
      const code = body[1] === "x" || body[1] === "X" ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    }
    return NAMED[body.toLowerCase()] ?? whole;
  });
}

/** HTML as readable text: script, style and comments dropped, headings as `#` lines, blocks on their own lines. */
export function htmlToText(html: string): string {
  const body = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript|template|head)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi, (_whole, level: string, inner: string) => `\n\n${"#".repeat(Number(level))} ${inner.replace(/<[^>]*>/g, "").trim()}\n\n`)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|section|article|li|tr|ul|ol|table|blockquote|pre)\s*>/gi, "\n")
    .replace(/<\/(td|th)\s*>/gi, "\t")
    .replace(/<li\b[^>]*>/gi, "- ")
    .replace(/<[^>]*>/g, "");
  return decodeEntities(body)
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, "").replace(/^[ \t]+(?!-)/, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const FENCE = /^\s*(```|~~~)/;

/** Split markdown-shaped text into units at headings (outside code fences); without a heading, by size. */
function split(text: string, markdown: boolean, builder: UnitBuilder): void {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let sections = 0;
  let plain = 0;
  const open = (heading: string | undefined): void => {
    if (heading !== undefined) {
      builder.begin("section", `section ${heading}`);
    } else if (markdown) {
      sections += 1;
      builder.begin("section", `section ${sections}`);
    } else {
      plain += 1;
      builder.begin("text", `text ${plain}`);
    }
  };
  open(undefined);
  let fenced = false;
  for (const line of lines) {
    if (markdown && FENCE.test(line)) {
      fenced = !fenced;
    }
    const heading = markdown && !fenced ? HEADING.exec(line) : null;
    if (heading !== null) {
      open(heading[2]);
    }
    builder.line(line);
    if (builder.full) {
      return;
    }
  }
}

/** UTF-8 (and BOM UTF-16) text, Markdown, CSV, JSON, YAML, XML and HTML as section or text units. */
export class TextExtractor implements IFileExtractor {
  readonly name = "text";
  readonly version = VERSION;
  readonly worker = { module: import.meta.url, export: "textExtractor" };

  handles(mediaType: string): boolean {
    return isTextLike(bareMediaType(mediaType));
  }

  async extract(input: IFileInput, limits: IFileLimits): Promise<IExtraction> {
    const builder = new UnitBuilder(limits, this);
    const decoded = decodeText(input.bytes, builder.warnings);
    const type = bareMediaType(input.mediaType);
    if (type === "text/html" || type === "application/xhtml+xml") {
      split(htmlToText(decoded), true, builder);
    } else {
      split(decoded, type === "text/markdown" || type === "text/x-markdown", builder);
    }
    return builder.finish();
  }
}

export const textExtractor = new TextExtractor();
