import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { HARNESS_NAME } from "@agent-harness/core/Identity";

import { ROOT } from "./SourceScan";

// What the import guards and the codemod share: the package specifiers a file names, which of them are public (an entry the
// package's `exports` map gives to everyone) and which names an entry exports. The scan is a statement-anchored regex, not a
// parser: TypeScript 7 ships no JavaScript compiler API.

/** A specifier split into the package folder (`core`, `storage-mikro-libsql`) and the path inside it (`""` for the root). */
export type Specifier = { readonly pkg: string; readonly subpath: string };

const SPECIFIER = new RegExp(`^(?:@${HARNESS_NAME}/([a-z][a-z-]*)|(storage-mikro-[a-z]+))(?:/(.*))?$`);

/** The package a specifier names, or null for a specifier of another package (zod, node:fs, a relative path). */
export function parseSpecifier(specifier: string): Specifier | null {
  const match = SPECIFIER.exec(specifier);
  return match === null ? null : { pkg: (match[1] ?? match[2])!, subpath: match[3] ?? "" };
}

export type PackageJson = { readonly name: string; readonly exports?: Readonly<Record<string, unknown>> };

/** The app folders under `apps/` (`<name>-api`), whose package names are `@agent-harness/<short name>` (`api`). */
export function appFolders(): string[] {
  return [...new Bun.Glob("*/package.json").scanSync({ cwd: join(ROOT, "apps") })].map((path) => dirname(path)).sort();
}

/** The package names of the apps (`@agent-harness/api`). */
export function appNames(): string[] {
  return appFolders().map((folder) => (JSON.parse(readFileSync(join(ROOT, "apps", folder, "package.json"), "utf8")) as PackageJson).name);
}

/** The manifest of a library package, or of the app a short name (`api`) names. */
export function readPackageJson(pkg: string): PackageJson {
  const own = join(ROOT, "packages", pkg, "package.json");
  if (existsSync(own) || !existsSync(join(ROOT, "apps"))) {
    return JSON.parse(readFileSync(own, "utf8"));
  }
  const app = appFolders()
    .map((folder) => JSON.parse(readFileSync(join(ROOT, "apps", folder, "package.json"), "utf8")) as PackageJson)
    .find((manifest) => manifest.name === `@${HARNESS_NAME}/${pkg}`);
  if (app === undefined) {
    throw new Error(`no package or app named ${pkg}`);
  }
  return app;
}

/** The package folders under `packages/`. */
export function packageFolders(): string[] {
  return [...new Bun.Glob("*/package.json").scanSync({ cwd: join(ROOT, "packages") })].map((path) => dirname(path)).sort();
}

/** Manifests do not change during a test run; `isPublic` asks once per import reference. */
const publicEntriesCache = new Map<string, ReadonlySet<string>>();

/**
 * The paths inside a package that anyone may import: `""` for the root and every exact key of the `exports` map whose target is a
 * plain file. A pattern (`./*`) and a conditional target (`{ "repo": ... }`) are not public: they reach the repo's own code only.
 */
export function publicEntries(pkg: string): ReadonlySet<string> {
  const cached = publicEntriesCache.get(pkg);
  if (cached !== undefined) {
    return cached;
  }
  const entries = new Set<string>();
  for (const [key, target] of Object.entries(readPackageJson(pkg).exports ?? {})) {
    if (typeof target === "string" && !key.includes("*")) {
      entries.add(key === "." ? "" : key.replace(/^\.\//, ""));
    }
  }
  publicEntriesCache.set(pkg, entries);
  return entries;
}

export type ImportedName = { readonly name: string; readonly isType: boolean };

export type ImportRef = {
  readonly file: string;
  /** Offset of the specifier in the scanned text. */
  readonly index: number;
  /** The specifier as written. */
  readonly specifier: string;
  readonly target: Specifier;
  /** Offsets of the whole statement in the file text, or null when the specifier is not in an import or export statement. */
  readonly statement: { readonly start: number; readonly end: number } | null;
  /** `export` or `import` for a statement; null otherwise. */
  readonly keyword: "import" | "export" | null;
  /** Names a statement imports, or null when it imports a default, a namespace or nothing by name. */
  readonly names: readonly ImportedName[] | null;
  /** The statement is `import type { ... }`. */
  readonly typeOnly: boolean;
};

const STATEMENT = /^[ \t]*(import|export)\b([^;'"`]*?)\bfrom\s*(["'])([^"']+)\3[ \t]*;?/gm;
const QUOTED = new RegExp(`["'\`]((?:@${HARNESS_NAME}/[a-z][a-z-]*|storage-mikro-[a-z]+)(?:/[^"'\`\\s]*)?)["'\`]`, "g");

function parseNames(clause: string): { names: ImportedName[] | null; typeOnly: boolean } {
  const trimmed = clause.trim();
  const typeOnly = /^type\b(?!\s*,)/.test(trimmed) && trimmed.includes("{");
  const open = trimmed.indexOf("{");
  const close = trimmed.lastIndexOf("}");
  if (open < 0 || close < open || /\*/.test(trimmed) || /^[A-Za-z_$][\w$]*\s*,/.test(trimmed.replace(/^type\s+/, ""))) {
    return { names: null, typeOnly };
  }
  const names = trimmed
    .slice(open + 1, close)
    .replace(/\/\/[^\n]*/g, "")
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .map((part) => {
      const isType = /^type\s+/.test(part);
      const name = part.replace(/^type\s+/, "").split(/\s+as\s+/)[0]!.trim();
      return { name, isType: isType || typeOnly };
    });
  return { names, typeOnly };
}

/** Every package specifier a text names: in an import or export statement (with its names), or in a quoted string anywhere else. */
export function scanText(file: string, text: string): ImportRef[] {
  const refs: ImportRef[] = [];
  const covered = new Set<number>();
  for (const match of text.matchAll(STATEMENT)) {
    const specifier = match[4]!;
    const target = parseSpecifier(specifier);
    if (target === null) {
      continue;
    }
    const specStart = match.index + match[0].lastIndexOf(specifier);
    covered.add(specStart);
    const { names, typeOnly } = parseNames(match[2] ?? "");
    refs.push({
      file,
      index: specStart,
      specifier,
      target,
      statement: { start: match.index, end: match.index + match[0].length },
      keyword: match[1] as "import" | "export",
      names,
      typeOnly,
    });
  }
  for (const match of text.matchAll(QUOTED)) {
    const specifier = match[1]!;
    if (covered.has(match.index + 1)) {
      continue;
    }
    const target = parseSpecifier(specifier);
    if (target !== null) {
      refs.push({ file, index: match.index + 1, specifier, target, statement: null, keyword: null, names: null, typeOnly: false });
    }
  }
  return refs;
}

/** The character ranges of the fenced code blocks of a Markdown text. */
export function fenceRanges(markdown: string): [number, number][] {
  return [...markdown.matchAll(/^```[^\n]*\n[\s\S]*?^```/gm)].map((match) => [match.index, match.index + match[0].length]);
}

/** The tracked files of the repository under `prefix` with one of the extensions. */
export function trackedFiles(prefixes: readonly string[], extensions: readonly string[]): string[] {
  const out = Bun.spawnSync(["git", "ls-files", ...prefixes], { cwd: ROOT, stdout: "pipe" }).stdout.toString();
  return out
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && extensions.some((ext) => line.endsWith(ext)));
}

/** The imports of one file; in Markdown only those inside a code fence count. */
export function scanFile(file: string, text: string): ImportRef[] {
  const refs = scanText(file, text);
  if (!file.endsWith(".md")) {
    return refs;
  }
  const fences = fenceRanges(text);
  return refs.filter((ref) => fences.some(([start, end]) => ref.index >= start! && ref.index < end!));
}

/** The imports of the tracked files under `prefixes`; Markdown counts only inside code fences. */
export function scanTracked(prefixes: readonly string[]): ImportRef[] {
  const refs: ImportRef[] = [];
  for (const file of trackedFiles(prefixes, [".ts", ".md", ".yaml"])) {
    if (!existsSync(join(ROOT, file))) {
      continue;
    }
    refs.push(...scanFile(file, readFileSync(join(ROOT, file), "utf8")));
  }
  return refs;
}

/** True when the specifier names an entry any consumer may import. */
export function isPublic(target: Specifier): boolean {
  try {
    return publicEntries(target.pkg).has(target.subpath);
  } catch {
    return false;
  }
}

// ---- the names an entry module exports ------------------------------------------------------------------------------

function resolveModule(from: string, relative: string): string | null {
  const base = join(dirname(from), relative);
  for (const candidate of [`${base}.ts`, join(base, "index.ts"), base]) {
    if (candidate.endsWith(".ts") && existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

/** The names a module exports, following `export *` into relative modules. Static: it reads the text. */
export function exportedNames(file: string, seen: Set<string> = new Set()): Set<string> {
  const names = new Set<string>();
  if (seen.has(file)) {
    return names;
  }
  seen.add(file);
  const text = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[ \t]*\/\/.*$/gm, "");
  for (const match of text.matchAll(/^export\s+\*\s+(?:as\s+(\w+)\s+)?from\s*["']([^"']+)["']/gm)) {
    if (match[1] !== undefined) {
      names.add(match[1]);
    } else if (match[2]!.startsWith(".")) {
      const target = resolveModule(file, match[2]!);
      if (target !== null) {
        for (const name of exportedNames(target, seen)) {
          names.add(name);
        }
      }
    }
  }
  for (const match of text.matchAll(/^export\s+(?:type\s+)?\{([^}]*)\}/gm)) {
    for (const part of match[1]!.split(",")) {
      const cleaned = part.trim().replace(/^type\s+/, "");
      if (cleaned !== "") {
        names.add(cleaned.split(/\s+as\s+/).pop()!.trim());
      }
    }
  }
  for (const match of text.matchAll(/^export\s+(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:const|let|var|function\*?|class|interface|type|enum|namespace)\s+([A-Za-z_$][\w$]*)/gm)) {
    names.add(match[1]!);
  }
  if (/^export\s+default\b/m.test(text)) {
    names.add("default");
  }
  return names;
}

/** The names a public entry (`""` is the root) of a package exports; empty when the entry does not exist. */
export function entryNames(pkg: string, subpath: string): Set<string> {
  const target = readPackageJson(pkg).exports?.[subpath === "" ? "." : `./${subpath}`];
  if (typeof target !== "string") {
    return new Set();
  }
  return exportedNames(join(ROOT, "packages", pkg, target));
}

/** Dated reports (`docs/specs/investigations`) describe the code of their day: they are neither guarded nor rewritten. */
export const isHistorical = (file: string): boolean => file.startsWith("docs/specs/investigations/");
