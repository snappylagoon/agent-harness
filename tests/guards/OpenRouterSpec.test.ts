import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";

import { KEPT_OPERATIONS } from "../../packages/openrouter/scripts/Prune";
import { PACKAGE_DIR, readMeta, readSpec, SPEC_FILE } from "../openrouter/Support";

// The vendored OpenRouter spec, its meta and the generated schemas stay one consistent set (see docs/OPENROUTER_API.md).

const listFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? (entry.name === "node_modules" ? [] : listFiles(join(dir, entry.name))) : [join(dir, entry.name)]));

describe("the vendored OpenRouter spec has public entries that agree", () => {
  test("the meta hash is the pruned file's hash and the generated header carries it", () => {
    const hash = createHash("sha256").update(readFileSync(SPEC_FILE)).digest("hex");
    expect(readMeta().prunedSha256).toBe(hash);
    const generated = listFiles(join(PACKAGE_DIR, "src", "generated")).filter((file) => file.endsWith(".ts"));
    const headers = generated.filter((file) => readFileSync(file, "utf8").slice(0, 600).includes(hash));
    expect(headers.length).toBeGreaterThan(0);
  });

  test("the meta lists the kept operations and counts the schemas of the file", () => {
    const meta = readMeta();
    expect(meta.prunedOperations).toEqual(KEPT_OPERATIONS.map(([path, method]) => `${method.toUpperCase()} ${path}`));
    expect(meta.prunedSchemas).toBe(Object.keys(readSpec().components.schemas).length);
  });

  test("regenerating the schemas gives no diff", async () => {
    const { checkGenerated } = await import("../../packages/openrouter/scripts/Check");
    const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error("STALE: openrouter checkGenerated took over 60 s")), 60_000));
    const differing = await Promise.race([checkGenerated(), timeout]).catch((error: Error) => {
      console.log(error.message);
      throw error;
    });
    expect(differing).toEqual([]);
  }, 70_000);

  test("the package source imports only zod (browser-safe)", () => {
    const imports = listFiles(join(PACKAGE_DIR, "src"))
      .filter((file) => file.endsWith(".ts"))
      .flatMap((file) => [...readFileSync(file, "utf8").matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)["']([^"']+)["']/g)].map((match) => match[1]!));
    const stray = imports.filter((spec) => !spec.startsWith(".") && spec !== "zod" && !spec.startsWith("zod/"));
    expect(stray).toEqual([]);
  });
});
