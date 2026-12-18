import { existsSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";

import { GitError, GitErrorCode, normalizePath, runGit as defaultRunGit } from "./Git";
import type { GitRunner } from "./Git";
import type { GitRunnerLike } from "./GitAsync";

export interface IProbeOptions {
  /** Each git call is killed after this long (default 5 s); a timeout is `indeterminate`. */
  readonly timeoutMs?: number;
  readonly runGit?: GitRunner;
}

/**
 * What a folder is to git.
 * - `repo`: inside a working tree. `root` is the top level, `branch` is null when detached or unborn, `mainCheckout` is the main working tree of a linked worktree (else null).
 * - `not-repo`: git says it is not a working tree. `bare` is true for a bare repository (reported as not a work tree).
 * - `indeterminate`: git could not answer. `why` says whether git was not found or timed out. `marker` is the nearest folder above with a `.git` file or folder, found by a scan that runs only here.
 * - `error`: git refused (`dubious ownership`): the message is git's, never reported as not-repo; the safe.directory override is not passed.
 */
export type ProbeResult =
  | { readonly kind: "repo"; readonly root: string; readonly branch: string | null; readonly defaultBranch: string | null; readonly linkedWorktree: boolean; readonly mainCheckout: string | null }
  | { readonly kind: "not-repo"; readonly bare: boolean }
  | { readonly kind: "indeterminate"; readonly marker: string | null; readonly why: IndeterminateWhy }
  | { readonly kind: "error"; readonly message: string };

/** Why git did not answer: it was not found, or it timed out. */
export const IndeterminateWhy = { NotFound: "not_found", TimedOut: "timed_out" } as const;
export type IndeterminateWhy = (typeof IndeterminateWhy)[keyof typeof IndeterminateWhy];

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function markerAbove(path: string): string | null {
  let at = resolve(path);
  for (;;) {
    if (existsSync(resolve(at, ".git"))) return at;
    const up = dirname(at);
    if (up === at) return null;
    at = up;
  }
}

export interface IProbeAsyncOptions {
  /** Each git call is killed after this long (default 5 s); a timeout is `indeterminate`. */
  readonly timeoutMs?: number;
  /** A sync or an async runner; the result is awaited. */
  readonly runGit?: GitRunnerLike;
}

/** The `repo` answer from the git answers; shared by `probeGit` and `probeGitAsync`. */
function repoResult(common: string, gitDir: string, root: string, branch: string | null, defaultBranch: string | null): ProbeResult {
  const linkedWorktree = normalizePath(common) !== normalizePath(gitDir);
  return { kind: "repo", root, branch, defaultBranch, linkedWorktree, mainCheckout: linkedWorktree ? (basename(common) === ".git" ? dirname(common) : common) : null };
}

/** The answer for a failed git call; shared by `probeGit` and `probeGitAsync`. */
function failureResult(error: unknown, path: string): ProbeResult {
  const message = messageOf(error);
  if (/dubious ownership|safe\.directory/i.test(message)) return { kind: "error", message };
  if (/not a git repository/i.test(message)) return { kind: "not-repo", bare: false };
  const missing = (error instanceof GitError && error.code === GitErrorCode.NotFound) || /ENOENT|not found/i.test(message);
  if (error instanceof GitError && !error.timedOut && !missing) return { kind: "error", message };
  return { kind: "indeterminate", marker: markerAbove(path), why: missing ? IndeterminateWhy.NotFound : IndeterminateWhy.TimedOut };
}

export function probeGit(path: string, options: IProbeOptions = {}): ProbeResult {
  const run = options.runGit ?? defaultRunGit;
  const git = (args: readonly string[]): string => run(args, path, { timeoutMs: options.timeoutMs ?? 5_000 });
  const attempt = (args: readonly string[]): string | null => {
    try {
      return git(args);
    } catch {
      return null;
    }
  };
  try {
    const [inside, bare] = git(["rev-parse", "--is-inside-work-tree", "--is-bare-repository"]).split(/\r?\n/);
    if (inside !== "true") return { kind: "not-repo", bare: bare === "true" };
    const [root = "", common = "", gitDir = ""] = git(["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir", "--git-dir"]).split(/\r?\n/);
    const born = attempt(["rev-parse", "--verify", "-q", "HEAD"]) !== null;
    const branch = born ? attempt(["symbolic-ref", "--short", "-q", "HEAD"]) || null : null;
    const originHead = attempt(["symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD"]);
    let defaultBranch = originHead ? originHead.replace(/^origin\//, "") : null;
    if (defaultBranch === null) {
      const configured = attempt(["config", "--get", "init.defaultBranch"]);
      const candidates = [...(configured ? [configured] : []), "main", "master"];
      defaultBranch = candidates.find((name) => attempt(["rev-parse", "--verify", "-q", `refs/heads/${name}`]) !== null) ?? null;
    }
    return repoResult(common, gitDir, root, branch, defaultBranch);
  } catch (error) {
    return failureResult(error, path);
  }
}

/** `probeGit` with an awaited runner: the same answer, and the event loop is free while git runs. */
export async function probeGitAsync(path: string, options: IProbeAsyncOptions = {}): Promise<ProbeResult> {
  const run: GitRunnerLike = options.runGit ?? defaultRunGit;
  const git = async (args: readonly string[]): Promise<string> => await run(args, path, { timeoutMs: options.timeoutMs ?? 5_000 });
  const attempt = async (args: readonly string[]): Promise<string | null> => {
    try {
      return await git(args);
    } catch {
      return null;
    }
  };
  try {
    const [inside, bare] = (await git(["rev-parse", "--is-inside-work-tree", "--is-bare-repository"])).split(/\r?\n/);
    if (inside !== "true") return { kind: "not-repo", bare: bare === "true" };
    const [root = "", common = "", gitDir = ""] = (await git(["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir", "--git-dir"])).split(/\r?\n/);
    const born = (await attempt(["rev-parse", "--verify", "-q", "HEAD"])) !== null;
    const branch = born ? (await attempt(["symbolic-ref", "--short", "-q", "HEAD"])) || null : null;
    const originHead = await attempt(["symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD"]);
    let defaultBranch = originHead ? originHead.replace(/^origin\//, "") : null;
    if (defaultBranch === null) {
      const configured = await attempt(["config", "--get", "init.defaultBranch"]);
      const candidates = [...(configured ? [configured] : []), "main", "master"];
      for (const name of candidates) {
        if ((await attempt(["rev-parse", "--verify", "-q", `refs/heads/${name}`])) !== null) {
          defaultBranch = name;
          break;
        }
      }
    }
    return repoResult(common, gitDir, root, branch, defaultBranch);
  } catch (error) {
    return failureResult(error, path);
  }
}
