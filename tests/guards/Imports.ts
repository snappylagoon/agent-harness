import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";

import { HARNESS_NAME } from "@agent-harness/core/Identity";

import { workspacePackages } from "../../scripts/EnsureWorkspace";
import { ROOT } from "./SourceScan";


export type Specifier = { readonly pkg: string; readonly subpath: string };

const SPECIFIER = new RegExp(`^(?:@${HARNESS_NAME}/([a-z][a-z-]*)|(storage-mikro-[a-z]+))(?:/(.*))?$`);

export function parseSpecifier(specifier: string): Specifier | null {
  const match = SPECIFIER.exec(specifier);
  return match === null ? null : { pkg: (match[1] ?? match[2])!, subpath: match[3] ?? "" };
}

export type PackageJson = { readonly name: string; readonly exports?: Readonly<Record<string, unknown>> };

type GuardWorkspace = {
  readonly name: string;
  readonly logical: string;
  readonly dir: string;
  readonly relative: string;
  readonly folder: string;
};

const workspaceCache = new Map<string, readonly GuardWorkspace[]>();

function logicalName(name: string): string {
  const prefix = `@${HARNESS_NAME}/`;
  return name.startsWith(prefix) ? name.slice(prefix.length) : name;
}

function guardWorkspaces(root: string = ROOT): readonly GuardWorkspace[] {
  const project = resolve(root);
  const cached = workspaceCache.get(project);
  if (cached !== undefined) {
    return cached;
  }
  const found = workspacePackages(project).map((one) => ({
    name: one.name,
    logical: logicalName(one.name),
    dir: resolve(one.dir),
    relative: relative(project, one.dir).replaceAll("\\", "/"),
    folder: basename(one.dir),
  }));
  workspaceCache.set(project, found);
  return found;
}

function appWorkspaces(root: string = ROOT): readonly GuardWorkspace[] {
  return guardWorkspaces(root)
    .filter((one) => one.relative.startsWith("apps/"))
    .sort((a, b) => (a.folder < b.folder ? -1 : a.folder > b.folder ? 1 : 0));
}

export function appFolders(root: string = ROOT): string[] {
  return appWorkspaces(root).map((one) => one.folder);
}

export function appNames(root: string = ROOT): string[] {
  return appWorkspaces(root).map((one) => one.name);
}

function workspaceFor(pkg: string, root: string = ROOT): GuardWorkspace {
  const matches = guardWorkspaces(root).filter((one) => one.logical === pkg || one.name === pkg);
  if (matches.length === 0) {
    throw new Error(`no package or app named ${pkg}`);
  }
  if (matches.length > 1) {
    throw new Error(`duplicate workspace for ${pkg}: ${matches.map((one) => one.relative).sort().join(", ")}`);
  }
  return matches[0]!;
}

export function packageDir(pkg: string, root: string = ROOT): string {
  if (/^plugin-[a-z-]+$/.test(pkg)) {
    const name = `@${HARNESS_NAME}/${pkg}`;
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    if (manifest.dependencies?.[name] === `./vendor/${pkg.slice("plugin-".length)}.tgz`) {
      const dir = join(root, "node_modules", name);
      if (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).name !== name) {
        throw new Error(`unexpected installed package for ${name}`);
      }
      return dir;
    }
  }
  return workspaceFor(pkg, root).dir;
}

export function readPackageJson(pkg: string, root: string = ROOT): PackageJson {
  return JSON.parse(readFileSync(join(packageDir(pkg, root), "package.json"), "utf8")) as PackageJson;
}

export function packageFolders(root: string = ROOT): string[] {
  return guardWorkspaces(root)
    .filter((one) => !one.relative.startsWith("apps/"))
    .map((one) => one.logical)
    .sort();
}

/** Top-level workspace roots that hold library packages (everything except `apps/`), derived from workspace identity. */
export function libraryRoots(root: string = ROOT): string[] {
  const roots = new Set<string>();
  for (const one of guardWorkspaces(root)) {
    if (one.relative.startsWith("apps/")) continue;
    const [top] = one.relative.split("/");
    if (top !== undefined && top !== "") {
      roots.add(top);
    }
  }
  return [...roots].sort();
}

/** Logical workspace name owning a repo-relative source file, independent of the root it lives under. */
export function workspaceOfFile(file: string, root: string = ROOT): string | undefined {
  const normalized = file.replaceAll("\\", "/");
  return guardWorkspaces(root).find((one) => normalized === one.relative || normalized.startsWith(`${one.relative}/`))?.logical;
}

/** The SDK packages that are shaped like a plugin (a `plugin-` folder) but are not plugins: a plugin imports them, never the reverse. */
const SDK_PACKAGES: ReadonlySet<string> = new Set(["plugin-sdk", "plugin-lint"]);

export function isPluginFolder(folder: string): boolean {
  return folder.startsWith("plugin-") && !SDK_PACKAGES.has(folder);
}

export function pluginFolders(root: string = ROOT): string[] {
  return packageFolders(root).filter(isPluginFolder);
}

const publicEntriesCache = new Map<string, ReadonlySet<string>>();

export function publicEntries(pkg: string, root: string = ROOT): ReadonlySet<string> {
  const cacheKey = `${resolve(root)}::${pkg}`;
  const cached = publicEntriesCache.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }
  const entries = new Set<string>();
  for (const [key, target] of Object.entries(readPackageJson(pkg, root).exports ?? {})) {
    const runtime = target && typeof target === "object" && "default" in target ? target.default : target;
    if (typeof runtime === "string" && !key.includes("*")) {
      entries.add(key === "." ? "" : key.replace(/^\.\//, ""));
    }
  }
  publicEntriesCache.set(cacheKey, entries);
  return entries;
}

export type ImportedName = { readonly name: string; readonly isType: boolean };

export type ImportRef = {
  readonly file: string;
  readonly index: number;
  readonly specifier: string;
  readonly target: Specifier;
  readonly statement: { readonly start: number; readonly end: number } | null;
  readonly keyword: "import" | "export" | null;
  readonly names: readonly ImportedName[] | null;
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

export function fenceRanges(markdown: string): [number, number][] {
  return [...markdown.matchAll(/^```[^\n]*\n[\s\S]*?^```/gm)].map((match) => [match.index, match.index + match[0].length]);
}

export function trackedFiles(prefixes: readonly string[], extensions: readonly string[]): string[] {
  const out = Bun.spawnSync(["git", "ls-files", ...prefixes], { cwd: ROOT, stdout: "pipe" }).stdout.toString();
  return out
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && extensions.some((ext) => line.endsWith(ext)));
}

export function scanFile(file: string, text: string): ImportRef[] {
  const refs = scanText(file, text);
  if (!file.endsWith(".md")) {
    return refs;
  }
  const fences = fenceRanges(text);
  return refs.filter((ref) => fences.some(([start, end]) => ref.index >= start! && ref.index < end!));
}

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

export function isPublic(target: Specifier): boolean {
  try {
    return publicEntries(target.pkg).has(target.subpath);
  } catch {
    return false;
  }
}


function resolveModule(from: string, relative: string): string | null {
  const base = join(dirname(from), relative);
  for (const candidate of [`${base}.ts`, join(base, "index.ts"), base]) {
    if (candidate.endsWith(".ts") && existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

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

export function entryNames(pkg: string, subpath: string, root: string = ROOT): Set<string> {
  const target = readPackageJson(pkg, root).exports?.[subpath === "" ? "." : `./${subpath}`];
  if (typeof target !== "string") {
    return new Set();
  }
  return exportedNames(join(packageDir(pkg, root), target));
}

export const isHistorical = (file: string): boolean => file.startsWith("docs/specs/investigations/");
