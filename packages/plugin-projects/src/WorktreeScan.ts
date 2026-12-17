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

/**
 * How the worktrees of one repository are found (docs/PROJECTS.md, "How worktrees are found"). Git is the only source: one call finds the
 * git common dir, one call lists the worktrees. The first record is the main worktree. A folder that is gone is marked prunable even on a
 * git that does not say so. The result is never empty: a scan that lists nothing is a failed scan. When git cannot be run (not found, too
 * slow) the same list is read from the files (`listWorktreesFromFiles`) and the scan says so in `source` and `gitProblem`.
 */

/** The time limit of one git call of a scan, in ms. */
export const SCAN_TIMEOUT_MS = 20_000;

/** How many linked worktree folders are checked at the same time. */
export const SCAN_STAT_CONCURRENCY = 8;

/** One worktree git lists. `main` is true for the first record only. */
export interface IScannedWorktree extends IWorktreeEntry {
  readonly main: boolean;
}

/** The worktrees of one repository. `commonDir` is git's spelling; `repoKey` is the key of its real path (one per repository). */
export interface IWorktreeScan {
  readonly commonDir: string;
  readonly repoKey: string;
  /** True when the repository has no working tree of its own (a bare repository). */
  readonly bare: boolean;
  readonly entries: readonly IScannedWorktree[];
  /** Where the list came from. Absent means git. */
  readonly source?: "git" | "files";
  /** Why git was not used when `source` is `files`. */
  readonly gitProblem?: string;
}

/** How long a git that was not found or timed out is not tried again by the default runner, in ms (a timeout costs up to 20 s). */
export const GIT_BACKOFF_MS = { notFound: 15_000, timedOut: 60_000 } as const;
let gitDown: { readonly until: number; readonly reason: string } | null = null;

/** Forgets the backoff (tests). */
export function resetGitBackoff(): void {
  gitDown = null;
}

const refusal = (error: GitError): boolean => /dubious ownership|safe\.directory/i.test(error.message);

export interface IScanOptions {
  readonly git?: GitRunnerLike;
  readonly timeoutMs?: number;
  /** Replaces the folder check (tests). Resolves true when the folder exists. */
  readonly exists?: (path: string) => Promise<boolean>;
}

const lines = (text: string): string[] => text.split(/\r?\n/).filter((line) => line !== "");

/**
 * The git common dir of the repository `start` is in, and the top level of its working tree (null for a bare repository). One call asks
 * for both. A bare repository has no top level, so git fails that call and the common dir is asked alone; a git older than 2.31 has no
 * `--path-format`, so the answer is resolved against `start`.
 */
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
  // none worked: ask once more so the error is git's own
  await git(["rev-parse", "--git-common-dir"], start, { timeoutMs: SCAN_TIMEOUT_MS });
  throw new GitError("git rev-parse gave no common dir", ["rev-parse"]);
}

/** The porcelain list: `-z` first, the line form on a git that does not know `-z` (older than 2.36). */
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

/** Git can list the git dir itself as the main worktree (a separate git dir); the working tree is the folder above `.git`. */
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

/** Marks a linked worktree whose folder is gone as prunable. At most `SCAN_STAT_CONCURRENCY` checks run at once. */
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

/** Two records with one key are one worktree (a junction or a short name); the one whose folder is there wins. The order is kept. */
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

/** Lists the worktrees of the repository `start` is in (its working tree, a linked worktree, a subfolder, or a bare repository). Throws when git fails (a refusal) or lists nothing; a git that cannot be run gives the list read from the files. */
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

/**
 * A cheap summary of what the worktree list depends on, read from the files in the git common dir and never from git: the head of the
 * repository and of each linked worktree (and the branch tip it names), each `gitdir` and `locked` file, and whether the worktree folder
 * is still there. Equal summaries mean the list is unchanged, so the git call can be skipped.
 */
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
    // no linked worktree yet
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

/** The folders a watcher must watch for the admin data of the repository: the common dir, its `worktrees` folder and each entry in it. */
export function worktreeAdminDirs(commonDir: string): string[] {
  const dirs = [commonDir, join(commonDir, "worktrees")];
  try {
    for (const name of readdirSync(join(commonDir, "worktrees")).slice(0, 64)) dirs.push(join(commonDir, "worktrees", name));
  } catch {
    // no linked worktree yet
  }
  return dirs;
}

/** Why a worktree is shown as it is. A managed worktree is inside the project's `workspaces/<name>/<repo>` layout and git lists it; everything else git lists is external. */
export const WorktreeOwnership = { Managed: "managed", External: "external" } as const;
export type WorktreeOwnership = (typeof WorktreeOwnership)[keyof typeof WorktreeOwnership];

/** The keys of a path: its own and (when the folder exists) the one after links are resolved. */
const keysOf = (path: string): string[] => {
  const own = normalizePath(path);
  const real = realKey(path);
  return real === null || real === own ? [own] : [own, real];
};

/** True when `path` is `depth` or more levels below `root` (by any pair of keys, so a junction or a short name still matches). */
export function isBelow(path: string, root: string, depth = 1): boolean {
  const need = Math.max(depth, 1);
  for (const base of keysOf(root)) {
    for (const key of keysOf(path)) {
      if (key.startsWith(`${base}/`) && key.slice(base.length + 1).split("/").filter(Boolean).length >= need) return true;
    }
  }
  return false;
}

/** The ownership of each scanned worktree. Managed: git lists it and it is at `<managedRoot>/<name>/<repo>` or deeper. */
export function ownershipOf(entry: IWorktreeEntry, managedRoot: string): WorktreeOwnership {
  return isBelow(entry.path, managedRoot, 2) ? WorktreeOwnership.Managed : WorktreeOwnership.External;
}
