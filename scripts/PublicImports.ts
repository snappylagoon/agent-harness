// The codemod for phase 4 (docs/PUBLIC_API.md): rewrites a deep import of a package into an import of the package's public entry
// where every name it imports is exported there. A name the entry does not export stays in an import of the original path, so
// the codemod never invents API: widen the entry first (packages/<pkg>/src/index.ts), then run it again.
//
//   bun scripts/PublicImports.ts [--write] [prefix ...]
//
// Without `--write` it only reports what it would change. The prefixes are git paths (default: examples docs README.md); a
// library package is rewritten only when it is named, one package at a time (`packages/plugin-tools`).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { HARNESS_NAME } from "@agent-harness/core/Identity";

import { type ImportRef, entryNames, isHistorical, isPublic, publicEntries, scanFile, trackedFiles } from "../tests/guards/Imports";
import { ROOT } from "../tests/guards/SourceScan";

const WIDTH = 140;

/** The public entry (root first) of `pkg` that exports `name`, or null. */
const homeOf = (pkg: string, name: string, cache: Map<string, Set<string>>): string | null => {
  for (const entry of [...publicEntries(pkg)].sort((a, b) => a.length - b.length)) {
    const key = `${pkg}/${entry}`;
    if (!cache.has(key)) {
      cache.set(key, entryNames(pkg, entry));
    }
    if (cache.get(key)!.has(name)) {
      return entry;
    }
  }
  return null;
};

const specifierOf = (ref: ImportRef, entry: string): string => {
  const scoped = ref.specifier.startsWith("@");
  const base = scoped ? `@${HARNESS_NAME}/${ref.target.pkg}` : ref.target.pkg;
  return entry === "" ? base : `${base}/${entry}`;
};

const statement = (keyword: string, typeOnly: boolean, names: readonly { name: string; isType: boolean }[], specifier: string): string => {
  const parts = names.map((n) => (n.isType && !typeOnly ? `type ${n.name}` : n.name));
  const head = `${keyword}${typeOnly ? " type" : ""}`;
  const line = `${head} { ${parts.join(", ")} } from "${specifier}";`;
  return line.length <= WIDTH ? line : `${head} {\n${parts.map((part) => `  ${part},`).join("\n")}\n} from "${specifier}";`;
};

/** The rewritten text of one file and how many statements changed. */
export function rewrite(file: string, text: string, cache: Map<string, Set<string>> = new Map()): { text: string; changed: number } {
  const edits: { start: number; end: number; replacement: string }[] = [];
  const touched = new Set<string>();
  for (const ref of scanFile(file, text)) {
    if (ref.statement === null || ref.keyword !== "import" || ref.names === null || ref.names.length === 0 || isPublic(ref.target)) {
      continue;
    }
    const byEntry = new Map<string, { name: string; isType: boolean }[]>();
    const rest: { name: string; isType: boolean }[] = [];
    for (const name of ref.names) {
      const home = homeOf(ref.target.pkg, name.name, cache);
      if (home === null) {
        rest.push(name);
      } else {
        byEntry.set(home, [...(byEntry.get(home) ?? []), name]);
      }
    }
    if (byEntry.size === 0) {
      continue;
    }
    const original = text.slice(ref.statement.start, ref.statement.end);
    const indent = /^[ \t]*/.exec(original)![0];
    for (const entry of byEntry.keys()) {
      touched.add(specifierOf(ref, entry));
    }
    const lines = [...byEntry].map(([entry, names]) => statement("import", ref.typeOnly, names, specifierOf(ref, entry)));
    if (rest.length > 0) {
      lines.push(statement("import", ref.typeOnly, rest, ref.specifier));
    }
    edits.push({ start: ref.statement.start, end: ref.statement.end, replacement: lines.map((line) => `${indent}${line}`).join("\n") });
  }
  let out = text;
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    out = out.slice(0, edit.start) + edit.replacement + out.slice(edit.end);
  }
  return { text: edits.length === 0 ? out : mergeDuplicates(file, out, touched), changed: edits.length };
}

/** One import per specifier: the statements a rewrite left on the same public entry become one. */
function mergeDuplicates(file: string, text: string, touched: ReadonlySet<string>): string {
  const groups = new Map<string, ImportRef[]>();
  for (const ref of scanFile(file, text)) {
    if (ref.statement !== null && ref.keyword === "import" && ref.names !== null && touched.has(ref.specifier)) {
      groups.set(ref.specifier, [...(groups.get(ref.specifier) ?? []), ref]);
    }
  }
  const edits: { start: number; end: number; replacement: string }[] = [];
  for (const [specifier, refs] of groups) {
    if (refs.length < 2) {
      continue;
    }
    const names = new Map<string, boolean>();
    for (const ref of refs) {
      for (const name of ref.names!) {
        names.set(name.name, (names.get(name.name) ?? true) && name.isType);
      }
    }
    const merged = [...names].map(([name, isType]) => ({ name, isType }));
    const allTypes = merged.every((name) => name.isType);
    const first = refs[0]!.statement!;
    const indent = /^[ \t]*/.exec(text.slice(first.start, first.end))![0];
    edits.push({ start: first.start, end: first.end, replacement: indent + statement("import", allTypes, merged, specifier) });
    for (const ref of refs.slice(1)) {
      const lineStart = text.lastIndexOf("\n", ref.statement!.start) + 1;
      const lineEnd = text.indexOf("\n", ref.statement!.end);
      edits.push({ start: lineStart, end: lineEnd < 0 ? ref.statement!.end : lineEnd + 1, replacement: "" });
    }
  }
  let out = text;
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    out = out.slice(0, edit.start) + edit.replacement + out.slice(edit.end);
  }
  return out;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const write = args.includes("--write");
  const prefixes = args.filter((arg) => !arg.startsWith("--"));
  const cache = new Map<string, Set<string>>();
  let total = 0;
  for (const file of trackedFiles(prefixes.length > 0 ? prefixes : ["examples", "docs", "README.md"], [".ts", ".md"]).filter((name) => !isHistorical(name))) {
    const path = join(ROOT, file);
    const before = readFileSync(path, "utf8");
    const { text, changed } = rewrite(file, before, cache);
    if (changed > 0) {
      total += changed;
      console.log(`${file}: ${changed}`);
      if (write) {
        writeFileSync(path, text);
      }
    }
  }
  console.log(`${total} statements ${write ? "rewritten" : "would be rewritten (pass --write)"}`);
}
