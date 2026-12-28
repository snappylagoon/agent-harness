import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..", "..");

/** Explicit root for callers whose configured TMP/TEMP/TMPDIR lies inside the checkout. */
export const PLUGIN_LINT_FIXTURE_ROOT_ENV = "AGENT_HARNESS_FIXTURE_ROOT";

function normalized(path: string): string {
  const resolved = resolve(path);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isInside(root: string, candidate: string): boolean {
  const from = normalized(root);
  const to = normalized(candidate);
  const rel = relative(from, to);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function configuredBase(): string {
  const configured = resolve(tmpdir());
  if (!isInside(REPO_ROOT, configured)) {
    return configured;
  }
  const explicit = process.env[PLUGIN_LINT_FIXTURE_ROOT_ENV];
  if (explicit !== undefined && explicit.trim() !== "") {
    const root = resolve(explicit);
    if (!isInside(REPO_ROOT, root)) {
      return root;
    }
    throw new Error(`plugin-lint fixture root ${PLUGIN_LINT_FIXTURE_ROOT_ENV} points inside the checkout (${root}); choose an isolated folder outside ${REPO_ROOT}`);
  }
  throw new Error(`plugin-lint fixtures cannot use TMP/TEMP/TMPDIR inside the checkout (${configured}); set TMP/TEMP/TMPDIR to an isolated folder outside ${REPO_ROOT} or set ${PLUGIN_LINT_FIXTURE_ROOT_ENV}`);
}

/**
 * A fixture directory for the plugin linter tests outside this checkout, so
 * ancestor `node_modules`, workspace packages and `tsconfig.base.json` paths
 * of the repository cannot resolve the fixture's imports. The configured
 * temp folder is used when it is outside the checkout; otherwise the
 * explicitly configured fixture root is used, or the test fails clearly.
 * Nothing is ever written to an unconfigured fallback location.
 */
export function pluginLintTempDir(prefix: string): string {
  const base = configuredBase();
  let realBase: string;
  try {
    realBase = realpathSync(base);
  } catch {
    throw new Error(`plugin-lint fixture root does not exist: ${base}; set TMP/TEMP/TMPDIR or ${PLUGIN_LINT_FIXTURE_ROOT_ENV} to an existing isolated folder outside ${REPO_ROOT}`);
  }
  if (isInside(REPO_ROOT, realBase)) {
    throw new Error(`plugin-lint fixture root resolves inside the checkout (${realBase}); choose an isolated folder outside ${REPO_ROOT}`);
  }
  const dir = mkdtempSync(join(realBase, prefix));
  if (isInside(REPO_ROOT, dir)) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(`plugin-lint fixture folder resolved inside the checkout (${dir})`);
  }
  return dir;
}
