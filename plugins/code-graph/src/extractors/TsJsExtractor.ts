import { EdgeKind, ParseStatus, SymbolKind } from "../Names";
import type {
  ExtractedFile,
  ExtractedImport,
  ExtractedRef,
  ExtractedSymbol,
  LanguageExtractor,
} from "../Types";
import { computeRefBloom, computeSurfaceSha, stripCommentsKeepLines } from "./Surface";

type BunLoader = "ts" | "tsx" | "js" | "jsx";

const CALL_SKIP_KEYWORDS = new Set([
  "if",
  "for",
  "while",
  "switch",
  "catch",
  "return",
  "typeof",
  "sizeof",
  "function",
  "import",
  "await",
  "yield",
  "throw",
  "delete",
  "void",
  "in",
  "instanceof",
  "case",
]);

const HTTP_VERBS = new Set(["get", "post", "put", "patch", "delete", "options", "head", "all"]);

function toBunLoader(language: string): BunLoader {
  switch (language) {
    case "tsx":
      return "tsx";
    case "javascript":
      return "js";
    case "jsx":
      return "jsx";
    default:
      return "ts";
  }
}

function buildLineStarts(text: string): readonly number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") {
      starts.push(i + 1);
    }
  }
  return starts;
}

function lineAtOffset(starts: readonly number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (starts[mid]! <= offset) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return Math.max(1, hi + 1);
}

function findBraceEndLine(strippedLines: readonly string[], startIdx: number): number {
  let depth = 0;
  let opened = false;
  for (let i = startIdx; i < strippedLines.length; i++) {
    const line = strippedLines[i]!;
    for (let c = 0; c < line.length; c++) {
      const ch = line[c];
      if (ch === "{") {
        depth++;
        opened = true;
      } else if (ch === "}") {
        depth--;
        if (opened && depth <= 0) {
          return i + 1;
        }
      }
    }
    if (!opened && line.includes(";")) {
      return i + 1;
    }
  }
  return startIdx + 1;
}

function findStatementEndLine(strippedLines: readonly string[], startIdx: number): number {
  let depth = 0;
  for (let i = startIdx; i < strippedLines.length; i++) {
    const line = strippedLines[i]!;
    for (let c = 0; c < line.length; c++) {
      const ch = line[c];
      if (ch === "{" || ch === "(" || ch === "[") depth++;
      else if (ch === "}" || ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
      else if (ch === ";" && depth === 0) return i + 1;
    }
    if (i > startIdx && depth === 0 && line.trim().length > 0 && !/[=,&|+-]$/.test(line.trim())) {
      return i + 1;
    }
  }
  return startIdx + 1;
}

function extractJsDoc(rawLines: readonly string[], lineIdx: number): string | null {
  let end = lineIdx - 1;
  while (end >= 0 && /^\s*(?:@\w.*)?$/.test(rawLines[end]!)) {
    if (rawLines[end]!.trim().length === 0) break;
    end--;
  }
  if (end < 0 || !rawLines[end]!.includes("*/")) return null;
  let start = end;
  while (start >= 0 && !rawLines[start]!.includes("/**")) {
    if (rawLines[start]!.includes("/*") && !rawLines[start]!.includes("/**")) return null;
    start--;
  }
  if (start < 0) return null;
  const cleaned = rawLines
    .slice(start, end + 1)
    .map((l) => l.replace(/^\s*\/\*\*?|\*\/\s*$/g, "").replace(/^\s*\*\s?/, "").trim())
    .filter((l) => l.length > 0)
    .join(" ");
  return cleaned.length > 0 ? cleaned : null;
}

function extractReturnType(header: string): string | null {
  const openParen = header.indexOf("(");
  if (openParen < 0) return null;
  let depth = 0;
  let closeParen = -1;
  for (let i = openParen; i < header.length; i++) {
    if (header[i] === "(") depth++;
    else if (header[i] === ")") {
      depth--;
      if (depth === 0) {
        closeParen = i;
        break;
      }
    }
  }
  if (closeParen < 0) return null;
  const after = header.slice(closeParen + 1).trim();
  if (!after.startsWith(":")) return null;
  const ret = after
    .slice(1)
    .replace(/\s*(?:=>|\{|=|;).*$/s, "")
    .trim();
  return ret.length > 0 ? ret : null;
}

function parseNamedBindings(
  clause: string,
  specifier: string,
  isReExport: boolean,
  line: number,
  out: ExtractedImport[],
): void {
  for (const part of clause.split(",")) {
    const cleaned = part.replace(/\btype\s+/g, "").trim();
    if (!cleaned) continue;
    const asMatch = /^([A-Za-z_$][\w$]*|\*)\s+as\s+([A-Za-z_$][\w$]*)$/.exec(cleaned);
    if (asMatch) {
      out.push({
        specifier,
        importedName: asMatch[1]!,
        localAlias: asMatch[2]!,
        isReExport,
        isDynamic: false,
        line,
      });
    } else if (/^[A-Za-z_$][\w$]*$/.test(cleaned)) {
      out.push({
        specifier,
        importedName: cleaned,
        localAlias: cleaned,
        isReExport,
        isDynamic: false,
        line,
      });
    }
  }
}

function extractImports(
  content: string,
  stripped: string,
  starts: readonly number[],
  loader: BunLoader,
): ExtractedImport[] {
  const imports: ExtractedImport[] = [];
  const seenKey = new Set<string>();
  const pushUnique = (imp: ExtractedImport) => {
    const key = `${imp.line}|${imp.specifier}|${imp.importedName}|${imp.localAlias}|${imp.isReExport}|${imp.isDynamic}`;
    if (!seenKey.has(key)) {
      seenKey.add(key);
      imports.push(imp);
    }
  };

  const esmRe =
    /\b(import|export)\s+(?:type\s+)?([\s\S]*?)\s+from\s*(['"])\s*\3|\bimport\s*(['"])\s*\4/g;
  for (const m of stripped.matchAll(esmRe)) {
    const idx = m.index ?? 0;
    const rawSlice = content.slice(idx, idx + m[0].length);
    const specMatch = /(['"])([^'"]+)\1\s*$/.exec(rawSlice);
    if (!specMatch) continue;
    const specifier = specMatch[2]!;
    const line = lineAtOffset(starts, idx);
    if (!m[1]) {
      pushUnique({ specifier, importedName: "*", localAlias: "*", isReExport: false, isDynamic: false, line });
      continue;
    }
    const isReExport = m[1] === "export";
    const clause = (m[2] ?? "").trim();
    if (clause === "*") {
      pushUnique({ specifier, importedName: "*", localAlias: "*", isReExport, isDynamic: false, line });
      continue;
    }
    const nsMatch = /^\*\s+as\s+([A-Za-z_$][\w$]*)$/.exec(clause);
    if (nsMatch) {
      pushUnique({ specifier, importedName: "*", localAlias: nsMatch[1]!, isReExport, isDynamic: false, line });
      continue;
    }
    const braceStart = clause.indexOf("{");
    const braceEnd = clause.lastIndexOf("}");
    if (braceStart >= 0 && braceEnd > braceStart) {
      const before = clause.slice(0, braceStart).replace(/,/g, "").trim();
      if (before && /^[A-Za-z_$][\w$]*$/.test(before)) {
        pushUnique({ specifier, importedName: "default", localAlias: before, isReExport, isDynamic: false, line });
      }
      const named: ExtractedImport[] = [];
      parseNamedBindings(clause.slice(braceStart + 1, braceEnd), specifier, isReExport, line, named);
      for (const n of named) pushUnique(n);
    } else if (/^[A-Za-z_$][\w$]*$/.test(clause)) {
      pushUnique({ specifier, importedName: "default", localAlias: clause, isReExport, isDynamic: false, line });
    }
  }

  for (const m of stripped.matchAll(/(?:\bimport|\brequire)\s*\(\s*(['"])\s*\1\s*\)/g)) {
    const idx = m.index ?? 0;
    const rawSlice = content.slice(idx, idx + m[0].length);
    const specMatch = /(['"])([^'"]+)\1/.exec(rawSlice);
    if (!specMatch) continue;
    const isDynamic = m[0].startsWith("import");
    pushUnique({
      specifier: specMatch[2]!,
      importedName: "*",
      localAlias: "*",
      isReExport: false,
      isDynamic,
      line: lineAtOffset(starts, idx),
    });
  }

  try {
    const transpiler = new Bun.Transpiler({ loader });
    const scanned = transpiler.scanImports(content);
    const knownSpecs = new Set(imports.map((i) => i.specifier));
    for (const sc of scanned) {
      if (!knownSpecs.has(sc.path)) {
        knownSpecs.add(sc.path);
        pushUnique({
          specifier: sc.path,
          importedName: "*",
          localAlias: "*",
          isReExport: false,
          isDynamic: sc.kind === "dynamic-import",
          line: 1,
        });
      }
    }
  } catch {
    // Line/brace scanner already captured recoverable imports on partial syntax.
  }

  return imports;
}

export class TsJsExtractor implements LanguageExtractor {
  readonly languages = ["typescript", "tsx", "javascript", "jsx"] as const;

  extract(_relPath: string, content: string, language: string): ExtractedFile {
    const normalized = content.replace(/\r\n/g, "\n");
    const stripped = stripCommentsKeepLines(normalized, "c");
    const rawLines = normalized.split("\n");
    const strippedLines = stripped.split("\n");
    const starts = buildLineStarts(normalized);
    const imports = extractImports(normalized, stripped, starts, toBunLoader(language));

    const symbols: ExtractedSymbol[] = [];
    const refs: ExtractedRef[] = [];
    const classRanges: { localId: string; name: string; startLine: number; endLine: number; isExported: boolean }[] = [];
    const declHeaderLines = new Set<number>();

    for (let i = 0; i < strippedLines.length; i++) {
      const sLine = strippedLines[i]!;
      const rLine = rawLines[i]!;
      const lineNo = i + 1;
      const trimmed = sLine.trim();
      if (!trimmed) continue;

      const activeClass = classRanges.find((c) => lineNo > c.startLine && lineNo < c.endLine);

      if (!activeClass) {
        const classMatch = /^(export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)(.*)$/.exec(trimmed);
        if (classMatch) {
          const isExported = Boolean(classMatch[1]);
          const name = classMatch[2]!;
          const endLine = findBraceEndLine(strippedLines, i);
          const localId = `class:${name}:${lineNo}`;
          declHeaderLines.add(lineNo);
          symbols.push({
            localId,
            kind: SymbolKind.Class,
            name,
            qualifiedName: name,
            startLine: lineNo,
            endLine,
            signature: rLine.trim().slice(0, 200),
            docstring: extractJsDoc(rawLines, i),
            returnType: null,
            parentLocalId: null,
            isExported,
          });
          classRanges.push({ localId, name, startLine: lineNo, endLine, isExported });

          const tail = classMatch[3] ?? "";
          const extMatch = /\bextends\s+([A-Za-z_$][\w$.]*)/.exec(tail);
          if (extMatch) {
            const parts = extMatch[1]!.split(".");
            refs.push({
              fromLocalId: localId,
              refName: parts[parts.length - 1]!,
              receiverHint: parts.length > 1 ? parts.slice(0, -1).join(".") : null,
              kind: EdgeKind.Extends,
              line: lineNo,
            });
          }
          const implMatch = /\bimplements\s+([^{]+)/.exec(tail);
          if (implMatch) {
            for (const rawIface of implMatch[1]!.split(",")) {
              const base = rawIface.trim().split(/[<.\s]/)[0];
              if (base && /^[A-Za-z_$][\w$]*$/.test(base)) {
                refs.push({ fromLocalId: localId, refName: base, receiverHint: null, kind: EdgeKind.Implements, line: lineNo });
              }
            }
          }
          continue;
        }

        const ifaceMatch = /^(export\s+)?interface\s+([A-Za-z_$][\w$]*)(.*)$/.exec(trimmed);
        if (ifaceMatch) {
          const name = ifaceMatch[2]!;
          const localId = `interface:${name}:${lineNo}`;
          declHeaderLines.add(lineNo);
          symbols.push({
            localId,
            kind: SymbolKind.Interface,
            name,
            qualifiedName: name,
            startLine: lineNo,
            endLine: findBraceEndLine(strippedLines, i),
            signature: rLine.trim().slice(0, 200),
            docstring: extractJsDoc(rawLines, i),
            returnType: null,
            parentLocalId: null,
            isExported: Boolean(ifaceMatch[1]),
          });
          const extMatch = /\bextends\s+([^{]+)/.exec(ifaceMatch[3] ?? "");
          if (extMatch) {
            for (const rawBase of extMatch[1]!.split(",")) {
              const base = rawBase.trim().split(/[<.\s]/)[0];
              if (base && /^[A-Za-z_$][\w$]*$/.test(base)) {
                refs.push({ fromLocalId: localId, refName: base, receiverHint: null, kind: EdgeKind.Extends, line: lineNo });
              }
            }
          }
          continue;
        }

        const enumMatch = /^(export\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/.exec(trimmed);
        if (enumMatch) {
          const name = enumMatch[2]!;
          declHeaderLines.add(lineNo);
          symbols.push({
            localId: `enum:${name}:${lineNo}`,
            kind: SymbolKind.Enum,
            name,
            qualifiedName: name,
            startLine: lineNo,
            endLine: findBraceEndLine(strippedLines, i),
            signature: rLine.trim().slice(0, 200),
            docstring: extractJsDoc(rawLines, i),
            returnType: null,
            parentLocalId: null,
            isExported: Boolean(enumMatch[1]),
          });
          continue;
        }

        const typeMatch = /^(export\s+)?type\s+([A-Za-z_$][\w$]*)\b/.exec(trimmed);
        if (typeMatch && trimmed.includes("=")) {
          const name = typeMatch[2]!;
          declHeaderLines.add(lineNo);
          symbols.push({
            localId: `type:${name}:${lineNo}`,
            kind: SymbolKind.TypeAlias,
            name,
            qualifiedName: name,
            startLine: lineNo,
            endLine: findStatementEndLine(strippedLines, i),
            signature: rLine.trim().slice(0, 200),
            docstring: extractJsDoc(rawLines, i),
            returnType: null,
            parentLocalId: null,
            isExported: Boolean(typeMatch[1]),
          });
          continue;
        }

        const fnMatch = /^(export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s+([A-Za-z_$][\w$]*)\s*[<(]/.exec(trimmed);
        if (fnMatch) {
          const name = fnMatch[2]!;
          const header = rawLines.slice(i, Math.min(rawLines.length, i + 4)).join(" ");
          declHeaderLines.add(lineNo);
          symbols.push({
            localId: `fn:${name}:${lineNo}`,
            kind: SymbolKind.Function,
            name,
            qualifiedName: name,
            startLine: lineNo,
            endLine: findBraceEndLine(strippedLines, i),
            signature: rLine.trim().slice(0, 200),
            docstring: extractJsDoc(rawLines, i),
            returnType: extractReturnType(header),
            parentLocalId: null,
            isExported: Boolean(fnMatch[1]),
          });
          continue;
        }

        const varFnMatch =
          /^(export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=>/.exec(
            trimmed,
          ) ?? /^(export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?function\b/.exec(trimmed);
        if (varFnMatch && (varFnMatch[1] || /^\S/.test(sLine))) {
          const name = varFnMatch[2]!;
          const endLine = trimmed.includes("{") ? findBraceEndLine(strippedLines, i) : findStatementEndLine(strippedLines, i);
          declHeaderLines.add(lineNo);
          symbols.push({
            localId: `fn:${name}:${lineNo}`,
            kind: SymbolKind.Function,
            name,
            qualifiedName: name,
            startLine: lineNo,
            endLine,
            signature: rLine.trim().slice(0, 200),
            docstring: extractJsDoc(rawLines, i),
            returnType: extractReturnType(rLine),
            parentLocalId: null,
            isExported: Boolean(varFnMatch[1]),
          });
          continue;
        }

        const constMatch = /^(export\s+)const\s+([A-Za-z_$][\w$]*)\b/.exec(trimmed);
        if (constMatch) {
          const name = constMatch[2]!;
          symbols.push({
            localId: `const:${name}:${lineNo}`,
            kind: SymbolKind.Constant,
            name,
            qualifiedName: name,
            startLine: lineNo,
            endLine: trimmed.includes("{") ? findBraceEndLine(strippedLines, i) : findStatementEndLine(strippedLines, i),
            signature: rLine.trim().slice(0, 200),
            docstring: extractJsDoc(rawLines, i),
            returnType: null,
            parentLocalId: null,
            isExported: true,
          });
        }
      } else {
        const methodMatch =
          /^(?:(?:public|private|protected|static|readonly|override|abstract|async|get|set)\s+)*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(/.exec(
            trimmed,
          );
        if (methodMatch && !CALL_SKIP_KEYWORDS.has(methodMatch[1]!)) {
          const mName = methodMatch[1]!;
          let classDepth = 0;
          for (let k = activeClass.startLine - 1; k < i; k++) {
            for (const ch of strippedLines[k]!) {
              if (ch === "{") classDepth++;
              else if (ch === "}") classDepth--;
            }
          }
          if (classDepth === 1) {
            const qualifiedName = `${activeClass.name}.${mName}`;
            const header = rawLines.slice(i, Math.min(rawLines.length, i + 4)).join(" ");
            declHeaderLines.add(lineNo);
            symbols.push({
              localId: `method:${qualifiedName}:${lineNo}`,
              kind: SymbolKind.Method,
              name: mName,
              qualifiedName,
              startLine: lineNo,
              endLine: findBraceEndLine(strippedLines, i),
              signature: rLine.trim().slice(0, 200),
              docstring: extractJsDoc(rawLines, i),
              returnType: extractReturnType(header),
              parentLocalId: activeClass.localId,
              isExported: activeClass.isExported && !/^private\b/.test(trimmed),
            });
          }
        }
      }

      const routeMatch = /\b([A-Za-z_$][\w$]*)\.(get|post|put|patch|delete|options|head|all)\s*\(\s*(['"`])([^'"`]+)\3/.exec(
        rLine,
      );
      if (routeMatch && HTTP_VERBS.has(routeMatch[2]!.toLowerCase())) {
        const verb = routeMatch[2]!.toUpperCase();
        const routePath = routeMatch[4]!;
        if (routePath.startsWith("/")) {
          const name = `${verb} ${routePath}`;
          symbols.push({
            localId: `route:${name}:${lineNo}`,
            kind: SymbolKind.Route,
            name,
            qualifiedName: name,
            startLine: lineNo,
            endLine: findStatementEndLine(strippedLines, i),
            signature: rLine.trim().slice(0, 200),
            docstring: null,
            returnType: null,
            parentLocalId: null,
            isExported: false,
          });
        }
      }
    }

    const enclosingAt = (lineNo: number): string | null => {
      let best: ExtractedSymbol | null = null;
      for (const sym of symbols) {
        if (sym.kind === SymbolKind.Route) continue;
        if (lineNo >= sym.startLine && lineNo <= sym.endLine) {
          if (!best || sym.endLine - sym.startLine <= best.endLine - best.startLine) {
            best = sym;
          }
        }
      }
      return best ? best.localId : null;
    };

    const callRe = /\b(new\s+)?(?:([A-Za-z_$][\w$]*)\s*\.\s*)?([A-Za-z_$][\w$]*)\s*(?:<[^>()]*>)?\s*\(/g;
    for (let i = 0; i < strippedLines.length; i++) {
      const lineNo = i + 1;
      const sLine = strippedLines[i]!;
      const fromLocalId = enclosingAt(lineNo);
      for (const m of sLine.matchAll(callRe)) {
        const isNew = Boolean(m[1]);
        const recv = m[2] ?? null;
        const fnName = m[3]!;
        if (!isNew && !recv && CALL_SKIP_KEYWORDS.has(fnName)) continue;
        if (!isNew && !recv && declHeaderLines.has(lineNo)) {
          const ownsLine = symbols.some((s) => s.startLine === lineNo && s.name === fnName);
          if (ownsLine) continue;
        }
        if (fnName === "super") {
          refs.push({ fromLocalId, refName: "super", receiverHint: "super", kind: EdgeKind.Calls, line: lineNo });
          continue;
        }
        refs.push({
          fromLocalId,
          refName: fnName,
          receiverHint: recv,
          kind: EdgeKind.Calls,
          line: lineNo,
        });
      }
    }

    const bloomTokens = new Set<string>();
    for (const imp of imports) {
      if (imp.importedName !== "*") bloomTokens.add(imp.importedName);
      if (imp.localAlias !== "*") bloomTokens.add(imp.localAlias);
    }
    for (const ref of refs) {
      bloomTokens.add(ref.refName);
      if (ref.receiverHint) bloomTokens.add(ref.receiverHint);
    }

    return {
      language,
      parseStatus: ParseStatus.Ok,
      lineCount: rawLines.length,
      surfaceSha: computeSurfaceSha(symbols, imports),
      refBloomHex: computeRefBloom(bloomTokens),
      symbols,
      imports,
      refs,
    };
  }
}
