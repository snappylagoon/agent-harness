import { resolve } from "node:path";

/** The error code of a failed git call. */
export const GIT_FAILED = "git_failed";

/** git failed (or timed out): `message` is git's own, `timedOut` tells a timeout from a refusal. */
export class GitError extends Error {
  readonly code = GIT_FAILED;
  constructor(
    message: string,
    readonly args: readonly string[],
    readonly timedOut = false,
  ) {
    super(message);
    this.name = "GitError";
  }
}

export interface IGitOptions {
  /** Kill git after this long (default 120 s). */
  readonly timeoutMs?: number;
  /** Replace the inherited environment for trusted isolated operations. */
  readonly environment?: Readonly<Record<string, string>>;
}

/** Runs git with `args` in `cwd` and returns its trimmed output; throws `GitError` with git's own message. */
export type GitRunner = (args: readonly string[], cwd?: string, options?: IGitOptions) => string;

export const runGit: GitRunner = (args, cwd, options) => {
  const done = Bun.spawnSync(["git", "-c", "core.longpaths=true", ...args], {
    ...(cwd === undefined ? {} : { cwd }),
    stdout: "pipe",
    stderr: "pipe",
    env: { ...(options?.environment ?? process.env), GIT_TERMINAL_PROMPT: "0" },
    timeout: options?.timeoutMs ?? 120_000,
  });
  if (done.exitCode !== 0) {
    const timedOut = done.exitCode === null;
    const text = done.stderr.toString().trim().slice(0, 300);
    throw new GitError(`git ${args[0] ?? ""} failed: ${text || (timedOut ? "timed out" : `exit ${done.exitCode}`)}`, [...args], timedOut);
  }
  return done.stdout.toString().trim();
};

/** A path as a comparison key: absolute, forward slashes, no trailing slash, lower case on Windows. */
export function normalizePath(path: string): string {
  const slashed = resolve(path).replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? slashed.toLowerCase() : slashed;
}
