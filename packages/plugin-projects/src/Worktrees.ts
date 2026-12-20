import { existsSync, lstatSync, readFileSync, readlinkSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { normalizePath, runGit } from "./Git";
import type { GitRunner } from "./Git";
import type { GitRunnerLike } from "./GitAsync";
import { recordedBase, resolveBase } from "./WorktreeBase";
import type { IWorktreeBase } from "./WorktreeBase";

export const WORKTREE_PATH_LIMIT_WINDOWS = 240;

export const REMOVE_LOCK_ATTEMPTS = 3;

export const REMOVE_LOCK_ERROR = /Permission denied|being used by another process|Directory not empty|unable to delete/i;

const REMOVE_BACKOFF_MS = 200;

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export type RemoveWorktreeOptions = {
  readonly platform?: NodeJS.Platform;
  readonly sleep?: (ms: number) => void;
  readonly attempts?: number;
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
  readonly created: boolean;
  readonly base: IWorktreeBase | null;
}

export interface IAddWorktreeOptions {
  readonly defaultBranch?: string | null;
}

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
  readonly dirty: boolean;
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

export function worktreeStatus(path: string, defaultBranch?: string | null, git: GitRunner = runGit): IWorktreeStatus {
  const name = git(["rev-parse", "--abbrev-ref", "HEAD"], path);
  const branch = name === "HEAD" ? null : name;
  const dirty = git(["status", "--porcelain"], path) !== "";
  const exclude = defaultBranch !== undefined && defaultBranch !== null && defaultBranch !== branch && resolves(path, defaultBranch, git) ? [defaultBranch] : [];
  const count = git(worktreeCountArgs(branch, exclude), path);
  return { branch, dirty, unmerged: Number(count) > 0 };
}

function worktreeCountArgs(branch: string | null, exclude: readonly string[]): readonly string[] {
  return ["rev-list", "--count", branch ?? "HEAD", "--not", ...exclude, "--remotes"];
}

export async function worktreeStatusAsync(path: string, defaultBranch: string | null, git: GitRunnerLike): Promise<IWorktreeStatus> {
  const name = await git(["rev-parse", "--abbrev-ref", "HEAD"], path);
  const branch = name === "HEAD" ? null : name;
  const dirty = (await git(["status", "--porcelain"], path)) !== "";
  const exclude: string[] = [];
  if (defaultBranch !== null && defaultBranch !== branch) {
    try {
      await git(["rev-parse", "--verify", "--quiet", defaultBranch], path);
      exclude.push(defaultBranch);
    } catch { /* The checkout has no such base ref. */ }
  }
  const count = await git(worktreeCountArgs(branch, exclude), path);
  return { branch, dirty, unmerged: Number(count) > 0 };
}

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
