import type { GitRunnerLike } from "@agent-harness/plugin-projects";
import { StatusFreshness } from "@agent-harness/protocol";
import type { TaskFolderPhase } from "@agent-harness/protocol";

export { StatusFreshness };

export interface TaskFolderRepoStatus {
  readonly repo: string;
  readonly branch: string | null;
  readonly headId: string | null;
  readonly dirtyCount: number;
  readonly ahead: number | null;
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

export const INDEX_LOCK_BACKOFF_MS = [50, 100, 200] as const;

export interface IReadRepoStatusOptions {
  readonly sleep: (ms: number) => Promise<void>;
  readonly cached?: TaskFolderRepoStatus;
}

export interface IRepoRead {
  readonly status: TaskFolderRepoStatus;
  readonly freshness: StatusFreshness;
}

const isIndexLock = (error: unknown): boolean => error instanceof Error && /index\.lock/.test(error.message);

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

export function parseLeftRight(output: string): { ahead: number; behind: number } | null {
  const [left, right] = output.trim().split(/\s+/).map(Number);
  if (left === undefined || right === undefined || !Number.isInteger(left) || !Number.isInteger(right)) return null;
  return { behind: left, ahead: right };
}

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

export async function resolveGitDirs(repoPath: string, git: GitRunnerLike): Promise<{ gitDir: string; commonDir: string }> {
  const [gitDir, common] = await Promise.all([
    Promise.resolve(git(["rev-parse", "--absolute-git-dir"], repoPath)),
    Promise.resolve(git(["rev-parse", "--path-format=absolute", "--git-common-dir"], repoPath)),
  ]);
  return { gitDir, commonDir: common || gitDir };
}

export const same = (a: TaskFolderRepoStatus, b: TaskFolderRepoStatus): boolean =>
  a.repo === b.repo && a.branch === b.branch && a.headId === b.headId && a.dirtyCount === b.dirtyCount && a.ahead === b.ahead && a.behind === b.behind && a.base === b.base;

export function statusChanged(previous: TaskFolderStatus | null, next: TaskFolderStatus): boolean {
  if (previous === null) return true;
  if (previous.phase !== next.phase || previous.repos.length !== next.repos.length) return true;
  return next.repos.some((repo, at) => {
    const before = previous.repos[at];
    return before === undefined || !same(before, repo);
  });
}
