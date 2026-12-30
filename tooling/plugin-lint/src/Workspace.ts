import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Root directories that may hold workspace packages: the legacy layout
 * (`packages/*`, `apps/*`) and the consolidated layout (`sdks/*`, `plugins/*`,
 * `tooling/*`). Discovery walks every existing root so linting works while
 * sources are mixed between the two layouts.
 */
export const WORKSPACE_ROOTS = ["apps", "packages", "sdks", "plugins", "tooling"] as const;

/** `packages/<group>` folders whose direct children are packages too: `packages/core/kernel`. */
export const GROUP_FOLDERS: ReadonlySet<string> = new Set(["core", "ai"]);

export interface WorkspaceFolder {
  /** Checkout-relative directory with forward slashes: `packages/core`, `plugins/clock`. */
  readonly dir: string;
  /** The direct folder name: `core`, `clock`, `agent-harness-plugin-sdk`. */
  readonly folder: string;
  /** The absolute folder path. */
  readonly path: string;
}

/** Every direct child folder of the known workspace roots that holds a `package.json`, sorted by dir. */
export function workspaceFolders(root: string): WorkspaceFolder[] {
  const out: WorkspaceFolder[] = [];
  for (const kind of WORKSPACE_ROOTS) {
    const base = join(root, kind);
    if (!existsSync(base)) {
      continue;
    }
    let entries: string[];
    try {
      entries = readdirSync(base);
    } catch {
      continue;
    }
    for (const folder of entries) {
      const path = join(base, folder);
      if (kind === "packages" && GROUP_FOLDERS.has(folder) && existsSync(path)) {
        for (const child of readdirSync(path)) {
          if (existsSync(join(path, child, "package.json"))) {
            out.push({ dir: `${kind}/${folder}/${child}`, folder: child, path: join(path, child) });
          }
        }
      }
      if (!existsSync(join(path, "package.json"))) {
        continue;
      }
      out.push({ dir: `${kind}/${folder}`, folder, path });
    }
  }
  return out.sort((a, b) => a.dir.localeCompare(b.dir));
}
