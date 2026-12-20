import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { ROOT } from "../guards/SourceScan";


function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? (["node_modules", "dist", "build", "release"].includes(name) ? [] : files(path)) : /\.tsx?$/.test(name) ? [path] : [];
  });
}

const read = (path: string): string => readFileSync(path, "utf8");
const NAME = ["agent", "harness"].join("-");
const ACP_FILES = [join(ROOT, `apps/${NAME}-cli/src/commands/Acp.ts`), ...files(join(ROOT, "packages/acp/src")), ...files(join(ROOT, "packages/acp-agent/src"))];

describe("agha acp is safe in a bundle", () => {
  test.each([
    ["import.meta.dir / import.meta.url", /import\.meta\.(dir|dirname|url|path)\b|__dirname/],
    ["new Worker", /\bnew Worker\(/],
    ["a repo file read at run time", /\b(readFileSync|readFile|Bun\.file)\(/],
  ])("the command and its packages do not use %s", (_what, pattern) => {
    const found = ACP_FILES.filter((path) => pattern.test(read(path)));
    expect(found).toEqual([]);
  });

  test("packages/acp-agent has no node: import", () => {
    const found = files(join(ROOT, "packages/acp-agent/src")).filter((path) => /from "node:/.test(read(path)));
    expect(found).toEqual([]);
  });

  test("the desktop app does not expose agha acp", () => {
    const found = files(join(ROOT, `apps/${NAME}-app/src`)).filter((path) => /commands\/Acp|acp-agent|agha acp/.test(read(path)));
    expect(found).toEqual([]);
  });
});
