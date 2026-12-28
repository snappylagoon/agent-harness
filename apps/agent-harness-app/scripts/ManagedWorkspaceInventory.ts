import { existsSync } from "node:fs";
import { join } from "node:path";

import { buildKey, fileDigest } from "./ManagedPreparationCache";

/** Repository paths whose tracked and untracked files belong to the managed desktop workspace inventory. */
export const MANAGED_WORKSPACE_INVENTORY_PATHS = [
  "apps",
  "packages",
  "sdks",
  "plugins",
  "tooling",
  "scripts",
  "config",
  "patches",
  "bun.lock",
  "bunfig.toml",
  "package.json",
  "tsconfig.json",
  "tsconfig.base.json",
] as const;

const RESOLVER_FILE = /(?:^|\/)(?:package\.json|tsconfig[^/]*\.json|bunfig\.toml|bun\.lock|\.npmrc)$/;

export function managedWorkspaceInventory(root: string): string[] {
  const result = Bun.spawnSync(
    ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...MANAGED_WORKSPACE_INVENTORY_PATHS],
    { cwd: root, timeout: 10_000, windowsHide: true },
  );
  if (result.exitCode !== 0) throw new Error("managed_cache_workspace_unavailable");
  return [...new Set(result.stdout.toString().split("\0").filter(Boolean))].sort();
}

export function managedWorkspaceKey(root: string, inventory: readonly string[] = managedWorkspaceInventory(root)): string {
  const resolverFiles = inventory.filter((path) => RESOLVER_FILE.test(path));
  return buildKey([
    inventory,
    resolverFiles.map((path) => {
      const file = join(root, path);
      return [path, existsSync(file) ? fileDigest(file) : null];
    }),
  ]);
}
