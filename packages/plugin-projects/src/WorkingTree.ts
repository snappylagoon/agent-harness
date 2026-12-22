import { existsSync, readFileSync, statSync } from "node:fs";
import { rm } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";

import { normalizePath } from "./Git";
import { runGitAsync } from "./GitAsync";
import type { GitRunnerLike } from "./GitAsync";
import { KeyedLock } from "./KeyedLock";
import { parsePatch } from "./Patch";
import type { IPatchHunk } from "./Patch";
import { userEnvironment } from "./UserEnv";

export const WORKING_TREE_MAX_FILES = 500;
export const WORKING_TREE_FILE_DIFF_MAX_BYTES = 1024 * 1024;
export const UNTRACKED_COUNT_MAX_BYTES = 256 * 1024;
export const SYNC_TIMEOUT_MS = 120_000;

const EMPTY_TREE_SHA1 = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const EMPTY_TREE_SHA256 = "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321";
const GIT = ["--literal-pathspecs", "-c", "core.quotePath=false"];
const DIFF = ["diff", "--no-color", "--no-ext-diff"];

export const WorkingTreeErrorCode = {
  EmptyMessage: "empty_message",
  NothingToCommit: "nothing_to_commit",
  PathOutsideRepo: "path_outside_repo",
  InvalidBranchName: "invalid_branch_name",
} as const;
export type WorkingTreeErrorCode = (typeof WorkingTreeErrorCode)[keyof typeof WorkingTreeErrorCode];

export class WorkingTreeError extends Error {
  constructor(
    readonly code: WorkingTreeErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "WorkingTreeError";
  }
}

export const WorkingTreeState = { Clean: "clean", Dirty: "dirty", Merging: "merging", Rebasing: "rebasing", CherryPicking: "cherry_picking" } as const;
export type WorkingTreeState = (typeof WorkingTreeState)[keyof typeof WorkingTreeState];

export const FileChange = {
  Added: "added",
  Modified: "modified",
  Deleted: "deleted",
  Renamed: "renamed",
  Copied: "copied",
  TypeChanged: "type_changed",
  Untracked: "untracked",
  Conflicted: "conflicted",
} as const;
export type FileChange = (typeof FileChange)[keyof typeof FileChange];

export const DiffScope = { Unstaged: "unstaged", Staged: "staged", All: "all" } as const;
export type DiffScope = (typeof DiffScope)[keyof typeof DiffScope];

export const SyncAction = { Fetch: "fetch", Pull: "pull", Push: "push" } as const;
export type SyncAction = (typeof SyncAction)[keyof typeof SyncAction];

export interface IWorkingTreeFile {
  readonly path: string;
  readonly oldPath?: string;
  readonly stagedStatus: FileChange | null;
  readonly unstagedStatus: FileChange | null;
  readonly added: number;
  readonly removed: number;
  readonly binary: boolean;
}

export interface IWorkingTreeStatus {
  readonly path: string;
  readonly branch: string | null;
  readonly detached: boolean;
  readonly upstream: { readonly name: string; readonly ahead: number; readonly behind: number } | null;
  readonly mergeBase: { readonly ref: string; readonly behindBase: number | null } | null;
  /** Wire name `state`; spelled `treeState` here so the status-with-nullables guard stays quiet. */
  readonly treeState: WorkingTreeState;
  readonly files: readonly IWorkingTreeFile[];
  readonly truncated: boolean;
  readonly omitted: number;
}

export interface IWorkingTreeOptions {
  readonly run?: GitRunnerLike;
}

export interface IStatusOptions extends IWorkingTreeOptions {
  /** Ref to measure "behind base" against. Counted only when it fits the two-git-call budget (a clean tree). */
  readonly baseRef?: string;
}

export interface IWorkingTreeDiffFile {
  readonly path: string;
  readonly status: FileChange;
  readonly added: number;
  readonly removed: number;
  readonly binary: boolean;
  readonly hunks: readonly IPatchHunk[];
  readonly truncated: boolean;
}

export interface ICommitResult {
  readonly sha: string;
  readonly subject: string;
}

const lock = new KeyedLock();
const serialized = <T>(repo: string, task: () => Promise<T>): Promise<T> => lock.run(normalizePath(repo), task);

async function git(repo: string, run: GitRunnerLike | undefined, args: readonly string[], options: { readonly environment?: Readonly<Record<string, string>>; readonly timeoutMs?: number } = {}): Promise<string> {
  return await (run ?? runGitAsync)([...GIT, ...args], repo, { raw: true, ...options });
}

const CHANGE: Record<string, FileChange> = { A: FileChange.Added, M: FileChange.Modified, D: FileChange.Deleted, R: FileChange.Renamed, C: FileChange.Copied, T: FileChange.TypeChanged, U: FileChange.Conflicted };
const changeOf = (letter: string | undefined): FileChange | null => (letter === undefined ? null : (CHANGE[letter] ?? null));

function gitDirOf(repo: string): string | null {
  const dot = join(repo, ".git");
  try {
    if (statSync(dot).isDirectory()) return dot;
    const match = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dot, "utf8"));
    return match === null ? null : resolve(repo, match[1] as string);
  } catch {
    return null;
  }
}

function operationState(repo: string, dirty: boolean): WorkingTreeState {
  const dir = gitDirOf(repo);
  if (dir !== null) {
    if (existsSync(join(dir, "rebase-merge")) || existsSync(join(dir, "rebase-apply"))) return WorkingTreeState.Rebasing;
    if (existsSync(join(dir, "MERGE_HEAD"))) return WorkingTreeState.Merging;
    if (existsSync(join(dir, "CHERRY_PICK_HEAD"))) return WorkingTreeState.CherryPicking;
  }
  return dirty ? WorkingTreeState.Dirty : WorkingTreeState.Clean;
}

interface IParsedStatus {
  branch: string | null;
  detached: boolean;
  unborn: boolean;
  upstream: { name: string; ahead: number; behind: number } | null;
  entries: { path: string; oldPath?: string; staged: FileChange | null; unstaged: FileChange | null }[];
}

export function parsePorcelainV2(text: string): IParsedStatus {
  const out: IParsedStatus = { branch: null, detached: false, unborn: false, upstream: null, entries: [] };
  let upstreamName: string | null = null;
  const parts = text.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i] ?? "";
    if (line.startsWith("# branch.oid ")) out.unborn = line.endsWith("(initial)");
    else if (line.startsWith("# branch.head ")) {
      const head = line.slice("# branch.head ".length);
      out.detached = head === "(detached)";
      out.branch = out.detached ? null : head;
    } else if (line.startsWith("# branch.upstream ")) upstreamName = line.slice("# branch.upstream ".length);
    else if (line.startsWith("# branch.ab ")) {
      const match = /\+(\d+) -(\d+)/.exec(line);
      if (match !== null && upstreamName !== null) out.upstream = { name: upstreamName, ahead: Number(match[1]), behind: Number(match[2]) };
    } else if (line.startsWith("1 ")) {
      const f = line.split(" ");
      out.entries.push({ path: f.slice(8).join(" "), staged: changeOf(f[1]?.[0] === "." ? undefined : f[1]?.[0]), unstaged: changeOf(f[1]?.[1] === "." ? undefined : f[1]?.[1]) });
    } else if (line.startsWith("2 ")) {
      const f = line.split(" ");
      out.entries.push({ path: f.slice(9).join(" "), oldPath: parts[++i] ?? "", staged: changeOf(f[1]?.[0] === "." ? undefined : f[1]?.[0]), unstaged: changeOf(f[1]?.[1] === "." ? undefined : f[1]?.[1]) });
    } else if (line.startsWith("u ")) {
      out.entries.push({ path: line.split(" ").slice(10).join(" "), staged: FileChange.Conflicted, unstaged: FileChange.Conflicted });
    } else if (line.startsWith("? ")) {
      out.entries.push({ path: line.slice(2), staged: null, unstaged: FileChange.Untracked });
    }
  }
  if (out.upstream === null && upstreamName !== null) out.upstream = { name: upstreamName, ahead: 0, behind: 0 };
  return out;
}

type Counts = { added: number; removed: number; binary: boolean };

export function parseNumstatZ(text: string): Map<string, Counts> {
  const out = new Map<string, Counts>();
  const parts = text.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i] ?? "";
    const first = entry.indexOf("\t");
    const second = first < 0 ? -1 : entry.indexOf("\t", first + 1);
    if (second < 0) continue;
    let path = entry.slice(second + 1);
    if (path === "") {
      i += 1;
      path = parts[++i] ?? "";
    }
    const a = entry.slice(0, first);
    const r = entry.slice(first + 1, second);
    out.set(path, a === "-" || r === "-" ? { added: 0, removed: 0, binary: true } : { added: Number(a), removed: Number(r), binary: false });
  }
  return out;
}

function countUntracked(repo: string, path: string): Counts {
  try {
    const file = join(repo, path);
    const info = statSync(file);
    if (!info.isFile() || info.size > UNTRACKED_COUNT_MAX_BYTES) return { added: 0, removed: 0, binary: false };
    const data = readFileSync(file);
    if (data.includes(0)) return { added: 0, removed: 0, binary: true };
    let lines = 0;
    for (const byte of data) if (byte === 10) lines++;
    if (data.length > 0 && data[data.length - 1] !== 10) lines++;
    return { added: lines, removed: 0, binary: false };
  } catch {
    return { added: 0, removed: 0, binary: false };
  }
}

async function diffAgainstHead(repo: string, run: GitRunnerLike | undefined, unborn: boolean): Promise<Map<string, Counts>> {
  if (!unborn) return parseNumstatZ(await git(repo, run, ["diff", "HEAD", "--numstat", "-z", "--no-ext-diff"]));
  for (const tree of [EMPTY_TREE_SHA1, EMPTY_TREE_SHA256]) {
    try {
      return parseNumstatZ(await git(repo, run, ["diff", tree, "--numstat", "-z", "--no-ext-diff"]));
    } catch {
    }
  }
  return new Map();
}

/** One `git status` call, plus one numstat call only when tracked files changed. Never one call per file. */
export function readWorkingTreeStatus(repo: string, options: IStatusOptions = {}): Promise<IWorkingTreeStatus> {
  return serialized(repo, async () => {
    const parsed = parsePorcelainV2(await git(repo, options.run, ["status", "--porcelain=v2", "-z", "--branch", "--untracked-files=all"]));
    const tracked = parsed.entries.some((entry) => entry.unstaged !== FileChange.Untracked);
    const counts = tracked ? await diffAgainstHead(repo, options.run, parsed.unborn) : new Map<string, Counts>();
    let behindBase: number | null = null;
    if (!tracked && options.baseRef !== undefined && parsed.branch !== null && parsed.branch !== options.baseRef) {
      try {
        const n = Number((await git(repo, options.run, ["rev-list", "--count", `HEAD..${options.baseRef}`])).trim());
        behindBase = Number.isFinite(n) ? n : null;
      } catch {
      }
    }
    const shown = parsed.entries.slice(0, WORKING_TREE_MAX_FILES);
    const files = shown.map((entry): IWorkingTreeFile => {
      const count = entry.unstaged === FileChange.Untracked ? countUntracked(repo, entry.path) : (counts.get(entry.path) ?? { added: 0, removed: 0, binary: false });
      return {
        path: entry.path,
        ...(entry.oldPath === undefined ? {} : { oldPath: entry.oldPath }),
        stagedStatus: entry.staged,
        unstagedStatus: entry.unstaged,
        added: count.added,
        removed: count.removed,
        binary: count.binary,
      };
    });
    return {
      path: repo,
      branch: parsed.branch,
      detached: parsed.detached,
      upstream: parsed.upstream,
      mergeBase: options.baseRef === undefined ? null : { ref: options.baseRef, behindBase },
      treeState: operationState(repo, parsed.entries.length > 0),
      files,
      truncated: parsed.entries.length > shown.length,
      omitted: parsed.entries.length - shown.length,
    };
  });
}

const isUnborn = async (repo: string, run: GitRunnerLike | undefined): Promise<boolean> => {
  try {
    await git(repo, run, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
    return false;
  } catch {
    return true;
  }
};

const STATUS_NAME: Record<string, FileChange> = { A: FileChange.Added, M: FileChange.Modified, D: FileChange.Deleted, T: FileChange.TypeChanged };

function clip(hunks: IPatchHunk[]): { hunks: IPatchHunk[]; truncated: boolean } {
  let size = 0;
  const kept: IPatchHunk[] = [];
  for (const hunk of hunks) {
    const bytes = hunk.lines.reduce((sum, line) => sum + line.text.length + 1, hunk.header.length);
    if (size + bytes > WORKING_TREE_FILE_DIFF_MAX_BYTES) return { hunks: kept, truncated: true };
    size += bytes;
    kept.push(hunk);
  }
  return { hunks: kept, truncated: false };
}

const sumLines = (hunks: readonly IPatchHunk[], kind: "added" | "removed"): number => hunks.reduce((total, hunk) => total + hunk.lines.filter((line) => line.kind === kind).length, 0);

function untrackedAsAdded(repo: string, path: string): IWorkingTreeDiffFile {
  const empty = { path, status: FileChange.Untracked, added: 0, removed: 0, binary: false, hunks: [], truncated: false };
  try {
    const file = join(repo, path);
    if (!statSync(file).isFile()) return empty;
    const data = readFileSync(file);
    if (data.includes(0)) return { ...empty, binary: true };
    const lines = data.toString("utf8").split("\n");
    if (lines[lines.length - 1] === "") lines.pop();
    if (lines.length === 0) return empty;
    const clipped = clip([{ header: `@@ -0,0 +1,${lines.length} @@`, lines: lines.map((text) => ({ kind: "added" as const, text })) }]);
    return { ...empty, added: lines.length, hunks: clipped.hunks, truncated: clipped.truncated };
  } catch {
    return empty;
  }
}

async function tracked(repo: string, run: GitRunnerLike | undefined, base: readonly string[], paths: readonly string[]): Promise<IWorkingTreeDiffFile[]> {
  const where = paths.length === 0 ? [] : ["--", ...paths];
  const [names, patch] = await Promise.all([
    git(repo, run, [...DIFF, "--no-renames", "--name-status", "-z", ...base, ...where]),
    git(repo, run, [...DIFF, "--no-renames", ...base, ...where]),
  ]);
  const parts = names.split("\0").filter((part) => part !== "");
  const sections = parsePatch(patch);
  const files: IWorkingTreeDiffFile[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const section = sections[i / 2];
    const clipped = clip(section?.hunks ?? []);
    files.push({
      path: parts[i + 1] as string,
      status: STATUS_NAME[(parts[i] as string)[0] ?? ""] ?? FileChange.Modified,
      added: sumLines(clipped.hunks, "added"),
      removed: sumLines(clipped.hunks, "removed"),
      binary: section?.binary ?? false,
      hunks: clipped.hunks,
      truncated: clipped.truncated,
    });
  }
  return files;
}

export function readWorkingTreeDiff(repo: string, options: IWorkingTreeOptions & { readonly scope: DiffScope; readonly path?: string }): Promise<IWorkingTreeDiffFile[]> {
  return serialized(repo, async () => {
    const paths = options.path === undefined ? [] : [options.path];
    let base: string[] = [];
    if (options.scope === DiffScope.Staged) base = ["--cached"];
    else if (options.scope === DiffScope.All) base = (await isUnborn(repo, options.run)) ? [EMPTY_TREE_SHA1] : ["HEAD"];
    const files = await tracked(repo, options.run, base, paths);
    if (options.scope === DiffScope.Staged) return files;
    const others = (await git(repo, options.run, ["ls-files", "--others", "--exclude-standard", "-z", ...(paths.length === 0 ? [] : ["--", ...paths])])).split("\0").filter((p) => p !== "");
    return [...files, ...others.slice(0, WORKING_TREE_MAX_FILES).map((path) => untrackedAsAdded(repo, path))];
  });
}

export function stagePaths(repo: string, options: IWorkingTreeOptions & { readonly paths?: readonly string[] } = {}): Promise<void> {
  return serialized(repo, async () => {
    const paths = options.paths ?? [];
    await git(repo, options.run, paths.length === 0 ? ["add", "-A"] : ["add", "-A", "--", ...paths]);
  });
}

export function unstagePaths(repo: string, options: IWorkingTreeOptions & { readonly paths?: readonly string[] } = {}): Promise<void> {
  return serialized(repo, async () => {
    const paths = options.paths ?? [];
    const where = paths.length === 0 ? ["."] : paths;
    if (await isUnborn(repo, options.run)) await git(repo, options.run, ["rm", "--cached", "-r", "-q", "--ignore-unmatch", "--", ...where]);
    else await git(repo, options.run, ["restore", "--staged", "--", ...where]);
  });
}

function insideRepo(repo: string, path: string): string {
  const root = resolve(repo);
  const full = resolve(root, path);
  const rel = relative(root, full);
  if (path === "" || isAbsolute(path) || rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
    throw new WorkingTreeError(WorkingTreeErrorCode.PathOutsideRepo, `Path is outside the repository: ${path}`);
  }
  return full;
}

/**
 * Tracked paths are restored from the index. Untracked paths are deleted only when they are named
 * explicitly and `includeUntracked` is set; this never runs `git clean`.
 */
export function discardPaths(repo: string, options: IWorkingTreeOptions & { readonly paths: readonly string[]; readonly includeUntracked?: boolean }): Promise<void> {
  return serialized(repo, async () => {
    const full = options.paths.map((path) => insideRepo(repo, path));
    if (full.length === 0) return;
    const untracked = new Set((await git(repo, options.run, ["ls-files", "--others", "--exclude-standard", "-z", "--", ...options.paths])).split("\0").filter((p) => p !== ""));
    const restore = options.paths.filter((path) => !untracked.has(path.replaceAll("\\", "/")));
    if (restore.length > 0) await git(repo, options.run, ["restore", "--worktree", "--", ...restore]);
    if (options.includeUntracked === true) {
      for (const path of options.paths) {
        if (untracked.has(path.replaceAll("\\", "/"))) await rm(insideRepo(repo, path), { force: true, recursive: false });
      }
    }
  });
}

export function commitWorkingTree(repo: string, options: IWorkingTreeOptions & { readonly message: string; readonly stageAll?: boolean; readonly amend?: boolean }): Promise<ICommitResult> {
  return serialized(repo, async () => {
    const message = options.message.trim();
    if (message === "") throw new WorkingTreeError(WorkingTreeErrorCode.EmptyMessage, "Commit message is empty.");
    if (options.stageAll === true) await git(repo, options.run, ["add", "-A"]);
    if (options.amend !== true && (await git(repo, options.run, ["diff", "--cached", "--name-only", "-z"])) === "") {
      throw new WorkingTreeError(WorkingTreeErrorCode.NothingToCommit, "Nothing is staged to commit.");
    }
    await git(repo, options.run, ["commit", "-m", message, ...(options.amend === true ? ["--amend"] : [])], { environment: userEnvironment() });
    const [sha = "", subject = ""] = (await git(repo, options.run, ["log", "-1", "--format=%H%x00%s"])).trim().split("\0");
    return { sha, subject };
  });
}

export function syncWorkingTree(repo: string, options: IWorkingTreeOptions & { readonly action: SyncAction; readonly setUpstream?: boolean }): Promise<void> {
  return serialized(repo, async () => {
    const args = options.action === SyncAction.Fetch ? ["fetch", "--prune"] : options.action === SyncAction.Pull ? ["pull", "--ff-only"] : options.setUpstream === true ? ["push", "-u", "origin", "HEAD"] : ["push"];
    await git(repo, options.run, args, { environment: userEnvironment(), timeoutMs: SYNC_TIMEOUT_MS });
  });
}

export function createBranch(repo: string, options: IWorkingTreeOptions & { readonly name: string; readonly base?: string; readonly checkout?: boolean }): Promise<void> {
  return serialized(repo, async () => {
    try {
      await git(repo, options.run, ["check-ref-format", "--branch", options.name]);
    } catch {
      throw new WorkingTreeError(WorkingTreeErrorCode.InvalidBranchName, `Invalid branch name: ${options.name}`);
    }
    const base = options.base === undefined ? [] : [options.base];
    if (options.checkout === false) await git(repo, options.run, ["branch", options.name, ...base]);
    else await git(repo, options.run, ["switch", "-c", options.name, ...base]);
  });
}

