import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import type { Dirent } from "node:fs";
import { homedir } from "node:os";
import { join, posix, win32 } from "node:path";

import { runGitAsync } from "./GitAsync";
import type { GitRunnerLike } from "./GitAsync";
import { sanitizeBranchName } from "./Worktrees";

export const ProtectedPathReason = {
  RepoPath: "repo_path",
  DriveRoot: "drive_root",
  ParentOfRepo: "parent_of_repo",
  Home: "home",
  ContainsWorktree: "contains_worktree",
} as const;
export type ProtectedPathReason = (typeof ProtectedPathReason)[keyof typeof ProtectedPathReason];

export type ProtectedPathContext = {
  readonly repoPaths: readonly string[];
  readonly home?: string;
  readonly otherWorktrees: readonly string[];
  readonly platform?: NodeJS.Platform;
};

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
  readonly git?: GitRunnerLike;
  readonly deadlineMs?: number;
  readonly now?: () => number;
  readonly skipDirs?: readonly string[];
};

export type AtRiskResult = { readonly files: string[]; readonly complete: boolean };

function hashOf(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export async function atRiskFiles(worktreePath: string, mainCheckoutPath: string, options: AtRiskOptions = {}): Promise<AtRiskResult> {
  const git = options.git ?? runGitAsync;
  const now = options.now ?? (() => Date.now());
  const skip = new Set(options.skipDirs ?? ["node_modules", "dist", "target"]);
  const stopAt = now() + (options.deadlineMs ?? DEFAULT_DEADLINE_MS);
  const listed = await git(["-c", "core.quotepath=false", "ls-files", "--others", "--ignored", "--exclude-standard", "--directory"], worktreePath);
  const names: string[] = [];
  const pending: string[] = [];
  const keep = (entry: string): void => {
    if (entry.endsWith("/")) pending.push(entry.slice(0, -1));
    else names.push(entry);
  };
  for (const line of listed.split("\n")) {
    const entry = line.trim();
    if (entry !== "" && !entry.split("/").some((part) => skip.has(part))) keep(entry);
  }
  // A collapsed entry is a folder that is wholly ignored: read it from disk, never descending into a skipped folder.
  let walked = true;
  for (let dir = pending.shift(); dir !== undefined; dir = pending.shift()) {
    if (now() >= stopAt) {
      walked = false;
      break;
    }
    let children: Dirent[];
    try {
      children = readdirSync(join(worktreePath, dir), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const child of children) {
      if (child.isSymbolicLink() || skip.has(child.name)) continue;
      if (child.isDirectory()) pending.push(`${dir}/${child.name}`);
      else if (child.isFile()) names.push(`${dir}/${child.name}`);
    }
  }
  names.sort();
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
  return { files, complete: walked };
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

export async function preserveDetachedHead(repoPath: string, worktreePath: string, name: string, git: GitRunnerLike = runGitAsync): Promise<string | null> {
  if ((await git(["rev-parse", "--abbrev-ref", "HEAD"], worktreePath)) !== "HEAD") return null;
  const commit = await git(["rev-parse", "HEAD"], worktreePath);
  const base = `preserved/${sanitizeBranchName(name)}`;
  const taken = new Set((await git(["branch", "--list", "--format=%(refname:short)", `${base}*`], repoPath)).split("\n").map((l) => l.trim()));
  let branch = base;
  for (let n = 2; taken.has(branch); n += 1) branch = `${base}-${n}`;
  await git(["branch", branch, commit], repoPath);
  return branch;
}
