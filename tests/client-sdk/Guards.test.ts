import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { ROOT } from "../guards/SourceScan";

// The SDK bundles for a webview: it imports only its own files, the protocol and openrouter packages (the latter for types) and zod, and reaches for no Node or Bun global.

const FOLDER = join(ROOT, "node_modules/@agent-harness/client-sdk/src");
const sources = [...new Bun.Glob("**/*.ts").scanSync({ cwd: FOLDER })].sort();
const read = (file: string): string => readFileSync(join(FOLDER, file), "utf8");

describe("the client SDK is browser-safe", () => {
  test("an import is relative, the protocol or openrouter package root or zod", () => {
    const allowed = new Set(["@agent-harness/protocol", "@agent-harness/openrouter", "zod"]);
    const offenders = sources.flatMap((file) =>
      [...read(file).matchAll(/^\s*(?:import|export)\b[^;'"`]*?\bfrom\s*["']([^"']+)["']/gm)]
        .map((match) => match[1]!)
        .filter((specifier) => !specifier.startsWith(".") && !allowed.has(specifier))
        .map((specifier) => `${file}: ${specifier}`),
    );
    expect(offenders).toEqual([]);
  });

  test("it reaches for no Node or Bun global", () => {
    expect(sources.filter((file) => /\b(process\.|Buffer\b|Bun\.|require\(|__dirname|import\.meta\.dir)/.test(read(file)))).toEqual([]);
  });
});
