import { readFileSync } from "node:fs";
import { join } from "node:path";

// One scan of the production sources, shared by every guard that reads them: the files are read once per test process,
// not once per guard. Block comments that start a line and whole-line `//` comments are blanked, so a rule sees code and
// strings, not prose; line numbers survive (the blanked text keeps its newlines).

export const ROOT = join(import.meta.dir, "..", "..");

export type SourceFile = { readonly path: string; readonly code: string };

let cached: readonly SourceFile[] | null = null;

const blank = (text: string): string => text.replace(/[^\n]/g, " ");

export function sourceFiles(): readonly SourceFile[] {
  if (cached === null) {
    const glob = new Bun.Glob("{packages,apps}/*/src/**/*.ts");
    cached = [...glob.scanSync({ cwd: ROOT })]
      .map((path) => path.replaceAll("\\", "/"))
      .sort()
      // shadcn components are copied into the desktop app as generated (docs/APP.md, "UI foundation"): not ours to rename or respell
      .filter((path) => !path.includes("/src/components/ui/"))
      .map((path) => ({
        path,
        code: readFileSync(join(ROOT, path), "utf8")
          .replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, blank)
          .replace(/^[ \t]*\/\/.*$/gm, blank),
      }));
  }
  return cached;
}

/** How many times `pattern` (global) matches in each source file outside `homes`: only the files with a match. */
export function matchesOutside(pattern: RegExp, homes: readonly string[]): Record<string, number> {
  const found: Record<string, number> = {};
  for (const file of sourceFiles()) {
    if (homes.some((home) => file.path.endsWith(home))) {
      continue;
    }
    const count = [...file.code.matchAll(pattern)].length;
    if (count > 0) {
      found[file.path] = count;
    }
  }
  return found;
}
