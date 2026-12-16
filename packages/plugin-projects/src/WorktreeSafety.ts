import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, posix, win32 } from "node:path";

import { runGit } from "./Git";
import type { GitRunner } from "./Git";
import { sanitizeBranchName } from "./Worktrees";

/** Why a folder must never be removed as a worktree. */
export const ProtectedPathReason = {
  RepoPath: "repo_path",
  DriveRoot: "drive_root",
  ParentOfRepo: "parent_of_repo",
  Home: "home",
  ContainsWorktree: "contains_worktree",
} as const;
export type ProtectedPathReason = (typeof ProtectedPathReason)[keyof typeof ProtectedPathReason];

export type ProtectedPathContext = {
  /** The repo folders (the main checkouts). */
  readonly repoPaths: readonly string[];
  readonly home?: string;
  /** The other worktree folders; the target itself may be in the list. */
  readonly otherWorktrees: readonly string[];
  readonly platform?: NodeJS.Platform;
};

/** A resolved path without trailing separators; lower case on Windows. Uses the path rules of `platform`, not of the host. */
function canonical(path: string, platform: NodeJS.Platform): string {
  const rules = platform === "win32" ? win32 : posix;
  let out = rules.resolve(path);
  const root = rules.parse(out).root;
  while (out.length > root.length && /[\\/]$/.test(out)) out = out.slice(0, -1);
  return platform === "win32" ? out.toLowerCase() : out;
}

function isInside(child: string, parent: string, separator: string): boolean {
  const prefix = parent.endsWith(separator) ? parent : parent + separator;
  return child !== parent && child.startsWith(prefix);
}

/** Returns why `target` must not be removed, or null when it may be. */
export function protectedPathReason(target: string, context: ProtectedPathContext): ProtectedPathReason | null {
  const platform = context.platform ?? process.platform;
  const separator = platform === "win32" ? "\\" : "/";
  const at = canonical(target, platform);
  const repos = context.repoPaths.map((p) => canonical(p, platform));
  if (repos.includes(at)) return ProtectedPathReason.RepoPath;
  const root = platform === "win32" ? (/^[a-z]:/.exec(at)?.[0] ?? "") + "\\" : "/";
  if (at === root || at === root.slice(0, -1) || at === "") return ProtectedPathReason.DriveRoot;
  if (repos.some((repo) => isInside(repo, at, separator))) return ProtectedPathReason.ParentOfRepo;
  if (at === canonical(context.home ?? homedir(), platform)) return ProtectedPathReason.Home;
  if (context.otherWorktrees.some((other) => isInside(canonical(other, platform), at, separator))) return ProtectedPathReason.ContainsWorktree;
  return null;
}

export const AT_RISK_LIMIT = 200;
const DEFAULT_DEADLINE_MS = 8000;

export type AtRiskOptions = {
  readonly git?: GitRunner;
  readonly deadlineMs?: number;
  readonly now?: () => number;
  readonly skipDirs?: readonly string[];
};

export type AtRiskResult = { readonly files: string[]; readonly complete: boolean };

function hashOf(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** Lists the gitignored files of a worktree that the main checkout does not hold as an identical copy. */
export function atRiskFiles(worktreePath: string, mainCheckoutPath: string, options: AtRiskOptions = {}): AtRiskResult {
  const git = options.git ?? runGit;
  const now = options.now ?? (() => Date.now());
  const skip = new Set(options.skipDirs ?? ["node_modules", "dist", "target"]);
  const stopAt = now() + (options.deadlineMs ?? DEFAULT_DEADLINE_MS);
  const listed = git(["-c", "core.quotepath=false", "ls-files", "--others", "--ignored", "--exclude-standard"], worktreePath);
  const names = listed.split("\n").map((line) => line.trim()).filter((line) => line !== "").sort();
  const files: string[] = [];
  for (const name of names) {
    if (now() >= stopAt) return { files, complete: false };
    if (name.split("/").some((part) => skip.has(part))) continue;
    const mine = join(worktreePath, name);
    let size: number;
    try {
      const stat = lstatSync(mine);
      if (!stat.isFile()) continue;
      size = stat.size;
    } catch {
      continue;
    }
    if (!sameCopy(mine, size, join(mainCheckoutPath, name))) {
      files.push(name);
      if (files.length >= AT_RISK_LIMIT) return { files, complete: true };
    }
  }
  return { files, complete: true };
}

function sameCopy(mine: string, size: number, theirs: string): boolean {
  try {
    const stat = lstatSync(theirs);
    if (!stat.isFile() || stat.size !== size) return false;
    return hashOf(mine) === hashOf(theirs);
  } catch {
    return false;
  }
}

/** When the worktree HEAD is detached, keeps its commit on a new branch `preserved/<name>` and returns the branch name; otherwise null. */
export function preserveDetachedHead(repoPath: string, worktreePath: string, name: string, git: GitRunner = runGit): string | null {
  if (git(["rev-parse", "--abbrev-ref", "HEAD"], worktreePath) !== "HEAD") return null;
  const commit = git(["rev-parse", "HEAD"], worktreePath);
  const base = `preserved/${sanitizeBranchName(name)}`;
  const taken = new Set(git(["branch", "--list", "--format=%(refname:short)", `${base}*`], repoPath).split("\n").map((l) => l.trim()));
  let branch = base;
  for (let n = 2; taken.has(branch); n += 1) branch = `${base}-${n}`;
  git(["branch", branch, commit], repoPath);
  return branch;
}
