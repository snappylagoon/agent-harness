import { GitPriority, GitError, readMarker, runGitAsync } from "@agent-harness/plugin-projects";
import type { GitRunnerLike } from "@agent-harness/plugin-projects";

export type GitRepoState = {
  readonly root: string;
  readonly name: string;
  readonly branch: string | null;
  readonly head: string | null;
  readonly defaultBranch: string | null;
  readonly userName: string | null;
  readonly changes: readonly string[];
  readonly commits: readonly { readonly sha: string; readonly subject: string }[];
  readonly viaMarker: boolean;
};

export type GitReader = {
  readonly read: (path: string) => Promise<GitRepoState | null>;
  readonly identity: (path: string) => Promise<GitIdentity>;
};

export type GitIdentity = { readonly name: string | null; readonly email: string | null };

export type GitReaderOptions = { readonly run?: GitRunnerLike; readonly timeoutMs?: number };

const DEFAULT_TIMEOUT_MS = 2000;
const COMMITS_READ = 5;
const NOT_A_REPO = /not a git repository/i;

function folderName(root: string): string {
  const parts = root.replace(/\\/g, "/").replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] || root;
}

export function createGitReader(options: GitReaderOptions = {}): GitReader {
  const run = options.run ?? runGitAsync;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const pending = new Map<string, Promise<GitRepoState | null>>();
  return {
    read: (path) => {
      const existing = pending.get(path);
      if (existing) return existing;
      // The note deadline includes scheduler time and the whole command batch.
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const read = readRepo(run, timeoutMs, path, controller.signal)
        .catch(() => null)
        .finally(() => {
          clearTimeout(timer);
          pending.delete(path);
        });
      pending.set(path, read);
      return read;
    },
    identity: async (path) => {
      const ask = async (key: string): Promise<string | null> => {
        try {
          return (await run(["config", "--get", key], path, { timeoutMs, queueTimeoutMs: timeoutMs, priority: GitPriority.Background })) || null;
        } catch {
          return null;
        }
      };
      const [name, email] = await Promise.all([ask("user.name"), ask("user.email")]);
      return { name, email };
    },
  };
}

async function readRepo(run: GitRunnerLike, timeoutMs: number, path: string, signal: AbortSignal): Promise<GitRepoState | null> {
  const ask = async (args: readonly string[]): Promise<string | null> => {
    try {
      signal.throwIfAborted();
      return await run(args, path, { timeoutMs, signal, priority: GitPriority.Background });
    } catch (error) {
      if (signal.aborted) throw new CannotRun();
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
    top = await ask(["rev-parse", "--show-toplevel"]);
    if (top === null || top === "") {
      return fromMarker(path);
    }
  } catch (error) {
    return error instanceof NotARepo ? null : fromMarker(path);
  }
  try {
    const root = top;
    const [head, branchText, origin, status, log, userName] = await Promise.all([
      ask(["rev-parse", "HEAD"]),
      ask(["symbolic-ref", "--short", "HEAD"]),
      ask(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]),
      ask(["status", "--porcelain=v1"]),
      ask(["log", `-${COMMITS_READ}`, "--format=%H%x09%s"]),
      ask(["config", "--get", "user.name"]),
    ]);
    const branch = branchText || null;
    const defaultBranch = origin ? origin.replace(/^origin\//, "") : (readMarker(root)?.defaultBranch ?? null);
    return {
      root,
      name: folderName(root),
      branch,
      head: head || null,
      defaultBranch,
      userName: userName || null,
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
