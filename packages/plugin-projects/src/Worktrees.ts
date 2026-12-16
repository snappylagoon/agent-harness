import { existsSync, lstatSync, readFileSync, readlinkSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { normalizePath, runGit } from "./Git";
import type { GitRunner } from "./Git";
import { recordedBase, resolveBase } from "./WorktreeBase";
import type { IWorktreeBase } from "./WorktreeBase";

/** The longest worktree path (the repo folder inside the task folder) allowed on Windows; the system limit is 260. */
export const WORKTREE_PATH_LIMIT_WINDOWS = 240;

/** How many times `git worktree remove` runs on Windows when a file lock stops it. */
export const REMOVE_LOCK_ATTEMPTS = 3;

/** The git messages of a file lock (an editor, an indexer or a shell holds a file in the worktree). */
export const REMOVE_LOCK_ERROR = /Permission denied|being used by another process|Directory not empty|unable to delete/i;

/** The first back-off between two remove attempts; each wait doubles it. */
const REMOVE_BACKOFF_MS = 200;

/** Waits `ms` without a promise (the git runner is synchronous). */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export type RemoveWorktreeOptions = {
  readonly platform?: NodeJS.Platform;
  /** A synchronous wait in milliseconds. */
  readonly sleep?: (ms: number) => void;
  readonly attempts?: number;
};

/** The suffix of the marker file `linkFolder` writes when a link cannot be made. */
export const LINK_MARKER_SUFFIX = ".link.json";

/**
 * A branch name git accepts: no spaces, control characters, `~^:?*[\`, `..`, `@{`, leading `-` or `.`, trailing `/`, `.` or `.lock`.
 * Every forbidden run collapses to one `-`; `/` between words is kept. Never empty (`task`).
 */
export function sanitizeBranchName(name: string): string {
  let out = name
    // eslint-disable-next-line no-control-regex
    .replace(/[\s\u0000-\u001f\u007f~^:?*[\]\\]+/g, "-")
    .replace(/@\{/g, "-")
    .replace(/\.{2,}/g, "-")
    .replace(/\/{2,}/g, "/")
    .replace(/-{2,}/g, "-");
  for (let previous = ""; previous !== out; ) {
    previous = out;
    out = out
      .replace(/^[-./]+/, "")
      .replace(/[-./]+$/, "")
      .replace(/\.lock(\/|$)/g, "-$1")
      .replace(/\/\.+/g, "/")
      .replace(/\/-+/g, "/");
  }
  return out === "" || out === "@" ? "task" : out;
}

/** One entry of `git worktree list --porcelain`. */
export interface IWorktreeEntry {
  readonly path: string;
  /** The short branch name; null for a detached head or a bare entry. */
  readonly branch: string | null;
  readonly head: string | null;
  readonly bare: boolean;
  readonly detached: boolean;
  readonly prunable: boolean;
  readonly locked: boolean;
}

/** Parses the porcelain output: blocks separated by a blank line, a Windows path stays as git printed it. */
export function parseWorktreeList(porcelain: string): IWorktreeEntry[] {
  const entries: IWorktreeEntry[] = [];
  for (const block of porcelain.split(/\r?\n\r?\n/)) {
    let path: string | null = null;
    let branch: string | null = null;
    let head: string | null = null;
    let bare = false;
    let detached = false;
    let prunable = false;
    let locked = false;
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("worktree ")) path = line.slice("worktree ".length).trim();
      else if (line.startsWith("HEAD ")) head = line.slice("HEAD ".length).trim();
      else if (line.startsWith("branch ")) branch = line.slice("branch ".length).trim().replace(/^refs\/heads\//, "");
      else if (line === "bare") bare = true;
      else if (line === "detached") detached = true;
      else if (line === "prunable" || line.startsWith("prunable ")) prunable = true;
      else if (line === "locked" || line.startsWith("locked ")) locked = true;
    }
    if (path !== null && path !== "") {
      entries.push({ path, branch, head, bare, detached, prunable, locked });
    }
  }
  return entries;
}

/** A path as a comparison key: absolute, forward slashes, no trailing slash; lower case on win32 or when it has a drive letter. */
function comparable(path: string): string {
  const slashed = resolve(path).replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" || /^[A-Za-z]:/.test(path) ? slashed.toLowerCase() : slashed;
}

/** The worktrees that are neither the main checkout, nor bare, nor inside the managed folder (the project's `workspaces/`). */
export function externalWorktrees(
  entries: readonly IWorktreeEntry[],
  where: { readonly mainPath: string; readonly managedRoot: string },
): IWorktreeEntry[] {
  const main = comparable(where.mainPath);
  const managed = comparable(where.managedRoot);
  return entries.filter((entry, index) => {
    if (index === 0 || entry.bare) return false;
    const path = comparable(entry.path);
    return path !== main && path !== managed && !path.startsWith(`${managed}/`);
  });
}

/** The branch to path map of the entries (a detached or bare entry has no branch, so it is left out). */
export function worktreesByBranch(entries: readonly IWorktreeEntry[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const entry of entries) {
    if (entry.branch !== null) map[entry.branch] = entry.path;
  }
  return map;
}

export function listWorktrees(repoPath: string, git: GitRunner = runGit): IWorktreeEntry[] {
  return parseWorktreeList(git(["worktree", "list", "--porcelain"], repoPath));
}

function branchExists(repoPath: string, branch: string, git: GitRunner): boolean {
  try {
    git(["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], repoPath);
    return true;
  } catch {
    return false;
  }
}

export interface IAddedWorktree {
  readonly path: string;
  readonly branch: string;
  /** False when the branch was already checked out at `dest`. */
  readonly created: boolean;
  /** The start of a new branch (pinned commit and recorded ref). Null when the branch existed or was already at `dest`. */
  readonly base: IWorktreeBase | null;
}

export interface IAddWorktreeOptions {
  /** The default branch of the repo: the start of a new branch when no `base` is given. One that does not resolve is ignored. */
  readonly defaultBranch?: string | null;
}

/**
 * A worktree of `repoPath` at `dest` on `branch`. Idempotent: the branch already checked out at `dest` is returned as is. A branch
 * that exists is checked out untouched. Else it is created at a pinned commit: `base`, then `options.defaultBranch`, then the head
 * (see `resolveBase`), and `branch.<branch>.base` is written once. The write is not locked here: the caller holds the per-repo lock.
 */
export function addWorktree(
  repoPath: string,
  dest: string,
  branch: string,
  base?: string,
  git: GitRunner = runGit,
  options: IAddWorktreeOptions = {},
): IAddedWorktree {
  const wanted = normalizePath(dest);
  const present = listWorktrees(repoPath, git).find((entry) => normalizePath(entry.path) === wanted && !entry.prunable);
  if (present !== undefined && present.branch === branch) {
    return { path: dest, branch, created: false, base: null };
  }
  if (branchExists(repoPath, branch, git)) {
    git(["worktree", "add", dest, branch], repoPath);
    return { path: dest, branch, created: true, base: null };
  }
  const start = resolveBase(repoPath, git, base, options.defaultBranch);
  git(["worktree", "add", "-b", branch, dest, start.commit], repoPath);
  git(["config", `branch.${branch}.base`, recordedBase(start)], repoPath);
  return { path: dest, branch, created: true, base: start };
}

export interface IWorktreeStatus {
  readonly branch: string | null;
  /** Uncommitted files: `git status --porcelain` is not empty. */
  readonly dirty: boolean;
  /** The branch has commits that neither the default branch nor any remote has. */
  readonly unmerged: boolean;
}

function resolves(path: string, ref: string, git: GitRunner): boolean {
  try {
    git(["rev-parse", "--verify", "--quiet", ref], path);
    return true;
  } catch {
    return false;
  }
}

/** The state of one worktree. `defaultBranch` is the repo's; one that does not resolve is ignored (remotes still count). */
export function worktreeStatus(path: string, defaultBranch?: string | null, git: GitRunner = runGit): IWorktreeStatus {
  const name = git(["rev-parse", "--abbrev-ref", "HEAD"], path);
  const branch = name === "HEAD" ? null : name;
  const dirty = git(["status", "--porcelain"], path) !== "";
  const exclude = defaultBranch !== undefined && defaultBranch !== null && defaultBranch !== branch && resolves(path, defaultBranch, git) ? [defaultBranch] : [];
  const count = git(["rev-list", "--count", branch ?? "HEAD", "--not", ...exclude, "--remotes"], path);
  return { branch, dirty, unmerged: Number(count) > 0 };
}

/**
 * Removes the worktree (`force` also drops a dirty one) and prunes. The branch is never touched here: `deleteBranchIfMerged` (BranchDelete.ts) decides, and the caller reads the branch tip before this call. A
 * folder that is already gone is a no-op: `worktree remove` is skipped, the stale entry is pruned and the call succeeds. When
 * `worktree remove` fails the error is rethrown: nothing is pruned. On Windows a file lock error is
 * retried (3 attempts in all, with a back-off); any other error, and any error elsewhere, is thrown at once.
 */
export function removeWorktree(repoPath: string, dest: string, force: boolean, git: GitRunner = runGit, options: RemoveWorktreeOptions = {}): void {
  const windows = (options.platform ?? process.platform) === "win32";
  const sleep = options.sleep ?? sleepSync;
  const attempts = options.attempts ?? REMOVE_LOCK_ATTEMPTS;
  if (existsSync(dest)) {
    for (let attempt = 1; ; attempt++) {
      try {
        git(["worktree", "remove", ...(force ? ["--force"] : []), dest], repoPath);
        break;
      } catch (error) {
        const locked = windows && REMOVE_LOCK_ERROR.test(error instanceof Error ? error.message : String(error));
        if (!locked || attempt >= attempts) throw error;
        sleep(REMOVE_BACKOFF_MS * 2 ** (attempt - 1));
      }
    }
  }
  git(["worktree", "prune"], repoPath);
}

export type LinkMode = "linked" | "marker";

/**
 * Makes `link` point at `target`: a directory symlink (a junction on Windows, which needs no privilege). When the link cannot be
 * made, a marker file `<link>.link.json` with `{ "target": ... }` is written instead.
 */
export function linkFolder(target: string, link: string): LinkMode {
  try {
    symlinkSync(resolve(target), link, process.platform === "win32" ? "junction" : "dir");
    return "linked";
  } catch {
    writeFileSync(`${link}${LINK_MARKER_SUFFIX}`, `${JSON.stringify({ target: resolve(target) })}\n`);
    return "marker";
  }
}

/** The target a link or its marker points at; null when `link` is neither. */
export function linkTarget(link: string): string | null {
  try {
    if (lstatSync(link).isSymbolicLink()) {
      return resolve(dirname(link), readlinkSafe(link));
    }
  } catch {
    // no link: look for the marker
  }
  try {
    return (JSON.parse(readFileSync(`${link}${LINK_MARKER_SUFFIX}`, "utf8")) as { target: string }).target;
  } catch {
    return null;
  }
}

function readlinkSafe(link: string): string {
  return readlinkSync(link);
}

/** Removes a link or marker made by `linkFolder`; the target is never touched. False when nothing was there. */
export function unlinkFolder(link: string): boolean {
  let removed = false;
  try {
    if (lstatSync(link).isSymbolicLink()) {
      unlinkSync(link);
      removed = true;
    }
  } catch {
    // not there
  }
  const marker = `${link}${LINK_MARKER_SUFFIX}`;
  if (existsSync(marker)) {
    rmSync(marker, { force: true });
    removed = true;
  }
  return removed;
}
