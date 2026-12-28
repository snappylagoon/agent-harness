import { isAbsolute, relative, resolve, sep } from "node:path";

import { workspacePackages, type WorkspacePackage } from "./EnsureWorkspace";

/** Stable manifest names of the three public SDKs, independent of workspace folder. */
export const SDK_MANIFEST_NAMES = {
  plugin: "@agent-harness/plugin-sdk",
  ui: "@agent-harness/ui-sdk",
  client: "@agent-harness/client-sdk",
} as const;

export type SdkKind = keyof typeof SDK_MANIFEST_NAMES;

export type SdkRootResolution =
  | { readonly ok: true; readonly dir: string }
  | { readonly ok: false; readonly problems: readonly string[] };

const ROOT = resolve(import.meta.dir, "..");

function displayPath(root: string, path: string): string {
  return relative(resolve(root), resolve(path)).replaceAll("\\", "/") || ".";
}

/** Resolve a workspace package root by manifest identity, rejecting missing or duplicate owners. */
export function resolveWorkspacePackageRoot(
  packageName: string,
  root: string = ROOT,
  packages: readonly WorkspacePackage[] = workspacePackages(root),
): SdkRootResolution {
  const matches = packages.filter((pkg) => pkg.name === packageName);
  if (matches.length === 0) {
    return { ok: false, problems: [`missing SDK package ${packageName} in workspace ${displayPath(root, root)}`] };
  }
  if (matches.length > 1) {
    const places = matches.map((pkg) => displayPath(root, pkg.dir)).sort().join(", ");
    return { ok: false, problems: [`duplicate SDK package ${packageName} in ${places}`] };
  }
  return { ok: true, dir: resolve(matches[0]!.dir) };
}

export function findSdkRoot(
  sdk: SdkKind,
  root: string = ROOT,
  packages: readonly WorkspacePackage[] = workspacePackages(root),
): SdkRootResolution {
  return resolveWorkspacePackageRoot(SDK_MANIFEST_NAMES[sdk], root, packages);
}

export function resolveSdkRoot(
  sdk: SdkKind,
  root: string = ROOT,
  packages: readonly WorkspacePackage[] = workspacePackages(root),
): string {
  const resolution = findSdkRoot(sdk, root, packages);
  if (!resolution.ok) throw new Error(resolution.problems.join("; "));
  return resolution.dir;
}

/** Existing SDK roots only; declaration generation uses them to recognize local SDK source paths. */
export function resolvedSdkRoots(
  root: string = ROOT,
  sdks: readonly SdkKind[] = Object.keys(SDK_MANIFEST_NAMES) as SdkKind[],
  packages: readonly WorkspacePackage[] = workspacePackages(root),
): readonly string[] {
  return sdks
    .map((sdk) => findSdkRoot(sdk, root, packages))
    .flatMap((resolution) => (resolution.ok ? [resolution.dir] : []));
}

export function isWithinDirectory(file: string, dir: string): boolean {
  const rel = relative(resolve(dir), resolve(file));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}
