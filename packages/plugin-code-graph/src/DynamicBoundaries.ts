import { DynamicBoundaryForm } from "./Names";
import type { DynamicBoundary } from "./Types";

const NON_CALL_KEYWORDS: ReadonlySet<string> = new Set([
  "if",
  "while",
  "for",
  "switch",
  "catch",
  "return",
  "throw",
  "case",
  "delete",
  "typeof",
  "void",
  "yield",
  "await",
  "in",
  "of",
  "new",
]);

export function blankCommentsAndStringsPreserveOffsets(source: string): string {
  const chars = Array.from(source);
  const len = chars.length;
  let i = 0;
  let lineWhitespaceOnly = true;

  while (i < len) {
    const ch = chars[i]!;

    if (ch === "\n") {
      lineWhitespaceOnly = true;
      i += 1;
      continue;
    }

    if (ch === "\r" || ch === " " || ch === "\t") {
      i += 1;
      continue;
    }

    // Line comment: //...
    if (ch === "/" && i + 1 < len && chars[i + 1] === "/") {
      chars[i] = " ";
      chars[i + 1] = " ";
      i += 2;
      while (i < len && chars[i] !== "\n") {
        if (chars[i] !== "\r") {
          chars[i] = " ";
        }
        i += 1;
      }
      continue;
    }

    // Block comment: /*...*/
    if (ch === "/" && i + 1 < len && chars[i + 1] === "*") {
      chars[i] = " ";
      chars[i + 1] = " ";
      i += 2;
      while (i < len) {
        if (chars[i] === "*" && i + 1 < len && chars[i + 1] === "/") {
          chars[i] = " ";
          chars[i + 1] = " ";
          i += 2;
          break;
        }
        if (chars[i] !== "\n" && chars[i] !== "\r") {
          chars[i] = " ";
        }
        if (chars[i] === "\n") {
          lineWhitespaceOnly = true;
        }
        i += 1;
      }
      continue;
    }

    // Hash line comment at line/whitespace start: #...
    if (ch === "#" && lineWhitespaceOnly) {
      chars[i] = " ";
      i += 1;
      while (i < len && chars[i] !== "\n") {
        if (chars[i] !== "\r") {
          chars[i] = " ";
        }
        i += 1;
      }
      continue;
    }

    lineWhitespaceOnly = false;

    // String or template literal: keep opening/closing quotes, blank interior preserving newlines
    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch;
      i += 1;
      while (i < len) {
        const cur = chars[i]!;
        if (cur === "\\") {
          chars[i] = " ";
          if (i + 1 < len) {
            const next = chars[i + 1]!;
            if (next !== "\n" && next !== "\r") {
              chars[i + 1] = " ";
            } else if (next === "\n") {
              lineWhitespaceOnly = true;
            }
            i += 2;
            continue;
          }
          i += 1;
          continue;
        }
        if (cur === quote) {
          i += 1;
          break;
        }
        if (cur === "\n") {
          lineWhitespaceOnly = true;
        } else if (cur !== "\r") {
          chars[i] = " ";
        }
        i += 1;
      }
      continue;
    }

    i += 1;
  }

  return chars.join("");
}

function buildLineStarts(text: string): readonly number[] {
  const starts: number[] = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      starts.push(i + 1);
    }
  }
  return starts;
}

function lineOffsetAt(lineStarts: readonly number[], index: number): number {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lineStarts[mid]! <= index) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return Math.max(0, hi);
}

function unescapeSimpleString(rawInner: string): string {
  return rawInner.replace(/\\(['"`\\nrt])/g, (_m, c: string) => {
    switch (c) {
      case "n":
        return "\n";
      case "r":
        return "\r";
      case "t":
        return "\t";
      default:
        return c;
    }
  });
}

function parsePureStringLiteral(expr: string): string | null {
  const trimmed = expr.trim();
  if (trimmed.length < 2) {
    return null;
  }
  const quote = trimmed[0]!;
  if ((quote !== "'" && quote !== '"' && quote !== "`") || trimmed[trimmed.length - 1] !== quote) {
    return null;
  }

  // Ensure no unescaped closing quote inside, and for template literals ensure no ${...}
  let i = 1;
  const end = trimmed.length - 1;
  while (i < end) {
    const ch = trimmed[i]!;
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === quote) {
      return null;
    }
    if (quote === "`" && ch === "$" && i + 1 < end && trimmed[i + 1] === "{") {
      return null;
    }
    i += 1;
  }

  return unescapeSimpleString(trimmed.slice(1, end));
}

function extractFirstArgText(originalSource: string, blankedSource: string, openParenIdx: number): string {
  let depth = 1;
  let i = openParenIdx + 1;
  const limit = Math.min(blankedSource.length, openParenIdx + 512);
  while (i < limit && depth > 0) {
    const ch = blankedSource[i]!;
    if (ch === "(" || ch === "[" || ch === "{") {
      depth += 1;
    } else if (ch === ")" || ch === "]" || ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return originalSource.slice(openParenIdx + 1, i).trim();
      }
    } else if (ch === "," && depth === 1) {
      return originalSource.slice(openParenIdx + 1, i).trim();
    }
    i += 1;
  }
  return originalSource.slice(openParenIdx + 1, i).trim();
}

function extractMatchingParenArgText(
  originalSource: string,
  blankedSource: string,
  openParenIdx: number,
): { readonly argText: string; readonly closeParenIdx: number } | null {
  let depth = 1;
  let i = openParenIdx + 1;
  const limit = Math.min(blankedSource.length, openParenIdx + 512);
  while (i < limit && depth > 0) {
    const ch = blankedSource[i]!;
    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth -= 1;
      if (depth === 0) {
        return {
          argText: originalSource.slice(openParenIdx + 1, i).trim(),
          closeParenIdx: i,
        };
      }
    }
    i += 1;
  }
  return null;
}

interface RawBoundaryHit {
  readonly offset: number;
  readonly line: number;
  readonly form: DynamicBoundaryForm;
  readonly snippet: string;
  readonly staticKey: string | null;
}

export function scanDynamicBoundaries(input: {
  readonly relPath: string;
  readonly symbolName: string;
  readonly startLine: number;
  readonly bodyText: string;
}): readonly DynamicBoundary[] {
  if (input.bodyText.length === 0) {
    return [];
  }

  const blanked = blankCommentsAndStringsPreserveOffsets(input.bodyText);
  const lineStarts = buildLineStarts(input.bodyText);
  const lines = input.bodyText.split("\n");
  const hits: RawBoundaryHit[] = [];

  const makeHit = (offset: number, form: DynamicBoundaryForm, staticKey: string | null): void => {
    const relLine = lineOffsetAt(lineStarts, offset);
    const snippet = (lines[relLine] ?? "").trim().slice(0, 160);
    hits.push({
      offset,
      line: input.startLine + relLine,
      form,
      snippet,
      staticKey,
    });
  };

  // 1. ComputedCall: obj[expr](
  const computedCallRe = /([a-zA-Z_$][a-zA-Z0-9_$]*|\)|\])\s*\[([^\[\]\n]+)\]\s*\(/g;
  for (let match = computedCallRe.exec(blanked); match !== null; match = computedCallRe.exec(blanked)) {
    const receiverToken = match[1]!;
    if (NON_CALL_KEYWORDS.has(receiverToken)) {
      continue;
    }
    const bracketOpen = blanked.indexOf("[", match.index + receiverToken.length);
    const bracketClose = blanked.indexOf("]", bracketOpen + 1);
    const rawKeyExpr =
      bracketOpen >= 0 && bracketClose > bracketOpen ? input.bodyText.slice(bracketOpen + 1, bracketClose) : "";
    const staticKey = parsePureStringLiteral(rawKeyExpr);
    makeHit(match.index, DynamicBoundaryForm.ComputedCall, staticKey);
  }

  // 2. DynamicImport: import(nonLiteral) or require(nonLiteral)
  const dynamicImportRe = /\b(import|require)\s*\(/g;
  for (let match = dynamicImportRe.exec(blanked); match !== null; match = dynamicImportRe.exec(blanked)) {
    const idx = match.index;
    let prevNonWs = idx - 1;
    while (prevNonWs >= 0 && (blanked[prevNonWs] === " " || blanked[prevNonWs] === "\t")) {
      prevNonWs -= 1;
    }
    if (prevNonWs >= 0 && blanked[prevNonWs] === ".") {
      continue;
    }
    const openParenIdx = idx + match[0].length - 1;
    const parsed = extractMatchingParenArgText(input.bodyText, blanked, openParenIdx);
    if (!parsed || parsed.argText.length === 0) {
      continue;
    }
    // Skip method definitions like `require(id) {`
    const afterParen = blanked.slice(parsed.closeParenIdx + 1).trimStart();
    if (afterParen.startsWith("{")) {
      continue;
    }
    if (parsePureStringLiteral(parsed.argText) !== null) {
      continue;
    }
    makeHit(idx, DynamicBoundaryForm.DynamicImport, null);
  }

  // 3. Reflection: Reflect.apply(, getattr(, .getMethod(
  const reflectionRe = /(?:\bReflect\.apply|\bgetattr|\.getMethod)\s*\(/g;
  for (let match = reflectionRe.exec(blanked); match !== null; match = reflectionRe.exec(blanked)) {
    makeHit(match.index, DynamicBoundaryForm.Reflection, null);
  }

  // 4. EventBus: \b(?:emit|publish|dispatch|subscribe|on)\s*\(
  const eventBusRe = /\b(?:emit|publish|dispatch|subscribe|on)\s*\(/g;
  for (let match = eventBusRe.exec(blanked); match !== null; match = eventBusRe.exec(blanked)) {
    const idx = match.index;
    const before = blanked.slice(Math.max(0, idx - 16), idx);
    if (/\bfunction\s+$/.test(before)) {
      continue;
    }
    const openParenIdx = idx + match[0].length - 1;
    const firstArg = extractFirstArgText(input.bodyText, blanked, openParenIdx);
    let staticKey = parsePureStringLiteral(firstArg);
    if (staticKey === null) {
      const enumToken = /^([A-Z][A-Za-z0-9_]*\.[A-Za-z0-9_]+)\b/.exec(firstArg);
      if (enumToken) {
        staticKey = enumToken[1]!;
      }
    }
    makeHit(idx, DynamicBoundaryForm.EventBus, staticKey);
  }

  // 5. RegistryLookup: \bctx\.[a-zA-Z0-9_]+\.(?:get|require|register)\s*\(
  const registryRe = /\bctx\.[a-zA-Z0-9_]+\.(?:get|require|register)\s*\(/g;
  for (let match = registryRe.exec(blanked); match !== null; match = registryRe.exec(blanked)) {
    const openParenIdx = match.index + match[0].length - 1;
    const firstArg = extractFirstArgText(input.bodyText, blanked, openParenIdx);
    const staticKey = parsePureStringLiteral(firstArg);
    makeHit(match.index, DynamicBoundaryForm.RegistryLookup, staticKey);
  }

  hits.sort((a, b) => a.line - b.line || a.offset - b.offset);

  const seen = new Set<string>();
  const results: DynamicBoundary[] = [];
  for (const hit of hits) {
    const dedupeKey = `${hit.form}\0${hit.staticKey ?? hit.line}`;
    if (seen.has(dedupeKey)) {
      continue;
    }
    seen.add(dedupeKey);
    results.push({
      relPath: input.relPath,
      symbolName: input.symbolName,
      line: hit.line,
      form: hit.form,
      snippet: hit.snippet,
      staticKey: hit.staticKey,
    });
  }

  return results;
}
