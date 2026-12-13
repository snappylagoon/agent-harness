import { realpathSync } from "node:fs";

import { normalizePath } from "./Git";
import type { ProbeResult } from "./Probe";

export interface IDedupeKeys {
  readonly path: string;
  /** The repo's top level when the folder is in one. */
  readonly toplevel: string | null;
  readonly realpath: string;
  /** The main working tree of a linked worktree. */
  readonly mainCheckout: string | null;
}

/** The keys that say two paths are one repo, each normalised (separators, case on Windows, symlinks resolved). */
export function dedupeKeys(path: string, probe: ProbeResult): IDedupeKeys {
  let real = path;
  try {
    real = realpathSync.native(path);
  } catch {
    // a missing path keeps its own spelling
  }
  const repo = probe.kind === "repo" ? probe : null;
  return {
    path: normalizePath(path),
    toplevel: repo ? normalizePath(repo.root) : null,
    realpath: normalizePath(real),
    mainCheckout: repo?.mainCheckout ? normalizePath(repo.mainCheckout) : null,
  };
}

const valuesOf = (keys: IDedupeKeys): string[] => [keys.path, keys.toplevel, keys.realpath, keys.mainCheckout].filter((value): value is string => value !== null);

/** True when any key of `a` equals any key of `b`: a linked worktree matches its main checkout through `mainCheckout`. */
export function sameRepo(a: IDedupeKeys, b: IDedupeKeys): boolean {
  const other = new Set(valuesOf(b));
  return valuesOf(a).some((value) => other.has(value));
}
