import { realpathSync } from "node:fs";

import { normalizePath } from "./Git";
import type { ProbeResult } from "./Probe";

export interface IDedupeKeys {
  readonly path: string;
  readonly toplevel: string | null;
  readonly realpath: string;
  readonly mainCheckout: string | null;
}

export function dedupeKeys(path: string, probe: ProbeResult): IDedupeKeys {
  let real = path;
  try {
    real = realpathSync.native(path);
  } catch {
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

export function sameRepo(a: IDedupeKeys, b: IDedupeKeys): boolean {
  const other = new Set(valuesOf(b));
  return valuesOf(a).some((value) => other.has(value));
}
