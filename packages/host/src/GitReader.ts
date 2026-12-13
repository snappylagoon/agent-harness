import { GitError, readMarker, runGit } from "@agent-harness/plugin-projects";
import type { GitRunner } from "@agent-harness/plugin-projects";

/** What the git note knows of one repo; a field git did not answer is null (or empty). */
export type GitRepoState = {
  readonly root: string;
  readonly name: string;
  readonly branch: string | null;
  /** The full commit id of HEAD. */
  readonly head: string | null;
  readonly defaultBranch: string | null;
  readonly userName: string | null;
  /** The lines of `git status --porcelain=v1`. */
  readonly changes: readonly string[];
  readonly commits: readonly { readonly sha: string; readonly subject: string }[];
  /** True when git could not run and only the `.git` files were read. */
  readonly viaMarker: boolean;
};

/** The git reader of the notes: a seam, so a test gives a fake. Null: not a git folder, or nothing known; it never throws. */
export type GitReader = {
  readonly read: (path: string) => Promise<GitRepoState | null>;
  /** `git config user.name` and `user.email` in a folder; a field git did not answer is null; it never throws. */
  readonly identity: (path: string) => Promise<GitIdentity>;
};

export type GitIdentity = { readonly name: string | null; readonly email: string | null };

export type GitReaderOptions = { readonly run?: GitRunner; readonly timeoutMs?: number };

const DEFAULT_TIMEOUT_MS = 2000;
const COMMITS_READ = 5;
const NOT_A_REPO = /not a git repository/i;

function folderName(root: string): string {
  const parts = root.replace(/\\/g, "/").replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] || root;
}

/** The real reader: a few git calls (each with a timeout); when git cannot run, the `.git` files give the branch. */
export function createGitReader(options: GitReaderOptions = {}): GitReader {
  const run = options.run ?? runGit;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return {
    read: async (path) => {
      try {
        return readRepo(run, timeoutMs, path);
      } catch {
        return null;
      }
    },
    identity: async (path) => {
      const ask = (key: string): string | null => {
        try {
          return run(["config", key], path, { timeoutMs }) || null;
        } catch {
          return null;
        }
      };
      return { name: ask("user.name"), email: ask("user.email") };
    },
  };
}

function readRepo(run: GitRunner, timeoutMs: number, path: string): GitRepoState | null {
  const ask = (args: readonly string[]): string | null => {
    try {
      return run(args, path, { timeoutMs });
    } catch (error) {
      if (error instanceof GitError && !error.timedOut && NOT_A_REPO.test(error.message)) {
        throw new NotARepo();
      }
      if (!(error instanceof GitError)) {
        throw new CannotRun();
      }
      return null;
    }
  };
  let top: string | null;
  try {
    top = ask(["rev-parse", "--show-toplevel"]);
    if (top === null || top === "") {
      return fromMarker(path);
    }
  } catch (error) {
    return error instanceof NotARepo ? null : fromMarker(path);
  }
  try {
    const root = top;
    const head = ask(["rev-parse", "HEAD"]);
    const branch = ask(["symbolic-ref", "--short", "HEAD"]) || null;
    const origin = ask(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
    const defaultBranch = origin ? origin.replace(/^origin\//, "") : (readMarker(root)?.defaultBranch ?? null);
    const status = ask(["status", "--porcelain=v1"]);
    const log = ask(["log", `-${COMMITS_READ}`, "--format=%H%x09%s"]);
    return {
      root,
      name: folderName(root),
      branch,
      head: head || null,
      defaultBranch,
      userName: ask(["config", "user.name"]) || null,
      changes: status ? status.split(/\r?\n/).filter((line) => line !== "") : [],
      commits: (log ?? "")
        .split(/\r?\n/)
        .filter((line) => line !== "")
        .map((line) => {
          const tab = line.indexOf("\t");
          return { sha: tab < 0 ? line : line.slice(0, tab), subject: tab < 0 ? "" : line.slice(tab + 1) };
        }),
      viaMarker: false,
    };
  } catch (error) {
    return error instanceof NotARepo ? null : fromMarker(path);
  }
}

class NotARepo extends Error {}
class CannotRun extends Error {}

function fromMarker(path: string): GitRepoState | null {
  const marker = readMarker(path);
  if (marker === null) {
    return null;
  }
  return {
    root: marker.root,
    name: folderName(marker.root),
    branch: marker.branch,
    head: null,
    defaultBranch: marker.defaultBranch,
    userName: null,
    changes: [],
    commits: [],
    viaMarker: true,
  };
}
