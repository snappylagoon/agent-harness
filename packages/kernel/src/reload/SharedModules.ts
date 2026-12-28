import { resolve } from "node:path";

let shared: readonly string[] = [];

/** Explicit host singleton modules whose loaded identity bundled plugins must share. */
export function configureSharedModules(modules: readonly string[]): void {
  const normalized: string[] = [];
  for (const module of modules) {
    if (typeof module !== "string" || module.trim() === "") {
      throw new TypeError("shared host modules must be non-empty file paths");
    }
    normalized.push(resolve(module));
  }
  shared = Object.freeze([...new Set(normalized)]);
}

export function configuredSharedModules(): readonly string[] {
  return shared;
}
