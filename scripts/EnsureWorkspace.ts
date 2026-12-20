// `bun run workspace:check` / app preflight: workspace links and required runtime dependency slots.
//
//   bun scripts/EnsureWorkspace.ts            link what is missing (runs `bun install`), then check
//   bun scripts/EnsureWorkspace.ts --check    only check: exit 1 and say what to do
//
// Why: a package added to `packages/` or `apps/` (by a merge, a pull, a branch switch) is not importable by `@agent-harness/<name>` until
// `bun install` links it. Until then every build and every test that reaches it fails with "Could not resolve: @agent-harness/<name>", which
// names an import and not the cause. An existing workspace may also gain a runtime dependency without gaining a new workspace link.
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { isAbsolute, join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");

export type WorkspacePackage = { readonly name: string; readonly dir: string };

/** Every folder of the root's `workspaces` (`packages/*`, `apps/*`) that holds a package.json, by its package name. */
export function workspacePackages(root: string = ROOT): WorkspacePackage[] {
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { workspaces?: readonly string[] };
  const found: WorkspacePackage[] = [];
  for (const pattern of manifest.workspaces ?? []) {
    const parent = join(root, pattern.slice(0, -2));
    if (!pattern.endsWith("/*") || !existsSync(parent)) {
      continue;
    }
    for (const entry of readdirSync(parent, { withFileTypes: true })) {
      const file = join(parent, entry.name, "package.json");
      if (entry.isDirectory() && existsSync(file)) {
        const name = (JSON.parse(readFileSync(file, "utf8")) as { name?: unknown }).name;
        if (typeof name === "string") {
          found.push({ name, dir: join(parent, entry.name) });
        }
      }
    }
  }
  return found;
}

const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const;

/** The names some package (or the root) depends on as `workspace:`: the ones `bun install` links, and that an import by name needs. */
function dependedOn(root: string, packages: readonly WorkspacePackage[]): Map<string, Set<string>> {
  const consumers = new Map<string, Set<string>>();
  for (const file of [join(root, "package.json"), ...packages.map((one) => join(one.dir, "package.json"))]) {
    const manifest = JSON.parse(readFileSync(file, "utf8")) as Record<string, Record<string, string> | undefined>;
    for (const field of DEPENDENCY_FIELDS) {
      for (const [name, range] of Object.entries(manifest[field] ?? {})) {
        if (range.startsWith("workspace:")) {
          const owners = consumers.get(name) ?? new Set<string>();
          owners.add(resolve(file, ".."));
          consumers.set(name, owners);
        }
      }
    }
  }
  return consumers;
}

/** A real path in one comparable form: native real path, Git-Bash `/c/..` turned into `C:\..`, and no case difference on Windows. */
function canonical(path: string): string {
  const win = process.platform === "win32";
  const drive = win ? /^[\\/]([a-zA-Z])(?:[\\/]|$)/.exec(path) : null;
  const real = realpathSync.native(drive ? `${drive[1]}:${path.slice(2) || "/"}` : path);
  return win ? resolve(real).toLowerCase() : resolve(real);
}

/** Use Node's real consumer lookup, never tsconfig aliases or a link belonging to another worktree. */
function linkedFor(consumer: string, workspace: WorkspacePackage): boolean {
  const require = createRequire(join(consumer, "__workspace_check__.cjs"));
  try {
    const expected = canonical(workspace.dir);
    const entry = canonical(require.resolve(workspace.name));
    const within = relative(expected, entry);
    if (within === ".." || within.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) || isAbsolute(within)) return false;
    for (const lookup of require.resolve.paths(workspace.name) ?? []) {
      const slot = join(lookup, workspace.name);
      try { lstatSync(slot); } catch { continue; }
      // The first installed slot must itself have the expected identity; an external forwarding link is not sufficient.
      if (canonical(slot) !== expected) return false;
      return (JSON.parse(readFileSync(join(slot, "package.json"), "utf8")) as { name?: unknown }).name === workspace.name;
    }
  } catch { return false; }
  return false;
}

/**
 * Workspace dependencies must resolve from each actual consumer to this worktree's declared package identity. A package nothing
 * depends on (the app: the tests and the build reach it through tsconfig paths) is not linked and is not asked for.
 */
export function missingLinks(root: string = ROOT): string[] {
  const packages = workspacePackages(root);
  const wanted = dependedOn(root, packages);
  return [...wanted]
    .filter(([name, consumers]) => {
      const workspace = packages.find(one => one.name === name);
      return workspace === undefined || [...consumers].some(consumer => !linkedFor(consumer, workspace));
    })
    .map(([name]) => name)
    .sort();
}

/** A required runtime dependency must have an installed slot visible from its consumer. */
export function missingRuntimeDependencies(root: string = ROOT): string[] {
  const project = resolve(root);
  const missing = new Set<string>();
  for (const dir of [project, ...workspacePackages(project).map((one) => one.dir)]) {
    const file = join(dir, "package.json");
    const manifest = JSON.parse(readFileSync(file, "utf8")) as {
      dependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
    };
    const lookup = createRequire(file).resolve.paths("__runtime_dependency__") ?? [];
    const local = lookup.filter((slot) => {
      const path = relative(project, slot);
      return !isAbsolute(path) && path !== ".." && !path.startsWith("../") && !path.startsWith("..\\");
    });
    for (const [name, range] of Object.entries(manifest.dependencies ?? {})) {
      if (range.startsWith("workspace:") || Object.hasOwn(manifest.optionalDependencies ?? {}, name)) continue;
      if (!local.some((slot) => existsSync(join(slot, name, "package.json")))) {
        missing.add(`${name} (from ${relative(project, dir) || "."})`);
      }
    }
  }
  return [...missing].sort();
}

const say = (message: string): void => console.log(`workspace: ${message}`);

/** Install missing dependencies, then check resolution again. With `install: false` this only checks. */
export function ensureWorkspace(root: string = ROOT, options: { readonly install?: boolean } = {}): string[] {
  const missing = () => [...missingLinks(root), ...missingRuntimeDependencies(root)];
  const before = missing();
  if (before.length === 0 || options.install === false) {
    return before;
  }
  say(`missing ${before.join(", ")}. Running bun install`);
  const run = spawnSync(process.execPath, ["install"], { cwd: root, stdio: "inherit", timeout: 120_000 });
  if (run.error !== undefined) {
    if ((run.error as NodeJS.ErrnoException).code === "ETIMEDOUT") console.error("STALE: bun install");
    throw run.error;
  }
  const after = missing();
  if (run.status !== 0) {
    throw new Error(`bun install failed (exit ${run.status})`);
  }
  return after;
}

if (import.meta.main) {
  const check = process.argv.includes("--check");
  const missing = ensureWorkspace(ROOT, { install: !check });
  if (missing.length > 0) {
    console.error(`workspace: not linked in node_modules: ${missing.join(", ")}. Run \`bun install\` at the repository root.`);
    process.exit(1);
  }
}
