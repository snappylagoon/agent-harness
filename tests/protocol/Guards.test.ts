import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { readPackageJson } from "../guards/Imports";
import { ROOT } from "../guards/SourceScan";

// `@agent-harness/protocol` is the contract the server, the SDK, the CLI and a webview share: it depends on `zod` and nothing else,
// and imports no Node module and no other package of the repository (no host, sessions, storage or kernel code).

const FOLDER = join(ROOT, "packages", "protocol", "src");
const sources = [...new Bun.Glob("**/*.ts").scanSync({ cwd: FOLDER })].sort();

const specifiers = (file: string): string[] => {
  const text = readFileSync(join(FOLDER, file), "utf8");
  return [
    ...[...text.matchAll(/^\s*(?:import|export)\b[^;'"`]*?\bfrom\s*["']([^"']+)["']/gm)].map((match) => match[1]!),
    ...[...text.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)].map((match) => match[1]!),
    ...[...text.matchAll(/\brequire\(\s*["']([^"']+)["']\s*\)/g)].map((match) => match[1]!),
  ];
};

describe("the protocol package is browser-safe and small", () => {
  test("it has sources to scan", () => {
    expect(sources.length).toBeGreaterThan(20);
  });

  test("an import is relative or zod: no node: module, no bare Node module, no other package of the repository, no bun:", () => {
    const offenders = sources.flatMap((file) => specifiers(file).filter((specifier) => !specifier.startsWith(".") && specifier !== "zod").map((specifier) => `${file}: ${specifier}`));
    expect(offenders).toEqual([]);
  });

  test("it reaches for no Node or Bun global", () => {
    const offenders = sources.filter((file) => /\b(process\.|Buffer\b|Bun\.|require\(|__dirname|import\.meta\.dir)/.test(readFileSync(join(FOLDER, file), "utf8")));
    expect(offenders).toEqual([]);
  });

  test("zod is its one dependency", () => {
    const manifest = readPackageJson("protocol") as unknown as { dependencies: Record<string, string> };
    expect(Object.keys(manifest.dependencies)).toEqual(["zod"]);
  });

  test("its exports: the root, ./methods, ./wire, ./Never and the delegate entries and ./LocalUrl (light entries without the repo condition) and the repo pattern", () => {
    const manifest = readPackageJson("protocol");
    expect(Object.keys(manifest.exports ?? {})).toEqual([".", "./methods", "./wire", "./Never", "./DelegateState", "./DelegateResults", "./LocalUrl", "./PanePlacement", "./AutomationExecution", "./BrowserAutomation", "./BrowserHandoff", "./BrowserDriverCodes", "./BrowserDriverScript", "./*"]);
  });
});
