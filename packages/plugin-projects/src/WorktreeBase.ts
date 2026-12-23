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

async function commitOf(repoPath: string, ref: string, git: GitRunnerLike): Promise<string | null> {
  try {
    const out = (await git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], repoPath)).trim();
    return out === "" ? null : out;
  } catch {
    return null;
  }
}

export async function resolveRef(repoPath: string, ref: string, git: GitRunnerLike): Promise<string | null> {
  if (FULL_COMMIT_ID.test(ref) || ref === "HEAD" || ref.startsWith("refs/")) return await commitOf(repoPath, ref, git);
  for (const prefix of ["refs/heads/", "refs/remotes/", "refs/tags/"]) {
    const commit = await commitOf(repoPath, `${prefix}${ref}`, git);
    if (commit !== null) return commit;
  }
  return null;
}

export async function resolveBase(repoPath: string, git: GitRunnerLike, explicit?: string, defaultBranch?: string | null): Promise<IWorktreeBase> {
  if (explicit !== undefined) {
    const commit = await resolveRef(repoPath, explicit, git);
    if (commit === null) throw new BaseMissingError(explicit);
    return { ref: explicit, commit, source: "explicit" };
  }
  if (defaultBranch !== undefined && defaultBranch !== null && defaultBranch !== "") {
    const commit = await resolveRef(repoPath, defaultBranch, git);
    if (commit !== null) return { ref: defaultBranch, commit, source: "default" };
  }
  const head = await resolveRef(repoPath, "HEAD", git);
  if (head === null) throw new BaseMissingError("HEAD");
  return { ref: "HEAD", commit: head, source: "head" };
}

export function recordedBase(base: IWorktreeBase): string {
  return base.ref;
}
