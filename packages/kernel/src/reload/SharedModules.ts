import { resolve } from "node:path";

export type SharedModule = string | (() => string | undefined);

let shared: readonly SharedModule[] = [];

function modulePath(value: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError("shared host modules must be non-empty file paths");
  }
  return resolve(value);
}

/** Explicit host singleton modules whose loaded identity bundled plugins must share. */
export function configureSharedModules(modules: readonly SharedModule[]): void {
  const entries: SharedModule[] = [];
  for (const module of modules) {
    entries.push(typeof module === "function" ? module : modulePath(module));
  }
  shared = Object.freeze(entries);
}

/** Resolve configured singleton modules lazily, so bundled hosts without sources stay inert. */
export function configuredSharedModules(): readonly string[] {
  const paths: string[] = [];
  for (const entry of shared) {
    const value = typeof entry === "function" ? entry() : entry;
    if (value !== undefined) {
      paths.push(modulePath(value));
    }
  }
  return [...new Set(paths)];
}
