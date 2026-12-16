import { realpathSync } from "node:fs";
import { posix, win32 } from "node:path";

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
  /** Return the output as git printed it (no trim). A path that ends in a space and a NUL separated list need it. */
  readonly raw?: boolean;
}

/** The variables that point git at another repository. A host started from a git hook or a tool may carry them; git must not see them. */
export const INHERITED_GIT_VARIABLES = ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE"] as const;

/** The largest output of one git call; the child is stopped beyond it. */
export const GIT_OUTPUT_LIMIT_BYTES = 32 * 1024 * 1024;

/**
 * The environment of a git child. The inherited process environment loses the repository variables; an environment a caller passes is used
 * as given (the checkpoint code sets `GIT_INDEX_FILE` on purpose).
 */
function childEnvironment(options: IGitOptions | undefined): Record<string, string | undefined> {
  if (options?.environment !== undefined) return { ...options.environment, GIT_TERMINAL_PROMPT: "0" };
  const env: Record<string, string | undefined> = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  for (const name of INHERITED_GIT_VARIABLES) delete env[name];
  return env;
}

/** Runs git with `args` in `cwd` and returns its trimmed output; throws `GitError` with git's own message. */
export type GitRunner = (args: readonly string[], cwd?: string, options?: IGitOptions) => string;

export const runGit: GitRunner = (args, cwd, options) => {
  const done = Bun.spawnSync(["git", "-c", "core.longpaths=true", ...args], {
    ...(cwd === undefined ? {} : { cwd }),
    stdout: "pipe",
    stderr: "pipe",
    env: childEnvironment(options),
    timeout: options?.timeoutMs ?? 120_000,
    maxBuffer: GIT_OUTPUT_LIMIT_BYTES,
    windowsHide: true,
  });
  if (done.exitCode !== 0) {
    const timedOut = done.exitCode === null;
    const text = done.stderr.toString().trim().slice(0, 300);
    throw new GitError(`git ${args[0] ?? ""} failed: ${text || (timedOut ? "timed out" : `exit ${done.exitCode}`)}`, [...args], timedOut);
  }
  const out = done.stdout.toString();
  return options?.raw === true ? out : out.trim();
};

export type PreparedGitInvocation = { readonly args: readonly string[]; readonly cwd: string | undefined; readonly options: IGitOptions };
/** Shared callback policy for synchronous preparation and native-owned asynchronous source effects. */
export function prepareTrustedWorktreeGit(args: readonly string[], cwd?: string, runner: GitRunner = runGit): PreparedGitInvocation {
  const nullFile = process.platform === "win32" ? "NUL" : "/dev/null";
  const environment: Record<string, string> = {
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_SYSTEM: nullFile, GIT_CONFIG_GLOBAL: nullFile, GIT_ATTR_NOSYSTEM: "1",
  };
  for (const name of ["PATH", "SystemRoot", "TEMP", "TMP"]) {
    const value = process.env[name];
    if (value !== undefined) environment[name] = value;
  }
  const config = ["-c", `core.hooksPath=${nullFile}`, "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", "-c", `core.attributesFile=${nullFile}`, "-c", "init.templateDir="];
  const options = Object.freeze({ timeoutMs: 20_000, environment: Object.freeze(environment) });
  try {
    // Config inspection itself runs no callbacks. Include repository/worktree includes, never print their values.
    const names = runner([...config, "config", "--includes", "--name-only", "--list"], cwd, options);
    if (names.split(/\r?\n/).some((name) => /^filter\./i.test(name))) {
      // Refuse rather than silently skip required external transformations or change user configuration.
      throw new Error("external_filter");
    }
    return Object.freeze({ args: Object.freeze([...config, ...args]), cwd, options });
  } catch {
    throw new Error(`Trusted preparation Git ${args[0] ?? "operation"} refused configuration or failed`);
  }
}
/** Local preparation must not execute repository-selected programs before its child boundary. */
export function trustedWorktreeGit(runner: GitRunner = runGit): GitRunner {
  return (args, cwd) => {
    const invocation = prepareTrustedWorktreeGit(args, cwd, runner);
    try { return runner(invocation.args, invocation.cwd, invocation.options); }
    catch { throw new Error(`Trusted preparation Git ${args[0] ?? "operation"} refused configuration or failed`); }
  };
}

/**
 * A path as a comparison key: absolute, forward slashes, no trailing slash, no `\\?\` prefix, lower case on Windows. It is the one key
 * function of the git code. A key is compared, never stored: a record keeps the spelling git printed.
 */
export function normalizePath(path: string, platform: NodeJS.Platform = process.platform): string {
  const windows = platform === "win32";
  const text = windows ? path.replace(/^\\\\\?\\/, "") : path;
  const slashed = (windows ? win32 : posix).resolve(text).replace(/\\/g, "/").replace(/\/+$/, "");
  return windows ? slashed.toLowerCase() : slashed;
}

/** The key of a path after its links are resolved (a junction, a symlink, an 8.3 name); null when the path does not exist. */
export function realKey(path: string): string | null {
  try {
    return normalizePath(realpathSync.native(path));
  } catch {
    return null;
  }
}

/** True when two spellings name one folder: the same key, or (for folders that exist) the same key after links are resolved. */
export function samePath(a: string, b: string): boolean {
  if (normalizePath(a) === normalizePath(b)) return true;
  const real = realKey(a);
  return real !== null && real === realKey(b);
}
