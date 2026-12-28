import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..", "..");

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

/**
 * A fixture directory for the plugin linter tests that is guaranteed to be
 * outside this checkout, so ancestor `node_modules`, workspace packages and
 * `tsconfig.base.json` paths of the repository cannot resolve the fixture's
 * imports. When TMP/TEMP/TMPDIR point inside the checkout (for example a
 * golden run's work directory), fall back to the operating system's own temp
 * folder; outside a checkout the configured temp folder is used normally.
 */
export function pluginLintTempDir(prefix: string): string {
  const candidates = [tmpdir()];
  if (process.platform === "win32") {
    const local = process.env["LOCALAPPDATA"];
    if (local !== undefined && local !== "") {
      candidates.push(join(local, "Temp"));
    }
    candidates.push(join(homedir(), "AppData", "Local", "Temp"));
  } else {
    candidates.push("/tmp");
  }
  for (const base of candidates) {
    let realBase: string;
    try {
      realBase = realpathSync(base);
    } catch {
      continue;
    }
    if (isInside(REPO_ROOT, realBase)) {
      continue;
    }
    const dir = mkdtempSync(join(realBase, prefix));
    if (!isInside(REPO_ROOT, dir)) {
      return dir;
    }
    rmSync(dir, { recursive: true, force: true });
  }
  throw new Error(`plugin-lint tests need a temporary folder outside the checkout (tried ${candidates.join(", ")})`);
}
