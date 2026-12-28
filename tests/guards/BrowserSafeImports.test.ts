import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { expect, test } from "bun:test";

import { HARNESS_NAME } from "@agent-harness/core/Identity";

import { appFolders, packageDir } from "./Imports";
import { ROOT } from "./SourceScan";


const APP = join(ROOT, "apps", appFolders().find((folder) => folder.endsWith("-app"))!, "src");
const EXTENSIONS = [".ts", ".tsx", "/index.ts", "/index.tsx"];
const PACKAGE_IMPORT = new RegExp(`^@${HARNESS_NAME}/([a-z][a-z-]*)(?:/(.*))?$`);
const IMPORT = /^\s*(?:import(?!\s+type\b)[^"'`;]*?from\s*|export\s+(?!type\b)[^"'`;]*?from\s*|import\s*)["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/gm;

function appFiles(): string[] {
  return [...new Bun.Glob("**/*.{ts,tsx}").scanSync({ cwd: APP })].map((path) => join(APP, path));
}

/** The file system of Windows and macOS ignores case; the browser build (Linux CI) does not, so `/ui` must not find `Ui.ts`. */
function isFileExactCase(path: string): boolean {
  return existsSync(path) && statSync(path).isFile() && readdirSync(dirname(path)).includes(basename(path));
}

function resolveSpecifier(from: string, specifier: string): string | null {
  let base: string | null = null;
  if (specifier.startsWith(".")) {
    base = resolve(dirname(from), specifier);
  } else {
    const match = PACKAGE_IMPORT.exec(specifier);
    if (match !== null) {
      let dir: string;
      try {
        dir = packageDir(match[1]!);
      } catch {
        return null;
      }
      base = join(dir, "src", match[2] ?? "index");
    }
  }
  if (base === null) {
    return null;
  }
  for (const extension of ["", ...EXTENSIONS]) {
    const candidate = base + extension;
    if (/\.(ts|tsx)$/.test(candidate) && isFileExactCase(candidate)) {
      return candidate;
    }
  }
  return null;
}

type Reached = { readonly file: string; readonly specifier: string; readonly chain: string };

/** Every value import reachable from the app's own files, with the import chain that reached it. */
function reachedImports(): Reached[] {
  const parent = new Map<string, string | null>();
  const queue: string[] = [];
  for (const file of appFiles()) {
    parent.set(file, null);
    queue.push(file);
  }
  const reached: Reached[] = [];
  while (queue.length > 0) {
    const file = queue.shift()!;
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(IMPORT)) {
      const specifier = match[1] ?? match[2]!;
      const chain: string[] = [];
      for (let at: string | null | undefined = file; at !== null && at !== undefined; at = parent.get(at)) {
        chain.unshift(at.slice(ROOT.length + 1).replaceAll("\\", "/"));
      }
      reached.push({ file, specifier, chain: chain.join(" -> ") });
      const target = resolveSpecifier(file, specifier);
      if (target !== null && !parent.has(target)) {
        parent.set(target, file);
        queue.push(target);
      }
    }
  }
  return reached;
}

const reachedOnce = (() => { let cached: Reached[] | null = null; return () => (cached ??= reachedImports()); })();

test("nothing the app imports reaches a node: or bun: module at run time", () => {
  const offenders = reachedOnce().filter(({ specifier }) => /^(node|bun):/.test(specifier)).map(({ chain, specifier }) => `${chain} imports ${specifier}`);
  expect(offenders).toEqual([]);
}, 90_000);

test("the import walk follows relocated SDK sources through package identity", () => {
  const files = new Set(reachedOnce().map(({ file }) => relative(ROOT, file).replaceAll("\\", "/")));
  expect([...files].some((file) => file.startsWith(`sdks/${HARNESS_NAME}-client-sdk/`))).toBe(true);
}, 90_000);

const BROWSER_CONDITIONS = ["browser", "import", "default"];

/** Bun and tsc resolve a package through the "repo" condition; Vite does not, so the browser may only use paths that resolve without it. */
export function browserResolves(exports: Readonly<Record<string, unknown>> | undefined, subpath: string): boolean {
  if (exports === undefined) {
    return true;
  }
  const key = subpath === "" ? "." : `./${subpath}`;
  const usable = (entry: unknown): boolean => typeof entry === "string" || (typeof entry === "object" && entry !== null && BROWSER_CONDITIONS.some((condition) => condition in entry));
  if (key in exports) {
    return usable(exports[key]);
  }
  return Object.entries(exports).some(([pattern, entry]) => {
    const star = pattern.indexOf("*");
    return star >= 0 && key.startsWith(pattern.slice(0, star)) && key.endsWith(pattern.slice(star + 1)) && usable(entry);
  });
}

test("a package path the app reaches resolves in the browser build, not only through the repo condition", () => {
  const manifests = new Map<string, Readonly<Record<string, unknown>> | undefined>();
  const exportsOf = (pkg: string): Readonly<Record<string, unknown>> | undefined => {
    if (!manifests.has(pkg)) {
      let path: string | null = null;
      try {
        path = join(packageDir(pkg), "package.json");
      } catch {
        path = null;
      }
      manifests.set(pkg, path !== null && existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as { exports?: Record<string, unknown> }).exports : undefined);
    }
    return manifests.get(pkg);
  };
  const offenders = new Set<string>();
  for (const { file, specifier, chain } of reachedOnce()) {
    const match = PACKAGE_IMPORT.exec(specifier);
    if (match !== null && !browserResolves(exportsOf(match[1]!), match[2] ?? "")) {
      let manifestPath: string;
      try {
        manifestPath = relative(ROOT, join(packageDir(match[1]!), "package.json")).replaceAll("\\", "/");
      } catch {
        manifestPath = `packages/${match[1]}/package.json`;
      }
      offenders.add(`${specifier} is not an export the browser build can use (add it to ${manifestPath} exports): imported by ${file.slice(ROOT.length + 1).replaceAll("\\", "/")}; chain ${chain}`);
    }
  }
  expect([...offenders].sort()).toEqual([]);
}, 90_000);

const exportsTable: readonly (readonly [string, Record<string, unknown>, string, boolean])[] = [
  ["an explicit string entry", { "./Media": "./src/Media.ts" }, "Media", true],
  ["a path only the repo condition reaches", { "./*": { repo: "./src/*.ts" } }, "models/Capabilities", false],
  ["a wildcard with a default condition", { "./*": { default: "./src/*.ts" } }, "models/Capabilities", true],
  ["an explicit entry that wins over the wildcard", { "./models/Capabilities": "./src/models/Capabilities.ts", "./*": { repo: "./src/*.ts" } }, "models/Capabilities", true],
  ["an explicit entry with only the repo condition", { "./Media": { repo: "./src/Media.ts" } }, "Media", false],
  ["the package root", { ".": "./src/index.ts" }, "", true],
  ["a package without an exports field", undefined as never, "anything", true],
];

test.each(exportsTable)("browserResolves: %s", (_name, exports, subpath, expected) => {
  expect(browserResolves(exports, subpath)).toBe(expected);
});
