import { closeSync, existsSync, openSync, readSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

/** Locate an exact CLI-owned JSONL session, without following directory symlinks. */
export function nativeSessionFile(root: string, id: string): string | null {
  if (!id || id.includes("/") || id.includes("\\") || id.includes("\0") || !existsSync(root)) return null;
  const pending = [root];
  let seen = 0;
  while (pending.length && seen++ < 2000) {
    const directory = pending.pop()!;
    let entries;
    try { entries = readdirSync(directory, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (entry.isDirectory()) pending.push(join(directory, entry.name));
      else if (entry.isFile() && (entry.name === `${id}.jsonl` || entry.name.endsWith(`-${id}.jsonl`) || entry.name.endsWith(`_${id}.jsonl`))) return join(directory, entry.name);
    }
  }
  return null;
}

export const sessionFileUnder = (root: string, id: string): boolean => nativeSessionFile(root, id) !== null;
export const claudeSessionExists = (id: string, env: Readonly<Record<string, string | undefined>> = process.env): boolean =>
  sessionFileUnder(join(env.CLAUDE_CONFIG_DIR ?? join(env.USERPROFILE ?? env.HOME ?? homedir(), ".claude"), "projects"), id);
export const codexSessionExists = (id: string, env: Readonly<Record<string, string | undefined>> = process.env): boolean =>
  sessionFileUnder(join(env.CODEX_HOME ?? join(env.USERPROFILE ?? env.HOME ?? homedir(), ".codex"), "sessions"), id);

/** Pi's first JSONL record owns the native id and cwd; filenames alone do not prove identity. */
export function piSessionFile(root: string, id: string, cwd: string): string | null {
  const path = nativeSessionFile(root, id);
  if (path === null) return null;
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    const buffer = Buffer.alloc(65536);
    const count = readSync(fd, buffer, 0, buffer.length, 0);
    const header = JSON.parse(buffer.toString("utf8", 0, count).split("\n", 1)[0]!);
    return header.type === "session" && header.id === id && typeof header.cwd === "string" && resolve(header.cwd) === resolve(cwd) ? path : null;
  } catch { return null; }
  finally { if (fd !== undefined) closeSync(fd); }
}
