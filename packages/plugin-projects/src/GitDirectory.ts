import { readFile, realpath, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";

export function linkedDir(dir: string, content: string): string | null {
  const pointer = /^gitdir:\s*(.+?)\s*$/m.exec(content);
  return pointer ? resolve(dir, pointer[1]!) : null;
}

export async function workspaceGitDir(path: string): Promise<string | null> {
  try {
    if (!(await stat(path)).isDirectory()) return null;
    for (let dir = resolve(path); ; dir = dirname(dir)) {
      const dot = resolve(dir, ".git");
      const marker = await stat(dot).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      if (marker) {
        return marker.isDirectory() ? dot : marker.isFile() ? linkedDir(dir, await readFile(dot, "utf8")) : null;
      }
      if (dirname(dir) === dir) return null;
    }
  } catch {
    return null;
  }
}

/** A linked checkout and its main checkout share refs and config. */
async function resolveKey(path: string): Promise<string> {
  const gitDir = await workspaceGitDir(path);
  const common = gitDir && await readFile(resolve(gitDir, "commondir"), "utf8").catch(() => "");
  const dir = gitDir ? resolve(gitDir, common?.trim() ?? "") : resolve(path);
  const key = await realpath(dir).catch(() => dir);
  return process.platform === "win32" ? key.toLowerCase() : key;
}

// Same-directory submissions must enter the scheduler in order, even when
// filesystem calls resolve out of order. Never cache across checkout changes.
const resolving = new Map<string, Promise<string>>();
export function gitRepositoryKey(path: string): Promise<string> {
  const directory = resolve(path);
  const pending = resolving.get(directory);
  if (pending) return pending;
  const key = resolveKey(directory).finally(() => resolving.delete(directory));
  resolving.set(directory, key);
  return key;
}
