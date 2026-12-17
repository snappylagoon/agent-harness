import type { GitRunner } from "./Git";
import type { GitRunnerLike } from "./GitAsync";

/** Where the start of a new branch came from. */
export type WorktreeBaseSource = "explicit" | "default" | "head";

export interface IWorktreeBase {
  /** The ref name the person gave or the chosen one (`main`, `HEAD`), or the commit id when a commit id was given. */
  readonly ref: string;
  /** The commit the new branch starts at. */
  readonly commit: string;
  readonly source: WorktreeBaseSource;
}

/** No base ref resolves to a commit. The sessions layer maps it to `AiErrorCode.BaseMissing`. */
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

/** `resolveRef` for a runner that may be async (`runGitAsync`). */
export async function resolveRefAsync(repoPath: string, ref: string, git: GitRunnerLike): Promise<string | null> {
  if (FULL_COMMIT_ID.test(ref) || ref === "HEAD" || ref.startsWith("refs/")) return await commitOfAsync(repoPath, ref, git);
  for (const prefix of ["refs/heads/", "refs/remotes/", "refs/tags/"]) {
    const commit = await commitOfAsync(repoPath, `${prefix}${ref}`, git);
    if (commit !== null) return commit;
  }
  return null;
}

/**
 * The commit a ref names, or null. A full commit id is taken as a commit id. `HEAD` and a ref that starts with `refs/` are taken
 * as given. Any other name is looked up qualified, in this order: branch, remote branch, tag. A short hex name is never looked up
 * bare, so a tag or branch named like a commit id cannot hijack another commit.
 */
export function resolveRef(repoPath: string, ref: string, git: GitRunner): string | null {
  if (FULL_COMMIT_ID.test(ref) || ref === "HEAD" || ref.startsWith("refs/")) return commitOf(repoPath, ref, git);
  for (const prefix of ["refs/heads/", "refs/remotes/", "refs/tags/"]) {
    const commit = commitOf(repoPath, `${prefix}${ref}`, git);
    if (commit !== null) return commit;
  }
  return null;
}

/**
 * The start of a new branch. Chain: the explicit base, then `defaultBranch` (when given and it resolves), then `HEAD`. An explicit
 * base that does not resolve is an error: there is no silent fallback. When nothing resolves (an empty repo) the error names `HEAD`.
 */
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

/** The value of `branch.<name>.base`: the ref name given or chosen (`main`), or the commit id when a commit id was given. */
export function recordedBase(base: IWorktreeBase): string {
  return base.ref;
}
