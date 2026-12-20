import type { GitRunner } from "./Git";
import type { GitRunnerLike } from "./GitAsync";

export type WorktreeBaseSource = "explicit" | "default" | "head";

export interface IWorktreeBase {
  readonly ref: string;
  readonly commit: string;
  readonly source: WorktreeBaseSource;
}

export class BaseMissingError extends Error {
  constructor(readonly ref: string) {
    super(`Base ref "${ref}" does not resolve to a commit.`);
    this.name = "BaseMissingError";
  }
}

const FULL_COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

function commitOf(repoPath: string, ref: string, git: GitRunner): string | null {
  try {
    const out = git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], repoPath).trim();
    return out === "" ? null : out;
  } catch {
    return null;
  }
}

async function commitOfAsync(repoPath: string, ref: string, git: GitRunnerLike): Promise<string | null> {
  try {
    const out = (await git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], repoPath)).trim();
    return out === "" ? null : out;
  } catch {
    return null;
  }
}

export async function resolveRefAsync(repoPath: string, ref: string, git: GitRunnerLike): Promise<string | null> {
  if (FULL_COMMIT_ID.test(ref) || ref === "HEAD" || ref.startsWith("refs/")) return await commitOfAsync(repoPath, ref, git);
  for (const prefix of ["refs/heads/", "refs/remotes/", "refs/tags/"]) {
    const commit = await commitOfAsync(repoPath, `${prefix}${ref}`, git);
    if (commit !== null) return commit;
  }
  return null;
}

export function resolveRef(repoPath: string, ref: string, git: GitRunner): string | null {
  if (FULL_COMMIT_ID.test(ref) || ref === "HEAD" || ref.startsWith("refs/")) return commitOf(repoPath, ref, git);
  for (const prefix of ["refs/heads/", "refs/remotes/", "refs/tags/"]) {
    const commit = commitOf(repoPath, `${prefix}${ref}`, git);
    if (commit !== null) return commit;
  }
  return null;
}

export function resolveBase(repoPath: string, git: GitRunner, explicit?: string, defaultBranch?: string | null): IWorktreeBase {
  if (explicit !== undefined) {
    const commit = resolveRef(repoPath, explicit, git);
    if (commit === null) throw new BaseMissingError(explicit);
    return { ref: explicit, commit, source: "explicit" };
  }
  if (defaultBranch !== undefined && defaultBranch !== null && defaultBranch !== "") {
    const commit = resolveRef(repoPath, defaultBranch, git);
    if (commit !== null) return { ref: defaultBranch, commit, source: "default" };
  }
  const head = resolveRef(repoPath, "HEAD", git);
  if (head === null) throw new BaseMissingError("HEAD");
  return { ref: "HEAD", commit: head, source: "head" };
}

export function recordedBase(base: IWorktreeBase): string {
  return base.ref;
}
