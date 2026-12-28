import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

import { normalizePath, realKey } from "./Git";
import type { IScannedWorktree, IWorktreeScan } from "./WorktreeScan";


const ZEROS = "0".repeat(40);

const read = (path: string): string | null => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};

const isDir = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

const spell = (path: string): string => {
  const text = path.replace(/^\\\\\?\\/, "").replace(/\\/g, "/");
  return text.length > 1 && !/^[A-Za-z]:\/$/.test(text) ? text.replace(/\/+$/, "") : text;
};

function configOf(text: string | null): Map<string, string> {
  const values = new Map<string, string>();
  let section = "";
  for (const line of (text ?? "").split(/\r?\n/)) {
    const head = /^\s*\[\s*([A-Za-z0-9.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\]/.exec(line);
    if (head !== null) {
      section = head[2] === undefined ? head[1]!.toLowerCase() : `${head[1]!.toLowerCase()}.${head[2]}`;
      continue;
    }
    const pair = /^\s*([A-Za-z][A-Za-z0-9-]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (pair !== null && section !== "") values.set(`${section}.${pair[1]!.toLowerCase()}`, pair[2]!.replace(/^"(.*)"$/, "$1"));
  }
  return values;
}

function resolveRef(commonDir: string, ref: string, depth = 0): string | null {
  if (depth > 8) return null;
  const loose = read(join(commonDir, ref))?.trim();
  if (loose !== undefined && loose !== "") {
    const next = /^ref:\s*(.+)$/.exec(loose)?.[1];
    return next === undefined ? loose : resolveRef(commonDir, next.trim(), depth + 1);
  }
  for (const line of (read(join(commonDir, "packed-refs")) ?? "").split(/\r?\n/)) {
    if (line.startsWith("#") || line.startsWith("^")) continue;
    const [sha, name] = [line.slice(0, line.indexOf(" ")), line.slice(line.indexOf(" ") + 1).trim()];
    if (name === ref && sha !== "") return sha;
  }
  return null;
}

function headOf(adminDir: string, commonDir: string, reftable: boolean): Pick<IScannedWorktree, "head" | "branch" | "detached"> {
  const text = read(join(adminDir, "HEAD"))?.trim() ?? "";
  const ref = /^ref:\s*(.+)$/.exec(text)?.[1]?.trim();
  if (reftable) return { head: null, branch: ref === undefined || ref.endsWith(".invalid") ? null : ref.replace(/^refs\/heads\//, ""), detached: false };
  if (ref === undefined) return { head: text === "" ? null : text, branch: null, detached: text !== "" };
  return { head: resolveRef(commonDir, ref) ?? ZEROS, branch: ref.replace(/^refs\/heads\//, ""), detached: false };
}

function findGitDir(start: string): { readonly gitDir: string; readonly folder: string } | null {
  for (let at = resolve(start); ; ) {
    const dot = join(at, ".git");
    if (isDir(dot)) return { gitDir: dot, folder: at };
    const pointer = /^gitdir:\s*(.+?)\s*$/m.exec(read(dot) ?? "")?.[1];
    if (pointer !== undefined) return { gitDir: resolve(at, pointer), folder: at };
    if (existsSync(join(at, "HEAD")) && isDir(join(at, "objects")) && isDir(join(at, "refs"))) return { gitDir: at, folder: at };
    const up = dirname(at);
    if (up === at) return null;
    at = up;
  }
}

export function listWorktreesFromFiles(start: string): IWorktreeScan & { readonly source: "files" } {
  const found = findGitDir(start);
  if (found === null) throw new Error(`no git repository found from ${start}`);
  const pointed = read(join(found.gitDir, "commondir"))?.trim();
  const commonDir = pointed === undefined || pointed === "" ? found.gitDir : resolve(found.gitDir, pointed);
  const config = configOf(read(join(commonDir, "config")));
  if (config.get("extensions.worktreeconfig") === "true") for (const [key, value] of configOf(read(join(commonDir, "config.worktree")))) config.set(key, value);
  const bare = config.get("core.bare") === "true";
  const reftable = config.get("extensions.refstorage") === "reftable";
  const common = spell(commonDir);

  const configured = config.get("core.worktree");
  const mainPath = bare
    ? common
    : basename(commonDir).toLowerCase() === ".git"
      ? spell(dirname(commonDir))
      : spell(configured !== undefined ? resolve(commonDir, configured) : found.folder);
  const main: IScannedWorktree = bare
    ? { path: mainPath, branch: null, head: null, bare: true, detached: false, prunable: false, locked: false, main: true }
    : { path: mainPath, ...headOf(commonDir, commonDir, reftable), bare: false, prunable: false, locked: false, main: true };

  const entries: IScannedWorktree[] = [main];
  let names: string[] = [];
  try {
    names = readdirSync(join(commonDir, "worktrees")).sort();
  } catch {
  }
  for (const name of names) {
    const admin = join(commonDir, "worktrees", name);
    const gitdir = read(join(admin, "gitdir"))?.trim();
    if (gitdir === undefined || gitdir === "") continue;
    const dotGit = resolve(admin, gitdir);
    const locked = existsSync(join(admin, "locked"));
    entries.push({
      path: spell(dotGit).replace(/\/\.git$/i, ""),
      ...headOf(admin, commonDir, reftable),
      bare: false,
      locked,
      prunable: !locked && !existsSync(dotGit),
      main: false,
    });
  }
  return { commonDir: common, repoKey: realKey(common) ?? normalizePath(common), bare, entries, source: "files" };
}
