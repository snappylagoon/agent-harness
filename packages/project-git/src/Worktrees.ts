import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { readdir, rm, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import { normalizePath } from "./Git";
import type { GitRunner } from "./Git";
import { runGitAsync } from "./GitAsync";
import type { GitRunnerLike } from "./GitAsync";
import { recordedBase, resolveBase } from "./WorktreeBase";
import type { IWorktreeBase } from "./WorktreeBase";

export const WORKTREE_PATH_LIMIT_WINDOWS = 240;

export const REMOVE_LOCK_ATTEMPTS = 3;

export const REMOVE_LOCK_ERROR = /Permission denied|being used by another process|Directory not empty|unable to delete/i;

export const REMOVE_JUNCTION_LONG_PATH_ERROR = /Result too large/i;

export const REMOVE_WORKTREE_TIMEOUT_MS = 120_000;

/** Heavy ignored build/dependency directories safe to remove in parallel before `git worktree remove` when `force` is true. */
const FAST_PRUNE_DIRS: readonly string[] = ["node_modules", "target", "dist"];

const REMOVE_BACKOFF_MS = 200;
const UNLINK_WALK_BATCH = 32;

const sleepAsync = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

export type RemoveWorktreeOptions = {
  readonly platform?: NodeJS.Platform;
  readonly sleep?: (ms: number) => void | Promise<void>;
  readonly attempts?: number;
  readonly timeoutMs?: number;
};

export const LINK_MARKER_SUFFIX = ".link.json";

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

export interface IWorktreeEntry {
  readonly path: string;
  readonly branch: string | null;
  readonly head: string | null;
  readonly bare: boolean;
  readonly detached: boolean;
  readonly prunable: boolean;
  readonly locked: boolean;
}

export function parseWorktreeList(porcelain: string): IWorktreeEntry[] {
  type Draft = { -readonly [K in keyof IWorktreeEntry]: IWorktreeEntry[K] };
  const entries: IWorktreeEntry[] = [];
  const blank = (): Draft => ({ path: "", branch: null, head: null, bare: false, detached: false, prunable: false, locked: false });
  let draft = blank();
  const close = (): void => {
    if (draft.path !== "") entries.push(draft);
    draft = blank();
  };
  for (const field of porcelain.includes("\0") ? porcelain.split("\0") : porcelain.split(/\r?\n/)) {
    if (field === "") close();
    else if (field.startsWith("worktree ")) {
      close();
      draft.path = field.slice("worktree ".length);
    } else if (field.startsWith("HEAD ")) draft.head = field.slice("HEAD ".length).trim();
    else if (field.startsWith("branch ")) draft.branch = field.slice("branch ".length).trim().replace(/^refs\/heads\//, "");
    else if (field === "bare") draft.bare = true;
    else if (field === "detached") draft.detached = true;
    else if (field === "prunable" || field.startsWith("prunable ")) draft.prunable = true;
    else if (field === "locked" || field.startsWith("locked ")) draft.locked = true;
  }
  close();
  return entries;
}

export function worktreesByBranch(entries: readonly IWorktreeEntry[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const entry of entries) {
    if (entry.branch !== null) map[entry.branch] = entry.path;
  }
  return map;
}

/** Blocking variant for the self-edit preparation, whose trusted runner is synchronous. */
export function listWorktreesSync(repoPath: string, git: GitRunner): IWorktreeEntry[] {
  return parseWorktreeList(git(["worktree", "list", "--porcelain"], repoPath));
}

export async function listWorktrees(repoPath: string, git: GitRunnerLike = runGitAsync): Promise<IWorktreeEntry[]> {
  return parseWorktreeList(await git(["worktree", "list", "--porcelain"], repoPath));
}

async function branchExists(repoPath: string, branch: string, git: GitRunnerLike): Promise<boolean> {
  try {
    await git(["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], repoPath);
    return true;
  } catch {
    return false;
  }
}

export interface IAddedWorktree {
  readonly path: string;
  readonly branch: string;
  readonly created: boolean;
  readonly base: IWorktreeBase | null;
}

export interface IAddWorktreeOptions {
  readonly defaultBranch?: string | null;
}

/** A folder that holds only git leftovers (a `.git` link) or nothing is safe to remove before a retry. */
function isLeftoverFolder(dest: string): boolean {
  return readdirSync(dest).every((name) => name === ".git");
}

export async function addWorktree(
  repoPath: string,
  dest: string,
  branch: string,
  base?: string,
  git: GitRunnerLike = runGitAsync,
  options: IAddWorktreeOptions = {},
): Promise<IAddedWorktree> {
  const wanted = normalizePath(dest);
  let entries = await listWorktrees(repoPath, git);
  if (entries.some((entry) => entry.prunable)) {
    await git(["worktree", "prune"], repoPath);
    entries = await listWorktrees(repoPath, git);
  }
  const present = entries.find((entry) => normalizePath(entry.path) === wanted);
  if (present !== undefined && present.branch === branch) {
    return { path: dest, branch, created: false, base: null };
  }
  const elsewhere = entries.find((entry) => entry.branch === branch && normalizePath(entry.path) !== wanted);
  if (elsewhere !== undefined) {
    throw new Error(`Branch ${branch} is already checked out at ${elsewhere.path}; cannot add a worktree at ${dest}`);
  }
  if (present === undefined && existsSync(dest)) {
    if (!isLeftoverFolder(dest)) throw new Error(`Cannot add a worktree at ${dest}: the folder exists, is not a worktree and holds files`);
    rmSync(dest, { recursive: true, force: true });
  }
  if (await branchExists(repoPath, branch, git)) {
    await git(["worktree", "add", dest, branch], repoPath);
    return { path: dest, branch, created: true, base: null };
  }
  const start = await resolveBase(repoPath, git, base, options.defaultBranch);
  await git(["worktree", "add", "-b", branch, dest, start.commit], repoPath);
  await git(["config", `branch.${branch}.base`, recordedBase(start)], repoPath);
  return { path: dest, branch, created: true, base: start };
}

export interface IWorktreeStatus {
  readonly branch: string | null;
  readonly dirty: boolean;
  readonly unmerged: boolean;
}

function worktreeCountArgs(branch: string | null, exclude: readonly string[]): readonly string[] {
  return ["rev-list", "--count", branch ?? "HEAD", "--not", ...exclude, "--remotes"];
}

export async function worktreeStatus(path: string, defaultBranch: string | null | undefined, git: GitRunnerLike = runGitAsync): Promise<IWorktreeStatus> {
  const name = await git(["rev-parse", "--abbrev-ref", "HEAD"], path);
  const branch = name === "HEAD" ? null : name;
  const dirty = (await git(["status", "--porcelain"], path)) !== "";
  const exclude: string[] = [];
  if (defaultBranch !== undefined && defaultBranch !== null && defaultBranch !== branch) {
    try {
      await git(["rev-parse", "--verify", "--quiet", defaultBranch], path);
      exclude.push(defaultBranch);
    } catch { /* The checkout has no such base ref. */ }
  }
  const count = await git(worktreeCountArgs(branch, exclude), path);
  return { branch, dirty, unmerged: Number(count) > 0 };
}

/**
 * Unlinks every symlink or Windows junction inside `root` without descending into any link target.
 * Git for Windows fails `git worktree remove` with `ERANGE` ("Result too large") when a junction's target path reaches 260 characters.
 */
export async function unlinkNestedLinks(root: string): Promise<number> {
  if (!existsSync(root) || lstatSync(root).isSymbolicLink()) return 0;
  let unlinked = 0;
  const queue = [root];
  while (queue.length > 0) {
    const batch = queue.splice(0, UNLINK_WALK_BATCH);
    await Promise.all(batch.map(async (dir) => {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const full = join(dir, entry.name);
        if (entry.isSymbolicLink()) {
          try {
            await unlink(full);
            unlinked += 1;
          } catch {
          }
        } else if (entry.isDirectory()) {
          queue.push(full);
        }
      }
    }));
  }
  return unlinked;
}

/** Unlinks nested symlinks/junctions (never descending into targets) and removes `root` recursively. */
export async function removeTreePreservingLinkTargets(root: string, options: RemoveWorktreeOptions = {}): Promise<void> {
  if (unlinkFolder(root) || !existsSync(root)) return;
  await unlinkNestedLinks(root);
  const attempts = options.attempts ?? REMOVE_LOCK_ATTEMPTS;
  await rm(root, { recursive: true, force: true, maxRetries: Math.max(0, attempts - 1), retryDelay: REMOVE_BACKOFF_MS });
}

export async function removeWorktree(repoPath: string, dest: string, force: boolean, git: GitRunnerLike = runGitAsync, options: RemoveWorktreeOptions = {}): Promise<void> {
  const windows = (options.platform ?? process.platform) === "win32";
  const sleep = options.sleep ?? sleepAsync;
  const attempts = options.attempts ?? REMOVE_LOCK_ATTEMPTS;
  if (existsSync(dest)) {
    if (windows) await unlinkNestedLinks(dest);
    for (let attempt = 1; ; attempt++) {
      try {
        await git(["worktree", "remove", ...(force ? ["--force"] : []), dest], repoPath);
        break;
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error);
        if (windows && REMOVE_JUNCTION_LONG_PATH_ERROR.test(text)) {
          const wanted = normalizePath(dest);
          const stillRegistered = (await listWorktrees(repoPath, git)).some((entry) => !entry.prunable && normalizePath(entry.path) === wanted);
          if (!stillRegistered) {
            await removeTreePreservingLinkTargets(dest, options);
            break;
          }
        }
        const locked = windows && REMOVE_LOCK_ERROR.test(text);
        if (!locked || attempt >= attempts) throw error;
        await sleep(REMOVE_BACKOFF_MS * 2 ** (attempt - 1));
      }
    }
  }
  await git(["worktree", "prune"], repoPath);
}

export type LinkMode = "linked" | "marker";

export function linkFolder(target: string, link: string): LinkMode {
  try {
    symlinkSync(resolve(target), link, process.platform === "win32" ? "junction" : "dir");
    return "linked";
  } catch {
    writeFileSync(`${link}${LINK_MARKER_SUFFIX}`, `${JSON.stringify({ target: resolve(target) })}\n`);
    return "marker";
  }
}

export function linkTarget(link: string): string | null {
  try {
    if (lstatSync(link).isSymbolicLink()) {
      return resolve(dirname(link), readlinkSafe(link));
    }
  } catch {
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

export function unlinkFolder(link: string): boolean {
  let removed = false;
  try {
    if (lstatSync(link).isSymbolicLink()) {
      unlinkSync(link);
      removed = true;
    }
  } catch {
  }
  const marker = `${link}${LINK_MARKER_SUFFIX}`;
  if (existsSync(marker)) {
    rmSync(marker, { force: true });
    removed = true;
  }
  return removed;
}
