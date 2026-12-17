import { runGitAsync, type GitRunnerLike } from "./GitAsync";
import { BaseMissingError, resolveRefAsync } from "./WorktreeBase";

/** At most this many files are listed; the rest is counted in `omitted`. */
export const BRANCH_DIFF_MAX_FILES = 500;
/** The patch of one file is cut at a line boundary beyond this many bytes. */
export const BRANCH_DIFF_MAX_BYTES = 1024 * 1024;
/** A safe size for the paths of one git command line (the Windows limit is about 32k characters). */
export const PATHSPEC_BATCH_CHARS = 24_000;

export type BranchFileStatus = "added" | "modified" | "deleted" | "other";

/** Added and removed lines; both null for a binary file. */
export type BranchLineCounts = { readonly added: number; readonly removed: number } | { readonly added: null; readonly removed: null };

export type IBranchDiffFile = { readonly path: string; readonly status: BranchFileStatus } & BranchLineCounts;

export interface IBranchDiff {
  /** The recorded base ref (or the fallback) the diff starts from. */
  readonly base: string;
  readonly files: readonly IBranchDiffFile[];
  /** True when the list was cut at the cap: `omitted` files are not listed. */
  readonly truncated: boolean;
  readonly omitted: number;
}

export interface IBranchFilePatch {
  readonly patch: string;
  readonly truncated: boolean;
}

interface IBranchOptions {
  /** The checkout root of the repo (or its worktree). */
  readonly repo: string;
  /** The branch to compare; HEAD when missing. */
  readonly branch?: string;
  /** The default branch: the base when no base is recorded for the branch or it does not resolve. */
  readonly defaultBranch?: string | null;
  readonly run?: GitRunnerLike;
}

const STATUS: Record<string, BranchFileStatus> = { A: "added", M: "modified", D: "deleted" };
const GIT = ["--literal-pathspecs", "-c", "core.quotePath=false"];
const DIFF = ["diff", "--no-renames", "--no-color", "--no-ext-diff"];

/** Parses `git diff --numstat -z --no-renames`: entries `added<TAB>removed<TAB>path`, NUL separated. `-` counts mean binary (null). */
export function parseNumstat(text: string): ({ path: string } & BranchLineCounts)[] {
  const out: ({ path: string } & BranchLineCounts)[] = [];
  for (const entry of text.split("\0")) {
    const first = entry.indexOf("\t");
    const second = first < 0 ? -1 : entry.indexOf("\t", first + 1);
    if (second < 0) continue;
    const path = entry.slice(second + 1);
    if (path === "") continue;
    const count = (raw: string): number | null => (raw === "-" || !/^\d+$/.test(raw) ? null : Number(raw));
    const added = count(entry.slice(0, first));
    const removed = count(entry.slice(first + 1, second));
    out.push(added === null || removed === null ? { path, added: null, removed: null } : { path, added, removed });
  }
  return out;
}

/** Parses `git diff --name-status -z --no-renames`: pairs of status and path. */
export function parseNameStatus(text: string): Map<string, BranchFileStatus> {
  const parts = text.split("\0").filter((part) => part !== "");
  const out = new Map<string, BranchFileStatus>();
  for (let i = 0; i + 1 < parts.length; i += 2) out.set(parts[i + 1] ?? "", STATUS[(parts[i] ?? "")[0] ?? ""] ?? "other");
  return out;
}

/**
 * Splits paths into batches so each command line stays short. A path counts with its quotes and one space.
 * Order is kept, a path is never split, and one oversized path gets its own batch.
 */
export function batchPathspecs(paths: readonly string[], maxChars: number = PATHSPEC_BATCH_CHARS): string[][] {
  const batches: string[][] = [];
  let current: string[] = [];
  let size = 0;
  for (const path of paths) {
    const cost = path.length + 3;
    if (current.length > 0 && size + cost > maxChars) {
      batches.push(current);
      current = [];
      size = 0;
    }
    current.push(path);
    size += cost;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

async function tryGit(run: GitRunnerLike, args: readonly string[], repo: string): Promise<string | null> {
  try {
    return (await run(args, repo)).trim();
  } catch {
    return null;
  }
}

/** The ref the branch started from: `branch.<name>.base`, then the default branch. Throws `BaseMissingError` when none resolves. */
export async function resolveBranchBase(options: IBranchOptions & { readonly base?: string }): Promise<{ readonly ref: string; readonly commit: string }> {
  const run = options.run ?? runGitAsync;
  const { repo } = options;
  const branch = options.branch ?? await tryGit(run, ["symbolic-ref", "--short", "-q", "HEAD"], repo);
  const recorded = options.base ?? (branch === null || branch === "" ? null : await tryGit(run, ["config", "--get", `branch.${branch}.base`], repo));
  const targets = [recorded, options.defaultBranch ?? null].filter((ref): ref is string => ref !== null && ref !== "");
  for (const ref of targets) {
    const commit = await resolveRefAsync(repo, ref, run);
    if (commit !== null) return { ref, commit };
  }
  throw new BaseMissingError(targets[0] ?? "HEAD");
}

async function mergeBaseOf(options: IBranchOptions & { readonly base?: string }): Promise<{ ref: string; mergeBase: string; tip: string }> {
  const run = options.run ?? runGitAsync;
  const { ref, commit } = await resolveBranchBase(options);
  const tip = options.branch === undefined ? "HEAD" : `refs/heads/${options.branch}`;
  const mergeBase = await tryGit(run, ["merge-base", commit, tip], options.repo);
  if (mergeBase === null || mergeBase === "") throw new BaseMissingError(ref);
  return { ref, mergeBase, tip };
}

/** The files the branch changed since its base: from the merge-base of the base and the branch tip. The list is capped. */
export async function branchDiff(
  options: IBranchOptions & { readonly paths?: readonly string[]; readonly maxFiles?: number },
): Promise<IBranchDiff> {
  const run = options.run ?? runGitAsync;
  const { ref, mergeBase, tip } = await mergeBaseOf(options);
  const batches = options.paths === undefined ? [[]] : batchPathspecs(options.paths);
  const files: IBranchDiffFile[] = [];
  for (const batch of batches) {
    const range = [mergeBase, tip, "--", ...batch];
    const [names, numbers] = await Promise.all([
      Promise.resolve(run([...GIT, ...DIFF, "--name-status", "-z", ...range], options.repo)),
      Promise.resolve(run([...GIT, ...DIFF, "--numstat", "-z", ...range], options.repo)),
    ]);
    const statuses = parseNameStatus(names);
    for (const row of parseNumstat(numbers)) {
      files.push({ ...row, status: statuses.get(row.path) ?? "other" });
    }
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const max = options.maxFiles ?? BRANCH_DIFF_MAX_FILES;
  if (files.length <= max) return { base: ref, files, truncated: false, omitted: 0 };
  return { base: ref, files: files.slice(0, max), truncated: true, omitted: files.length - max };
}

/** The unified patch of one file against the merge-base. A patch beyond `maxBytes` is cut at a line boundary. */
export async function branchFileDiff(options: IBranchOptions & { readonly path: string; readonly base?: string; readonly maxBytes?: number }): Promise<IBranchFilePatch> {
  const run = options.run ?? runGitAsync;
  const { mergeBase, tip } = await mergeBaseOf(options);
  const text = await run([...GIT, ...DIFF, mergeBase, tip, "--", options.path], options.repo);
  const max = options.maxBytes ?? BRANCH_DIFF_MAX_BYTES;
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= max) return { patch: text, truncated: false };
  const head = new TextDecoder().decode(bytes.subarray(0, max));
  const cut = head.lastIndexOf("\n");
  return { patch: cut < 0 ? "" : head.slice(0, cut + 1), truncated: true };
}
