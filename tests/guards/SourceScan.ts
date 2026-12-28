import { readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { workspacePackages } from "../../scripts/EnsureWorkspace";


export const ROOT = join(import.meta.dir, "..", "..");

export type SourceFile = { readonly path: string; readonly code: string };

const cache = new Map<string, readonly SourceFile[]>();
const glob = new Bun.Glob("src/**/*.ts");

const blank = (text: string): string => text.replace(/[^\n]/g, " ");

export function sourceFiles(root: string = ROOT): readonly SourceFile[] {
  const project = resolve(root);
  const cached = cache.get(project);
  if (cached !== undefined) {
    return cached;
  }
  const paths: string[] = [];
  for (const workspace of workspacePackages(project)) {
    const prefix = relative(project, workspace.dir).replaceAll("\\", "/");
    for (const found of glob.scanSync({ cwd: workspace.dir })) {
      const local = found.replaceAll("\\", "/");
      const path = prefix === "" ? local : `${prefix}/${local}`;
      if (!path.includes("/src/components/ui/")) {
        paths.push(path);
      }
    }
  }
  const files = paths.sort().map((path) => ({
    path,
    code: readFileSync(join(project, path), "utf8")
      .replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, blank)
      .replace(/^[ \t]*\/\/.*$/gm, blank),
  }));
  cache.set(project, files);
  return files;
}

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
