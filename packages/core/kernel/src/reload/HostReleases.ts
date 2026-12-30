import { existsSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

export type HostReleaseRoot = { readonly root: string; readonly key: string };

function hostPathKey(path: string): string {
  return process.platform === "win32" ? path.toLowerCase() : path;
}

/** Exact release folders the host explicitly supplies as official; never inferred from an id, suffix or manifest. */
export function normalizeHostReleases(roots: readonly string[] = []): readonly HostReleaseRoot[] {
  return roots.map((root) => {
    if (typeof root !== "string" || root.trim() === "") {
      throw new TypeError("host releases must be non-empty release folder paths");
    }
    const resolved = resolve(root);
    if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
      throw new TypeError(`host release "${root}" is not a release folder`);
    }
    const real = realpathSync(resolved);
    return { root: real, key: hostPathKey(real) };
  });
}

/** The host release root that contains this exact file, if any. */
export function hostReleaseOf(file: string, releases: readonly HostReleaseRoot[]): string | undefined {
  if (releases.length === 0) {
    return undefined;
  }
  let real: string;
  try {
    real = realpathSync(file);
  } catch {
    return undefined;
  }
  const key = hostPathKey(real);
  for (const release of releases) {
    const rel = relative(release.key, key);
    if (rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)) {
      return release.root;
    }
  }
  return undefined;
}
