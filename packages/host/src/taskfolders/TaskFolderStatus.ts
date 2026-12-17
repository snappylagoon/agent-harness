import type { GitRunnerLike } from "@agent-harness/plugin-projects";
import { StatusFreshness } from "@agent-harness/protocol";
import type { TaskFolderPhase } from "@agent-harness/protocol";

export { StatusFreshness };

/** The state of one repo in a task folder. `null` means "not known" (detached HEAD, no base recorded, base missing, unborn branch). */
export interface TaskFolderRepoStatus {
  readonly repo: string;
  readonly branch: string | null;
  readonly headId: string | null;
  /** Entries of `git status --porcelain`, untracked files included. */
  readonly dirtyCount: number;
  /** Commits on HEAD that the base lacks. Local only. */
  readonly ahead: number | null;
  /** Commits on the base that HEAD lacks. Local only. */
  readonly behind: number | null;
  readonly base: string | null;
}

export interface TaskFolderStatus {
  readonly projectId: string;
  readonly name: string;
  readonly phase: TaskFolderPhase;
  readonly repos: readonly TaskFolderRepoStatus[];
  readonly freshness: StatusFreshness;
}

/** Back-off between tries when git reports a busy index: 3 retries after the first try. */
export const INDEX_LOCK_BACKOFF_MS = [50, 100, 200] as const;

export interface IReadRepoStatusOptions {
  /** Waits `ms`. Injected so tests never sleep. */
  readonly sleep: (ms: number) => Promise<void>;
  /** The last known value of this repo: returned (freshness cached) when git stays busy. */
  readonly cached?: TaskFolderRepoStatus;
}

export interface IRepoRead {
  readonly status: TaskFolderRepoStatus;
  readonly freshness: StatusFreshness;
}

const isIndexLock = (error: unknown): boolean => error instanceof Error && /index\.lock/.test(error.message);

/** Counts the entries of `status --porcelain=v1 -z` output. A rename or copy entry carries its old path as one more field. */
export function countPorcelain(output: string): number {
  const fields = output.split("\0").filter((field) => field !== "");
  let count = 0;
  for (let at = 0; at < fields.length; at++) {
    count++;
    const code = fields[at]?.[0];
    if (code === "R" || code === "C") at++;
  }
  return count;
}

/** `rev-list --left-right --count base...HEAD` prints "<only in base>\t<only in HEAD>": behind, then ahead. */
export function parseLeftRight(output: string): { ahead: number; behind: number } | null {
  const [left, right] = output.trim().split(/\s+/).map(Number);
  if (left === undefined || right === undefined || !Number.isInteger(left) || !Number.isInteger(right)) return null;
  return { behind: left, ahead: right };
}

/** One read of a repo. A busy index throws (the caller retries); any other git failure is `null` for that field. The independent calls run together (the git limiter bounds them). */
async function readOnce(repoPath: string, git: GitRunnerLike): Promise<TaskFolderRepoStatus> {
  const field = async (args: readonly string[]): Promise<string | null> => {
    try {
      return (await git(args, repoPath)) || null;
    } catch (error) {
      if (isIndexLock(error)) throw error;
      return null;
    }
  };
  const [headId, branch, porcelain] = await Promise.all([
    field(["rev-parse", "HEAD"]),
    field(["symbolic-ref", "--short", "-q", "HEAD"]),
    Promise.resolve(git(["--no-optional-locks", "status", "--porcelain=v1", "-z"], repoPath)),
  ]);
  const base = branch === null ? null : await field(["config", "--get", `branch.${branch}.base`]);
  const counts = base === null ? null : await field(["rev-list", "--left-right", "--count", `${base}...HEAD`]);
  const parsed = counts === null ? null : parseLeftRight(counts);
  return {
    repo: repoPath,
    branch,
    headId,
    dirtyCount: countPorcelain(porcelain),
    ahead: parsed?.ahead ?? null,
    behind: parsed?.behind ?? null,
    base,
  };
}

/**
 * Reads the status of one repo with the injected git. When git reports an index.lock error it retries after 50, 100 and 200 ms.
 * Then it returns `options.cached` with freshness cached, or throws when there is no cached value.
 */
export async function readRepoStatus(repoPath: string, git: GitRunnerLike, options: IReadRepoStatusOptions): Promise<IRepoRead> {
  for (let retry = 0; ; retry++) {
    try {
      return { status: await readOnce(repoPath, git), freshness: StatusFreshness.Live };
    } catch (error) {
      if (!isIndexLock(error)) throw error;
      const wait = INDEX_LOCK_BACKOFF_MS[retry];
      if (wait === undefined) {
        if (options.cached === undefined) throw error;
        return { status: options.cached, freshness: StatusFreshness.Cached };
      }
      await options.sleep(wait);
    }
  }
}

/** The git directory of a repo or linked worktree, and the common directory that holds the branch refs. */
export async function resolveGitDirs(repoPath: string, git: GitRunnerLike): Promise<{ gitDir: string; commonDir: string }> {
  const [gitDir, common] = await Promise.all([
    Promise.resolve(git(["rev-parse", "--absolute-git-dir"], repoPath)),
    Promise.resolve(git(["rev-parse", "--path-format=absolute", "--git-common-dir"], repoPath)),
  ]);
  return { gitDir, commonDir: common || gitDir };
}

const same = (a: TaskFolderRepoStatus, b: TaskFolderRepoStatus): boolean =>
  a.repo === b.repo && a.branch === b.branch && a.headId === b.headId && a.dirtyCount === b.dirtyCount && a.ahead === b.ahead && a.behind === b.behind && a.base === b.base;

/** True when two snapshots differ in phase or in any repo's branch, head, dirty count, ahead, behind or base. Freshness does not count. */
export function statusChanged(previous: TaskFolderStatus | null, next: TaskFolderStatus): boolean {
  if (previous === null) return true;
  if (previous.phase !== next.phase || previous.repos.length !== next.repos.length) return true;
  return next.repos.some((repo, at) => {
    const before = previous.repos[at];
    return before === undefined || !same(before, repo);
  });
}
