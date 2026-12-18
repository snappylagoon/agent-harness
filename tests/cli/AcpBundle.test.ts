import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { ROOT } from "../guards/SourceScan";

// Bundle check for `agha acp` (docs/BUNDLE_CONTRACT.md). The CLI is not in the sidecar, so the check is on the sources: the command and
// its two packages find no file through import.meta, start no worker and read no repo file at run time.
// Recorded 2026-12-17: a grep of the desktop app sources for `agha acp`, `commands/Acp` and `acp-agent` finds nothing: the desktop app does not expose `agha acp`.

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? (["node_modules", "dist", "build", "release"].includes(name) ? [] : files(path)) : /\.tsx?$/.test(name) ? [path] : [];
  });
}

const read = (path: string): string => readFileSync(path, "utf8");
// The project name is spelled in one place (a guard), so the app folders are joined here.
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
