import { EdgeKind, ParseStatus, SymbolKind } from "../Names";
import type {
  ExtractedFile,
  ExtractedImport,
  ExtractedRef,
  ExtractedSymbol,
  LanguageExtractor,
} from "../Types";
import { computeRefBloom, computeSurfaceSha, stripCommentsKeepLines } from "./Surface";

const PY_SKIP = new Set(["if", "for", "while", "with", "return", "yield", "assert", "print", "elif", "except", "class", "def"]);
const GO_SKIP = new Set(["if", "for", "switch", "select", "return", "func", "go", "defer", "make", "len", "cap", "new", "append", "panic"]);
const RS_SKIP = new Set(["if", "for", "while", "match", "loop", "return", "fn", "Some", "None", "Ok", "Err", "Box", "Vec"]);
const SQL_SKIP = new Set(["select", "where", "values", "set", "into", "table", "exists", "not", "null", "dual", "unnest", "lateral"]);

function findBraceEnd(lines: readonly string[], startIdx: number): number {
  let depth = 0;
  let opened = false;
  for (let i = startIdx; i < lines.length; i++) {
    for (const ch of lines[i]!) {
      if (ch === "{") {
        depth++;
        opened = true;
      } else if (ch === "}") {
        depth--;
        if (opened && depth <= 0) return i + 1;
      }
    }
    if (!opened && lines[i]!.includes(";")) return i + 1;
  }
  return startIdx + 1;
}

function findPythonBlockEnd(strippedLines: readonly string[], startIdx: number, baseIndent: number): number {
  let lastContentLine = startIdx + 1;
  for (let i = startIdx + 1; i < strippedLines.length; i++) {
    const trimmed = strippedLines[i]!.trim();
    if (!trimmed) continue;
    const indent = strippedLines[i]!.length - strippedLines[i]!.trimStart().length;
    if (indent <= baseIndent) break;
    lastContentLine = i + 1;
  }
  return lastContentLine;
}

function enclosingSymbolAt(symbols: readonly ExtractedSymbol[], lineNo: number): string | null {
  let best: ExtractedSymbol | null = null;
  for (const sym of symbols) {
    if (lineNo >= sym.startLine && lineNo <= sym.endLine) {
      if (!best || sym.endLine - sym.startLine <= best.endLine - best.startLine) {
        best = sym;
      }
    }
  }
  return best ? best.localId : null;
}

function finalizeExtracted(
  language: string,
  lineCount: number,
  symbols: readonly ExtractedSymbol[],
  imports: readonly ExtractedImport[],
  refs: readonly ExtractedRef[],
): ExtractedFile {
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
    lineCount,
    surfaceSha: computeSurfaceSha(symbols, imports),
    refBloomHex: computeRefBloom(bloomTokens),
    symbols,
    imports,
    refs,
  };
}

function extractPython(rawLines: readonly string[], stripped: string): ExtractedFile {
  const sLines = stripped.split("\n");
  const symbols: ExtractedSymbol[] = [];
  const imports: ExtractedImport[] = [];
  const refs: ExtractedRef[] = [];
  const classes: { localId: string; name: string; indent: number; startLine: number; endLine: number }[] = [];
  const declHeaders = new Set<number>();

  for (let i = 0; i < sLines.length; i++) {
    const sLine = sLines[i]!;
    const trimmed = sLine.trim();
    if (!trimmed) continue;
    const lineNo = i + 1;
    const indent = sLine.length - sLine.trimStart().length;

    const fromImp = /^from\s+([.\w]+)\s+import\s+(.+)$/.exec(trimmed);
    if (fromImp) {
      const spec = fromImp[1]!;
      for (const part of fromImp[2]!.replace(/[()]/g, "").split(",")) {
        const clean = part.trim();
        if (!clean) continue;
        const asM = /^(\w+)\s+as\s+(\w+)$/.exec(clean);
        imports.push({
          specifier: spec,
          importedName: asM ? asM[1]! : clean,
          localAlias: asM ? asM[2]! : clean,
          isReExport: false,
          isDynamic: false,
          line: lineNo,
        });
      }
      continue;
    }
    const plainImp = /^import\s+(.+)$/.exec(trimmed);
    if (plainImp) {
      for (const part of plainImp[1]!.split(",")) {
        const clean = part.trim();
        const asM = /^([.\w]+)\s+as\s+(\w+)$/.exec(clean);
        const spec = asM ? asM[1]! : clean;
        if (spec) {
          imports.push({
            specifier: spec,
            importedName: "*",
            localAlias: asM ? asM[2]! : spec.split(".").pop()!,
            isReExport: false,
            isDynamic: false,
            line: lineNo,
          });
        }
      }
      continue;
    }

    const clsM = /^class\s+([A-Za-z_]\w*)(?:\s*\(([^)]*)\))?\s*:/.exec(trimmed);
    if (clsM) {
      const name = clsM[1]!;
      const endLine = findPythonBlockEnd(sLines, i, indent);
      const localId = `class:${name}:${lineNo}`;
      declHeaders.add(lineNo);
      symbols.push({
        localId,
        kind: SymbolKind.Class,
        name,
        qualifiedName: name,
        startLine: lineNo,
        endLine,
        signature: rawLines[i]!.trim().slice(0, 200),
        docstring: null,
        returnType: null,
        parentLocalId: null,
        isExported: !name.startsWith("_"),
      });
      classes.push({ localId, name, indent, startLine: lineNo, endLine });
      if (clsM[2]) {
        for (const rawBase of clsM[2].split(",")) {
          const base = rawBase.trim().split(/[.[\s]/).pop();
          if (base && /^[A-Za-z_]\w*$/.test(base)) {
            refs.push({ fromLocalId: localId, refName: base, receiverHint: null, kind: EdgeKind.Extends, line: lineNo });
          }
        }
      }
      continue;
    }

    const defM = /^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*(?:->\s*([^:]+))?:/.exec(trimmed);
    if (defM) {
      const name = defM[1]!;
      const ret = defM[3]?.trim() ?? null;
      const endLine = findPythonBlockEnd(sLines, i, indent);
      const parent = classes.find((c) => lineNo > c.startLine && lineNo <= c.endLine && indent > c.indent);
      const qualifiedName = parent ? `${parent.name}.${name}` : name;
      const kind = parent ? SymbolKind.Method : SymbolKind.Function;
      declHeaders.add(lineNo);
      symbols.push({
        localId: `${kind}:${qualifiedName}:${lineNo}`,
        kind,
        name,
        qualifiedName,
        startLine: lineNo,
        endLine,
        signature: rawLines[i]!.trim().slice(0, 200),
        docstring: null,
        returnType: ret,
        parentLocalId: parent ? parent.localId : null,
        isExported: !name.startsWith("_") && (!parent || !parent.name.startsWith("_")),
      });
    }
  }

  for (let i = 0; i < sLines.length; i++) {
    const lineNo = i + 1;
    const sLine = sLines[i]!;
    const trimmed = sLine.trim();
    const fromLocalId = enclosingSymbolAt(symbols, lineNo);
    const decM = /^@([A-Za-z_][\w.]*)/.exec(trimmed);
    if (decM) {
      const parts = decM[1]!.split(".");
      refs.push({
        fromLocalId,
        refName: parts[parts.length - 1]!,
        receiverHint: parts.length > 1 ? parts.slice(0, -1).join(".") : null,
        kind: EdgeKind.References,
        line: lineNo,
      });
    }
    for (const m of sLine.matchAll(/(?:([A-Za-z_]\w*)\s*\.\s*)?([A-Za-z_]\w*)\s*\(/g)) {
      const recv = m[1] ?? null;
      const fn = m[2]!;
      if (!recv && PY_SKIP.has(fn)) continue;
      if (!recv && declHeaders.has(lineNo) && symbols.some((s) => s.startLine === lineNo && s.name === fn)) continue;
      refs.push({ fromLocalId, refName: fn, receiverHint: recv, kind: EdgeKind.Calls, line: lineNo });
    }
  }

  return finalizeExtracted("python", rawLines.length, symbols, imports, refs);
}

function extractGo(rawLines: readonly string[], stripped: string): ExtractedFile {
  const sLines = stripped.split("\n");
  const symbols: ExtractedSymbol[] = [];
  const imports: ExtractedImport[] = [];
  const refs: ExtractedRef[] = [];
  const declHeaders = new Set<number>();
  let inImportBlock = false;

  for (let i = 0; i < sLines.length; i++) {
    const lineNo = i + 1;
    const trimmed = sLines[i]!.trim();
    const rawTrim = rawLines[i]!.trim();
    if (!trimmed) continue;

    if (/^import\s*\(/.test(trimmed)) {
      inImportBlock = true;
      continue;
    }
    if (inImportBlock) {
      if (trimmed.startsWith(")")) {
        inImportBlock = false;
        continue;
      }
      const impM = /^(?:([A-Za-z_.]\w*)\s+)?"([^"]+)"/.exec(rawTrim);
      if (impM) {
        const spec = impM[2]!;
        const alias = impM[1] ?? spec.split("/").pop()!;
        imports.push({ specifier: spec, importedName: "*", localAlias: alias, isReExport: false, isDynamic: false, line: lineNo });
      }
      continue;
    }
    const singleImp = /^import\s+(?:([A-Za-z_.]\w*)\s+)?"([^"]+)"/.exec(rawTrim);
    if (singleImp) {
      const spec = singleImp[2]!;
      const alias = singleImp[1] ?? spec.split("/").pop()!;
      imports.push({ specifier: spec, importedName: "*", localAlias: alias, isReExport: false, isDynamic: false, line: lineNo });
      continue;
    }

    const typeM = /^type\s+([A-Za-z_]\w*)\s+(struct|interface)\b/.exec(trimmed);
    if (typeM) {
      const name = typeM[1]!;
      const kind = typeM[2] === "interface" ? SymbolKind.Interface : SymbolKind.Class;
      declHeaders.add(lineNo);
      symbols.push({
        localId: `${kind}:${name}:${lineNo}`,
        kind,
        name,
        qualifiedName: name,
        startLine: lineNo,
        endLine: findBraceEnd(sLines, i),
        signature: rawTrim.slice(0, 200),
        docstring: null,
        returnType: null,
        parentLocalId: null,
        isExported: /^[A-Z]/.test(name),
      });
      continue;
    }

    const methodM = /^func\s*\(\s*(?:[A-Za-z_]\w*\s+)?\*?([A-Za-z_]\w*)(?:\[[^\]]+\])?\s*\)\s*([A-Za-z_]\w*)\s*\(/.exec(trimmed);
    if (methodM) {
      const recvType = methodM[1]!;
      const name = methodM[2]!;
      const qualifiedName = `${recvType}.${name}`;
      declHeaders.add(lineNo);
      symbols.push({
        localId: `method:${qualifiedName}:${lineNo}`,
        kind: SymbolKind.Method,
        name,
        qualifiedName,
        startLine: lineNo,
        endLine: findBraceEnd(sLines, i),
        signature: rawTrim.slice(0, 200),
        docstring: null,
        returnType: null,
        parentLocalId: null,
        isExported: /^[A-Z]/.test(name) && /^[A-Z]/.test(recvType),
      });
      continue;
    }

    const fnM = /^func\s+([A-Za-z_]\w*)\s*[([ ]/.exec(trimmed);
    if (fnM) {
      const name = fnM[1]!;
      declHeaders.add(lineNo);
      symbols.push({
        localId: `fn:${name}:${lineNo}`,
        kind: SymbolKind.Function,
        name,
        qualifiedName: name,
        startLine: lineNo,
        endLine: findBraceEnd(sLines, i),
        signature: rawTrim.slice(0, 200),
        docstring: null,
        returnType: null,
        parentLocalId: null,
        isExported: /^[A-Z]/.test(name),
      });
    }
  }

  for (let i = 0; i < sLines.length; i++) {
    const lineNo = i + 1;
    const fromLocalId = enclosingSymbolAt(symbols, lineNo);
    for (const m of sLines[i]!.matchAll(/(?:([A-Za-z_]\w*)\s*\.\s*)?([A-Za-z_]\w*)\s*\(/g)) {
      const recv = m[1] ?? null;
      const fn = m[2]!;
      if (!recv && GO_SKIP.has(fn)) continue;
      if (!recv && declHeaders.has(lineNo) && symbols.some((s) => s.startLine === lineNo && s.name === fn)) continue;
      refs.push({ fromLocalId, refName: fn, receiverHint: recv, kind: EdgeKind.Calls, line: lineNo });
    }
  }

  return finalizeExtracted("go", rawLines.length, symbols, imports, refs);
}

function extractRust(rawLines: readonly string[], stripped: string): ExtractedFile {
  const sLines = stripped.split("\n");
  const symbols: ExtractedSymbol[] = [];
  const imports: ExtractedImport[] = [];
  const refs: ExtractedRef[] = [];
  const implBlocks: { typeName: string; startLine: number; endLine: number }[] = [];
  const declHeaders = new Set<number>();

  for (let i = 0; i < sLines.length; i++) {
    const lineNo = i + 1;
    const trimmed = sLines[i]!.trim();
    if (!trimmed) continue;

    const useM = /^(pub\s+)?use\s+([^;]+);/.exec(trimmed);
    if (useM) {
      const isReExport = Boolean(useM[1]);
      const clause = useM[2]!.trim();
      const braceM = /^([\w:]+)::\{([^}]+)\}$/.exec(clause);
      if (braceM) {
        for (const item of braceM[2]!.split(",")) {
          const clean = item.trim();
          if (!clean) continue;
          const asM = /^(\w+)\s+as\s+(\w+)$/.exec(clean);
          imports.push({
            specifier: braceM[1]!,
            importedName: asM ? asM[1]! : clean,
            localAlias: asM ? asM[2]! : clean,
            isReExport,
            isDynamic: false,
            line: lineNo,
          });
        }
      } else {
        const asM = /^([\w:]+)\s+as\s+(\w+)$/.exec(clause);
        const pathPart = asM ? asM[1]! : clause;
        const tail = pathPart.split("::").pop()!;
        imports.push({
          specifier: pathPart,
          importedName: tail,
          localAlias: asM ? asM[2]! : tail,
          isReExport,
          isDynamic: false,
          line: lineNo,
        });
      }
      continue;
    }

    const implM = /^impl(?:\s*<[^>]*>)?\s+([A-Za-z_][\w:]*)(?:\s*<[^>]*>)?(?:\s+for\s+([A-Za-z_][\w:]*))?/.exec(trimmed);
    if (implM) {
      const first = implM[1]!.split("::").pop()!;
      const second = implM[2]?.split("::").pop();
      const typeName = second ?? first;
      const endLine = findBraceEnd(sLines, i);
      implBlocks.push({ typeName, startLine: lineNo, endLine });
      if (second) {
        const targetSym = symbols.find((s) => s.name === second);
        refs.push({
          fromLocalId: targetSym ? targetSym.localId : null,
          refName: first,
          receiverHint: second,
          kind: EdgeKind.Implements,
          line: lineNo,
        });
      }
      continue;
    }

    const itemM = /^(pub(?:\([^)]*\))?\s+)?(?:async\s+|const\s+|unsafe\s+)*(struct|enum|trait|fn)\s+([A-Za-z_]\w*)/.exec(trimmed);
    if (itemM) {
      const isPub = Boolean(itemM[1]);
      const kw = itemM[2]!;
      const name = itemM[3]!;
      const endLine = findBraceEnd(sLines, i);
      const activeImpl = implBlocks.find((b) => lineNo > b.startLine && lineNo < b.endLine);
      declHeaders.add(lineNo);
      if (kw === "fn") {
        const qualifiedName = activeImpl ? `${activeImpl.typeName}::${name}` : name;
        const kind = activeImpl ? SymbolKind.Method : SymbolKind.Function;
        const retM = /->\s*([^{;]+)/.exec(rawLines[i]!);
        symbols.push({
          localId: `${kind}:${qualifiedName}:${lineNo}`,
          kind,
          name,
          qualifiedName,
          startLine: lineNo,
          endLine,
          signature: rawLines[i]!.trim().slice(0, 200),
          docstring: null,
          returnType: retM ? retM[1]!.trim() : null,
          parentLocalId: null,
          isExported: isPub,
        });
      } else {
        const kind = kw === "struct" ? SymbolKind.Class : kw === "enum" ? SymbolKind.Enum : SymbolKind.Interface;
        symbols.push({
          localId: `${kind}:${name}:${lineNo}`,
          kind,
          name,
          qualifiedName: name,
          startLine: lineNo,
          endLine,
          signature: rawLines[i]!.trim().slice(0, 200),
          docstring: null,
          returnType: null,
          parentLocalId: null,
          isExported: isPub,
        });
      }
    }
  }

  for (let i = 0; i < sLines.length; i++) {
    const lineNo = i + 1;
    const fromLocalId = enclosingSymbolAt(symbols, lineNo);
    for (const m of sLines[i]!.matchAll(/(?:([A-Za-z_]\w*)\s*(?:::|\.)\s*)?([A-Za-z_]\w*)\s*\(/g)) {
      const recv = m[1] ?? null;
      const fn = m[2]!;
      if (!recv && RS_SKIP.has(fn)) continue;
      if (!recv && declHeaders.has(lineNo) && symbols.some((s) => s.startLine === lineNo && s.name === fn)) continue;
      refs.push({ fromLocalId, refName: fn, receiverHint: recv, kind: EdgeKind.Calls, line: lineNo });
    }
  }

  return finalizeExtracted("rust", rawLines.length, symbols, imports, refs);
}

function cleanSqlTable(raw: string): string {
  const parts = raw.replace(/["`[\]]/g, "").split(".");
  return parts[parts.length - 1]!;
}

function extractSql(rawLines: readonly string[], stripped: string): ExtractedFile {
  const sLines = stripped.split("\n");
  const symbols: ExtractedSymbol[] = [];
  const refs: ExtractedRef[] = [];

  for (let i = 0; i < sLines.length; i++) {
    const lineNo = i + 1;
    const sLine = sLines[i]!;
    for (const m of sLine.matchAll(/\bCREATE\s+(?:TEMP(?:ORARY)?\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z0-9_."`[\]]+)/gi)) {
      const tbl = cleanSqlTable(m[1]!);
      if (tbl && !SQL_SKIP.has(tbl.toLowerCase())) {
        symbols.push({
          localId: `table:${tbl}:${lineNo}`,
          kind: SymbolKind.SqlTable,
          name: tbl,
          qualifiedName: tbl,
          startLine: lineNo,
          endLine: findBraceEnd(sLines, i),
          signature: rawLines[i]!.trim().slice(0, 200),
          docstring: null,
          returnType: null,
          parentLocalId: null,
          isExported: true,
        });
      }
    }
    const deletedTables = new Set<string>();
    for (const m of sLine.matchAll(/\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+([A-Za-z0-9_."`[\]]+)/gi)) {
      const tbl = cleanSqlTable(m[1]!);
      if (tbl && !SQL_SKIP.has(tbl.toLowerCase())) {
        if (/^DELETE/i.test(m[0])) deletedTables.add(tbl.toLowerCase());
        refs.push({ fromLocalId: null, refName: tbl, receiverHint: null, kind: EdgeKind.WritesTable, line: lineNo });
      }
    }
    for (const m of sLine.matchAll(/\b(?:FROM|JOIN)\s+([A-Za-z0-9_."`[\]]+)/gi)) {
      const tbl = cleanSqlTable(m[1]!);
      if (tbl && !SQL_SKIP.has(tbl.toLowerCase()) && !deletedTables.has(tbl.toLowerCase())) {
        refs.push({ fromLocalId: null, refName: tbl, receiverHint: null, kind: EdgeKind.ReadsTable, line: lineNo });
      }
    }
  }

  return finalizeExtracted("sql", rawLines.length, symbols, [], refs);
}

function extractMarkdown(rawLines: readonly string[]): ExtractedFile {
  const headings: { level: number; title: string; startLine: number; sig: string }[] = [];
  let inFence = false;

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i]!;
    if (/^\s*(?:```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const hM = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
    if (hM) {
      headings.push({ level: hM[1]!.length, title: hM[2]!.trim(), startLine: i + 1, sig: line.trim().slice(0, 200) });
    }
  }

  const symbols: ExtractedSymbol[] = headings.map((h, idx) => {
    let endLine = rawLines.length;
    for (let j = idx + 1; j < headings.length; j++) {
      if (headings[j]!.level <= h.level) {
        endLine = headings[j]!.startLine - 1;
        break;
      }
    }
    return {
      localId: `heading:${h.startLine}`,
      kind: SymbolKind.Heading,
      name: h.title,
      qualifiedName: h.title,
      startLine: h.startLine,
      endLine: Math.max(h.startLine, endLine),
      signature: h.sig,
      docstring: null,
      returnType: null,
      parentLocalId: null,
      isExported: true,
    };
  });

  const refs: ExtractedRef[] = [];
  inFence = false;
  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i]!;
    if (/^\s*(?:```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const lineNo = i + 1;
    const fromLocalId = enclosingSymbolAt(symbols, lineNo);
    for (const m of line.matchAll(/`([A-Za-z_$][A-Za-z0-9_$:.-]{2,})`/g)) {
      const token = m[1]!;
      const tail = token.split(/(?:::|\.)/).pop()!;
      if (tail.length >= 3 && /^[A-Za-z_$][\w$]*$/.test(tail)) {
        refs.push({ fromLocalId, refName: tail, receiverHint: null, kind: EdgeKind.Mentions, line: lineNo });
      }
    }
  }

  return finalizeExtracted("markdown", rawLines.length, symbols, [], refs);
}

export class PolyglotExtractor implements LanguageExtractor {
  readonly languages = ["python", "go", "rust", "sql", "markdown"] as const;

  extract(_relPath: string, content: string, language: string): ExtractedFile {
    const normalized = content.replace(/\r\n/g, "\n");
    const rawLines = normalized.split("\n");
    switch (language) {
      case "python":
        return extractPython(rawLines, stripCommentsKeepLines(normalized, "hash"));
      case "go":
        return extractGo(rawLines, stripCommentsKeepLines(normalized, "c"));
      case "rust":
        return extractRust(rawLines, stripCommentsKeepLines(normalized, "c"));
      case "sql":
        return extractSql(rawLines, stripCommentsKeepLines(normalized, "sql"));
      case "markdown":
        return extractMarkdown(rawLines);
      default:
        return {
          language,
          parseStatus: ParseStatus.Unsupported,
          lineCount: rawLines.length,
          surfaceSha: computeSurfaceSha([], []),
          refBloomHex: computeRefBloom([]),
          symbols: [],
          imports: [],
          refs: [],
        };
    }
  }
}
