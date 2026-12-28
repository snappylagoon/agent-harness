import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

const OFFICIAL_WORKSPACES = ["packages/*", "plugins/*"] as const;
const PLUGIN_FOLDER = /^plugin-([a-z0-9]+(?:-[a-z0-9]+)*)$/;

function inside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function real(path: string): string | undefined {
  try {
    return realpathSync.native(path);
  } catch {
    return undefined;
  }
}

function file(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isFile();
  } catch {
    return false;
  }
}

function officialWorkspace(anchor: string): { readonly root: string; readonly realRoot: string } | undefined {
  const root = resolve(anchor);
  const realRoot = real(root);
  if (realRoot === undefined) {
    return undefined;
  }
  const manifest = join(root, "package.json");
  const manifestReal = real(manifest);
  if (manifestReal === undefined || !inside(realRoot, manifestReal)) {
    return undefined;
  }
  let workspaces: unknown;
  try {
    workspaces = (JSON.parse(readFileSync(manifestReal, "utf8")) as { workspaces?: unknown }).workspaces;
  } catch {
    return undefined;
  }
  if (!Array.isArray(workspaces) || !OFFICIAL_WORKSPACES.every((pattern) => workspaces.includes(pattern))) {
    return undefined;
  }
  return { root, realRoot };
}

/**
 * Resolve a copied legacy relative source row for an official plugin package
 * (`<workspace>/packages/plugin-<id>/src/...`) to the relocated source
 * (`<workspace>/plugins/<id>/src/...`).
 *
 * The fallback is intentionally narrow: the original file candidates must be
 * missing, the workspace must be anchored to the official root manifest, the
 * destination package must declare `@agent-harness/plugin-<id>`, and every
 * resolved path must stay inside its real package `src` directory (no
 * traversal or symlink escape). The caller keeps the original raw module for
 * trust and reporting.
 */
export function legacyPluginSource(resolvedPath: string, baseDir: string): string | undefined {
  const workspace = officialWorkspace(baseDir);
  if (workspace === undefined) {
    return undefined;
  }
  const oldPath = resolve(resolvedPath);
  const oldRel = relative(workspace.root, oldPath);
  if (oldRel === "" || oldRel === ".." || oldRel.startsWith(`..${sep}`) || isAbsolute(oldRel)) {
    return undefined;
  }
  const segments = oldRel.split(sep);
  const [top, folder, source, ...rest] = segments;
  if (top !== "packages" || source !== "src" || folder === undefined || rest.length === 0) {
    return undefined;
  }
  for (const segment of rest) {
    if (segment === "" || segment === "." || segment === "..") {
      return undefined;
    }
  }
  const match = PLUGIN_FOLDER.exec(folder);
  if (match === null) {
    return undefined;
  }
  const id = match[1]!;
  if ([oldPath, `${oldPath}.ts`, join(oldPath, "index.ts")].some(file)) {
    return undefined;
  }
  const pluginsDir = join(workspace.root, "plugins");
  const pluginsReal = real(pluginsDir);
  if (pluginsReal === undefined || !inside(workspace.realRoot, pluginsReal)) {
    return undefined;
  }
  const packageDir = join(pluginsDir, id);
  if (!inside(pluginsDir, packageDir)) {
    return undefined;
  }
  const packageReal = real(packageDir);
  if (packageReal === undefined || !inside(pluginsReal, packageReal)) {
    return undefined;
  }
  const manifestReal = real(join(packageDir, "package.json"));
  if (manifestReal === undefined || !inside(packageReal, manifestReal)) {
    return undefined;
  }
  let name: unknown;
  try {
    name = (JSON.parse(readFileSync(manifestReal, "utf8")) as { name?: unknown }).name;
  } catch {
    return undefined;
  }
  if (name !== `@agent-harness/${folder}`) {
    return undefined;
  }
  const sourceDir = join(packageDir, "src");
  const sourceReal = real(sourceDir);
  if (sourceReal === undefined || !inside(packageReal, sourceReal)) {
    return undefined;
  }
  const base = join(sourceDir, ...rest);
  if (!inside(sourceDir, base)) {
    return undefined;
  }
  for (const candidate of [base, `${base}.ts`, join(base, "index.ts")]) {
    if (!file(candidate)) {
      continue;
    }
    const candidateReal = real(candidate);
    if (candidateReal === undefined || !inside(sourceReal, candidateReal) || !file(candidateReal)) {
      continue;
    }
    return candidateReal;
  }
  return undefined;
}
