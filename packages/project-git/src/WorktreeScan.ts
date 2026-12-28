import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { basename, dirname, join, resolve } from "node:path";

import { GitError, GitErrorCode, normalizePath, realKey } from "./Git";
import { runGitAsync } from "./GitAsync";
import type { GitRunnerLike } from "./GitAsync";
import { parseWorktreeList } from "./Worktrees";
import { listWorktreesFromFiles } from "./WorktreeFiles";
import type { IWorktreeEntry } from "./Worktrees";


export const SCAN_TIMEOUT_MS = 20_000;

export const SCAN_STAT_CONCURRENCY = 8;

export interface IScannedWorktree extends IWorktreeEntry {
  readonly main: boolean;
}

export interface IWorktreeScan {
  readonly commonDir: string;
  readonly repoKey: string;
  readonly bare: boolean;
  readonly entries: readonly IScannedWorktree[];
  readonly source?: "git" | "files";
  readonly gitProblem?: string;
}

export const GIT_BACKOFF_MS = { notFound: 15_000, timedOut: 60_000 } as const;
let gitDown: { readonly until: number; readonly reason: string } | null = null;

export function resetGitBackoff(): void {
  gitDown = null;
}

const refusal = (error: GitError): boolean => /dubious ownership|safe\.directory/i.test(error.message);

export interface IScanOptions {
  readonly git?: GitRunnerLike;
  readonly timeoutMs?: number;
  readonly exists?: (path: string) => Promise<boolean>;
}

const lines = (text: string): string[] => text.split(/\r?\n/).filter((line) => line !== "");

export async function resolveRepository(start: string, git: GitRunnerLike = runGitAsync): Promise<{ readonly commonDir: string; readonly topLevel: string | null }> {
  const ask = async (args: readonly string[]): Promise<string[] | null> => {
    try {
      return lines(await git(["rev-parse", ...args], start, { timeoutMs: SCAN_TIMEOUT_MS, raw: true }));
    } catch {
      return null;
    }
  };
  const both = await ask(["--path-format=absolute", "--git-common-dir", "--show-toplevel"]);
  if (both?.length === 2) return { commonDir: both[0]!, topLevel: both[1]! };
  const common = await ask(["--path-format=absolute", "--git-common-dir"]);
  if (common?.length === 1) return { commonDir: common[0]!, topLevel: null };
  const old = await ask(["--git-common-dir"]);
  if (old?.length === 1) return { commonDir: resolve(start, old[0]!), topLevel: null };
  await git(["rev-parse", "--git-common-dir"], start, { timeoutMs: SCAN_TIMEOUT_MS });
  throw new GitError("git rev-parse gave no common dir", ["rev-parse"]);
}

async function listPorcelain(start: string, git: GitRunnerLike, timeoutMs: number): Promise<string> {
  const options = { timeoutMs, raw: true } as const;
  try {
    return await git(["worktree", "list", "--porcelain", "-z"], start, options);
  } catch (error) {
    if (error instanceof GitError && !error.timedOut && /unknown (switch|option)|usage:/i.test(error.message)) {
      return await git(["worktree", "list", "--porcelain"], start, options);
    }
    throw error;
  }
}

function repairMain(entry: IWorktreeEntry): IWorktreeEntry {
  return !entry.bare && basename(entry.path).toLowerCase() === ".git" ? { ...entry, path: dirname(entry.path) } : entry;
}

const folderExists = async (path: string): Promise<boolean> => {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
};

async function markMissing(entries: readonly IScannedWorktree[], exists: (path: string) => Promise<boolean>): Promise<IScannedWorktree[]> {
  const out = [...entries];
  const todo = out.flatMap((entry, index) => (entry.main || entry.prunable ? [] : [index]));
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let at = next++; at < todo.length; at = next++) {
      const index = todo[at]!;
      if (!(await exists(out[index]!.path))) out[index] = { ...out[index]!, prunable: true };
    }
  };
  await Promise.all(Array.from({ length: Math.min(SCAN_STAT_CONCURRENCY, todo.length) }, worker));
  return out;
}

function dedupe(entries: readonly IScannedWorktree[]): IScannedWorktree[] {
  const seen = new Map<string, number>();
  const out: IScannedWorktree[] = [];
  for (const entry of entries) {
    const key = realKey(entry.path) ?? normalizePath(entry.path);
    const at = seen.get(key);
    if (at === undefined) {
      seen.set(key, out.length);
      out.push(entry);
    } else if (out[at]!.prunable && !entry.prunable) {
      out[at] = { ...entry, main: out[at]!.main || entry.main };
    }
  }
  return out;
}

export async function scanWorktrees(start: string, options: IScanOptions = {}): Promise<IWorktreeScan> {
  const backoff = options.git === undefined;
  const finish = async (scan: IWorktreeScan): Promise<IWorktreeScan> => {
    if (scan.entries.length === 0) throw new Error("no worktrees listed");
    const marked = scan.entries.map((entry, index): IScannedWorktree => ({ ...entry, main: index === 0 }));
    const entries = dedupe(await markMissing(marked, options.exists ?? folderExists));
    return { ...scan, bare: entries[0]?.bare === true, entries };
  };
  const fromFiles = async (reason: string, original?: unknown): Promise<IWorktreeScan> => {
    try {
      return await finish({ ...listWorktreesFromFiles(start), gitProblem: reason });
    } catch (error) {
      throw original ?? error;
    }
  };
  if (backoff && gitDown !== null && Date.now() < gitDown.until) return await fromFiles(gitDown.reason);
  const git = options.git ?? runGitAsync;
  try {
    const { commonDir } = await resolveRepository(start, git);
    const parsed = parseWorktreeList(await listPorcelain(start, git, options.timeoutMs ?? SCAN_TIMEOUT_MS));
    if (parsed.length === 0) throw new Error("git listed no worktrees");
    const marked = parsed.map((entry, index): IScannedWorktree => ({ ...(index === 0 ? repairMain(entry) : entry), main: index === 0 }));
    const entries = dedupe(await markMissing(marked, options.exists ?? folderExists));
    if (backoff) gitDown = null;
    return { commonDir, repoKey: realKey(commonDir) ?? normalizePath(commonDir), bare: entries[0]?.bare === true, entries, source: "git" };
  } catch (error) {
    if (!(error instanceof GitError) || refusal(error)) throw error;
    const notFound = error.code === GitErrorCode.NotFound;
    const reason = notFound ? "git not found" : error.timedOut ? "git timed out" : (error.message.split(/\r?\n/)[0] ?? "").trim().slice(0, 200);
    if (backoff && (notFound || error.timedOut)) gitDown = { until: Date.now() + (notFound ? GIT_BACKOFF_MS.notFound : GIT_BACKOFF_MS.timedOut), reason };
    return await fromFiles(reason, error);
  }
}

const textOf = (path: string): string | null => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};

export function worktreeFingerprint(commonDir: string): string {
  const parts: string[] = [];
  const head = (dir: string): void => {
    const text = textOf(join(dir, "HEAD"));
    parts.push(text ?? "-");
    const ref = /^ref:\s*(.+?)\s*$/m.exec(text ?? "")?.[1];
    if (ref !== undefined) parts.push(textOf(join(commonDir, ref)) ?? "-");
  };
  head(commonDir);
  try {
    const packed = statSync(join(commonDir, "packed-refs"));
    parts.push(`${packed.size}:${packed.mtimeMs}`);
  } catch {
    parts.push("-");
  }
  let names: string[] = [];
  try {
    names = readdirSync(join(commonDir, "worktrees")).sort();
  } catch {
  }
  for (const name of names) {
    const dir = join(commonDir, "worktrees", name);
    parts.push(name);
    head(dir);
    const gitdir = textOf(join(dir, "gitdir"));
    parts.push(gitdir ?? "-", gitdir === null ? "-" : existsSync(dirname(gitdir.trim())) ? "1" : "0", textOf(join(dir, "locked")) ?? "-");
  }
  return createHash("sha1").update(parts.join("\0")).digest("hex");
}

export function worktreeAdminDirs(commonDir: string): string[] {
  const dirs = [commonDir, join(commonDir, "worktrees")];
  try {
    for (const name of readdirSync(join(commonDir, "worktrees")).slice(0, 64)) dirs.push(join(commonDir, "worktrees", name));
  } catch {
  }
  return dirs;
}

export const WorktreeOwnership = { Managed: "managed", External: "external" } as const;
export type WorktreeOwnership = (typeof WorktreeOwnership)[keyof typeof WorktreeOwnership];

const keysOf = (path: string): string[] => {
  const own = normalizePath(path);
  const real = realKey(path);
  return real === null || real === own ? [own] : [own, real];
};

export function isBelow(path: string, root: string, depth = 1): boolean {
  const need = Math.max(depth, 1);
  for (const base of keysOf(root)) {
    for (const key of keysOf(path)) {
      if (key.startsWith(`${base}/`) && key.slice(base.length + 1).split("/").filter(Boolean).length >= need) return true;
    }
  }
  return false;
}

export function ownershipOf(entry: IWorktreeEntry, managedRoot: string): WorktreeOwnership {
  return isBelow(entry.path, managedRoot, 2) ? WorktreeOwnership.Managed : WorktreeOwnership.External;
}
