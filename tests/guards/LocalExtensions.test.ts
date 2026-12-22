import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";

import { trackedFiles } from "./Imports";
import { ROOT } from "./SourceScan";


const CODE_EXTENSIONS = [".ts", ".tsx", ".js", ".mjs", ".cjs"];
const SELF = "tests/guards/LocalExtensions.test.ts";
const LOCAL_IMPORTERS = ["scripts/BuildSidecar.ts", "scripts/Local.ts"];
const LOCAL_KEY_HOMES = [
  "docs/LOCAL_EXTENSIONS.md",
  "docs/MODELS.md",
  "docs/specs/",
  "CHANGELOG.md",
  "scripts/BuildSidecar.ts",
  "scripts/Local.ts",
  "scripts/LocalModules.ts",
  "apps/agent-harness-api/src/LocalModules.ts",
  "apps/agent-harness-app/scripts/ModelSource.ts",
  "tests/scripts/LocalModules.test.ts",
  "tests/scripts/ProfileResolution.test.ts",
  "tests/api/DesktopProfileRows.test.ts",
  "tests/api/Modules.test.ts",
  SELF,
];
const FORBIDDEN_NAMES = [["gateway", "auth"].join("-"), ["OutSystems", "gateway"].join(" ")];
const LOCAL_KEY = "@local/";
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']([^"']+)["']/g;

export function importSpecifiers(code: string): string[] {
  return [...code.matchAll(SPECIFIER)].map((match) => match[1] ?? "");
}

export function pointsIntoLocal(file: string, specifier: string): boolean {
  if (specifier.startsWith("local/")) return true;
  if (!specifier.startsWith(".")) return false;
  return posix.join(dirname(file), specifier).startsWith("local/");
}

export function isLocalKeyHome(path: string): boolean {
  return LOCAL_KEY_HOMES.some((home) => (home.endsWith("/") ? path.startsWith(home) : path === home));
}

test.each([
  ["a bare local path", "tests/A.ts", "local/profiles/x/modules/F", true],
  ["a relative path from scripts", "scripts/A.ts", "../local/.generated/LocalModules", true],
  ["a deep relative path", "apps/x/src/A.ts", "../../../local/x", true],
  ["a relative path to a sibling", "scripts/A.ts", "./LocalModules", false],
  ["a relative path that only contains the word", "scripts/A.ts", "../packages/local/X", false],
  ["a package", "scripts/A.ts", "@agent-harness/kernel", false],
] as const)("pointsIntoLocal: %s", (_label, file, specifier, expected) => {
  expect(pointsIntoLocal(file, specifier)).toBe(expected);
});

test.each([
  ["from, import and require forms", 'import a from "./A"; import("local/B"); require(\'../C\'); import "./D";', ["./A", "local/B", "../C", "./D"]],
  ["no specifier", "const x = 1;", []],
] as const)("importSpecifiers: %s", (_label, code, expected) => {
  expect(importSpecifiers(code)).toEqual([...expected]);
});

test.each([
  ["a doc of the feature", "docs/LOCAL_EXTENSIONS.md", true],
  ["a spec", "docs/specs/2026-12-22-local-extensions-plan.md", true],
  ["the stub registry", "apps/agent-harness-api/src/LocalModules.ts", true],
  ["a plain source file", "apps/agent-harness-api/src/Modules.ts", false],
  ["another doc", "docs/MEMORY.md", false],
] as const)("isLocalKeyHome: %s", (_label, path, expected) => {
  expect(isLocalKeyHome(path)).toBe(expected);
});

const texts = new Map<string, string | null>();
const textOf = (path: string): string | null => {
  if (!texts.has(path)) {
    const text = readFileSync(join(ROOT, path), "utf8");
    texts.set(path, text.includes("\u0000") ? null : text);
  }
  return texts.get(path) ?? null;
};
const SLOW = 120_000;

const files = trackedFiles([], [""]).filter((path) => path !== SELF);

test("no tracked file imports from local/ except the build hook and the runner", () => {
  const found: string[] = [];
  for (const path of files.filter((p) => CODE_EXTENSIONS.some((ext) => p.endsWith(ext)) && !LOCAL_IMPORTERS.includes(p))) {
    const text = textOf(path);
    if (text !== null && importSpecifiers(text).some((specifier) => pointsIntoLocal(path, specifier))) found.push(path);
  }
  expect(found).toEqual([]);
}, SLOW);

test("no tracked file names a machine-local plugin", () => {
  const found = files.filter((path) => {
    const text = textOf(path);
    return text !== null && FORBIDDEN_NAMES.some((name) => text.includes(name));
  });
  expect(found).toEqual([]);
}, SLOW);

test("the local module key appears only in the files of this feature", () => {
  const found = files.filter((path) => {
    if (isLocalKeyHome(path)) return false;
    const text = textOf(path);
    return text !== null && text.includes(LOCAL_KEY);
  });
  expect(found).toEqual([]);
}, SLOW);
