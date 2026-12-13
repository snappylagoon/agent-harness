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

/** Local preparation must not execute repository-selected programs before its child boundary. */
export function trustedWorktreeGit(runner: GitRunner = runGit): GitRunner {
  const nullFile = process.platform === "win32" ? "NUL" : "/dev/null";
  const environment: Record<string, string> = {
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_SYSTEM: nullFile, GIT_CONFIG_GLOBAL: nullFile, GIT_ATTR_NOSYSTEM: "1",
  };
  for (const name of ["PATH", "SystemRoot", "TEMP", "TMP"]) {
    const value = process.env[name];
    if (value !== undefined) environment[name] = value;
  }
  const config = ["-c", `core.hooksPath=${nullFile}`, "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", "-c", `core.attributesFile=${nullFile}`, "-c", "init.templateDir="];
  return (args, cwd) => {
    const options = { timeoutMs: 20_000, environment };
    try {
      // Config inspection itself runs no callbacks. Include repository/worktree includes, never print their values.
      const names = runner([...config, "config", "--includes", "--name-only", "--list"], cwd, options);
      if (names.split(/\r?\n/).some((name) => /^filter\./i.test(name))) {
        // Refuse rather than silently skip required external transformations or change user configuration.
        throw new Error("external_filter");
      }
      return runner([...config, ...args], cwd, options);
    } catch {
      throw new Error(`Trusted preparation Git ${args[0] ?? "operation"} refused configuration or failed`);
    }
  };
}

/** A path as a comparison key: absolute, forward slashes, no trailing slash, lower case on Windows. */
export function normalizePath(path: string): string {
  const slashed = resolve(path).replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? slashed.toLowerCase() : slashed;
}
