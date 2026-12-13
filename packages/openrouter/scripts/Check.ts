// Checks that src/generated is what Generate.ts produces now (same spec, same generator, same post-processing).
//   bun packages/openrouter/scripts/Check.ts      exits 1 and lists the differing files when it is stale
//
// Library use: checkGenerated() returns the relative paths that differ (missing, extra or changed).
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { GENERATED_DIR, generateTo } from "./Generate.ts";

const CHECK_TIMEOUT_MS = 180_000;

function listFiles(dir: string): string[] {
  try {
    return readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1).replaceAll("\\", "/"))
      .sort();
  } catch {
    return [];
  }
}

const normalise = (text: string): string => text.replace(/\r\n/g, "\n");

export async function checkGenerated(): Promise<string[]> {
  const fresh = mkdtempSync(join(tmpdir(), "openrouter-check-"));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`STALE: regenerate (no result after ${CHECK_TIMEOUT_MS / 1000}s)`)), CHECK_TIMEOUT_MS);
    });
    await Promise.race([generateTo(fresh), timeout]);
    const expected = listFiles(fresh);
    const actual = listFiles(GENERATED_DIR);
    const differing: string[] = [];
    for (const path of new Set([...expected, ...actual])) {
      if (!expected.includes(path) || !actual.includes(path)) {
        differing.push(path);
      } else if (normalise(readFileSync(join(fresh, path), "utf8")) !== normalise(readFileSync(join(GENERATED_DIR, path), "utf8"))) {
        differing.push(path);
      }
    }
    return differing.sort();
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    rmSync(fresh, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  try {
    const differing = await checkGenerated();
    if (differing.length > 0) {
      console.error("packages/openrouter/src/generated is out of date; run `bun run openrouter:generate`. Differing files:");
      for (const path of differing) console.error(`  ${path}`);
      process.exit(1);
    }
    console.log("packages/openrouter/src/generated is up to date");
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
