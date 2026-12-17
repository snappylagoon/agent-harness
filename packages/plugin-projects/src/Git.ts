import { existsSync, realpathSync } from "node:fs";
import { posix, win32 } from "node:path";

/** The error codes of a failed git call: git ran and failed (or timed out), or there is no git to run. */
export const GitErrorCode = { Failed: "git_failed", NotFound: "git_not_found" } as const;
export type GitErrorCode = (typeof GitErrorCode)[keyof typeof GitErrorCode];

/** The error code of a failed git call. */
export const GIT_FAILED = GitErrorCode.Failed;

/** git failed (or timed out): `message` is git's own, `timedOut` tells a timeout from a refusal, `code` `git_not_found` says no git was found. */
export class GitError extends Error {
  constructor(
    message: string,
    readonly args: readonly string[],
    readonly timedOut = false,
    readonly code: GitErrorCode = GitErrorCode.Failed,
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

/** Where to look for git (injectable for tests). */
export interface IGitLocateOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly platform?: NodeJS.Platform;
  readonly exists?: (path: string) => boolean;
  /** Finds an executable on a PATH string; null when absent. */
  readonly which?: (name: string, path: string) => string | null;
  /** The folders of the Machine and User PATH (Windows registry); read only when the earlier steps fail. */
  readonly registryPath?: () => readonly string[];
}

const envOf = (env: Readonly<Record<string, string | undefined>>, name: string): string | undefined => {
  const key = Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : env[key];
};

/** The PATH folders stored in the Windows registry (Machine, then User), with %VAR% expanded. Empty when `reg` cannot run. */
function registryFolders(env: Readonly<Record<string, string | undefined>>): string[] {
  const reg = `${envOf(env, "SystemRoot") ?? "C:\\Windows"}\\System32\\reg.exe`;
  const out: string[] = [];
  for (const key of ["HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment", "HKCU\\Environment"]) {
    try {
      const done = Bun.spawnSync([reg, "query", key, "/v", "Path"], { stdout: "pipe", stderr: "pipe", timeout: 5_000, windowsHide: true });
      const value = /^\s*Path\s+REG_\w+\s+(.*)$/im.exec(done.stdout.toString())?.[1]?.trim();
      if (done.exitCode !== 0 || value === undefined) continue;
      const expanded = value.replace(/%([^%]+)%/g, (whole, name: string) => envOf(env, name) ?? whole);
      out.push(...expanded.split(";").filter((part) => part !== ""));
    } catch {
      // no registry answer: the next key
    }
  }
  return out;
}

/**
 * The absolute path of git, or null. The managed engine starts with no PATH, so a bare `git` is not enough. Order: the PATH of `env`; on
 * Windows the Git for Windows folders, then the Machine and User PATH of the registry (read only when those fail); elsewhere the usual folders.
 */
export function locateGit(options: IGitLocateOptions = {}): string | null {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const exists = options.exists ?? existsSync;
  const which = options.which ?? ((name: string, PATH: string): string | null => Bun.which(name, { PATH }));
  const onPath = which("git", envOf(env, "Path") ?? envOf(env, "PATH") ?? "");
  if (onPath !== null && onPath !== "") return onPath;
  const first = (candidates: readonly (string | undefined)[]): string | null => candidates.find((path) => path !== undefined && exists(path)) ?? null;
  if (platform === "win32") {
    const under = (base: string | undefined, rest: string): string | undefined => (base === undefined || base === "" ? undefined : `${base}\\${rest}`);
    const known = first([
      under(envOf(env, "ProgramFiles"), "Git\\cmd\\git.exe"),
      under(envOf(env, "ProgramFiles(x86)"), "Git\\cmd\\git.exe"),
      under(envOf(env, "LOCALAPPDATA"), "Programs\\Git\\cmd\\git.exe"),
      "C:\\Program Files\\Git\\cmd\\git.exe",
    ]);
    if (known !== null) return known;
    const folders = options.registryPath ? options.registryPath() : registryFolders(env);
    return first(folders.map((folder) => `${folder.replace(/[\\/]+$/, "")}\\git.exe`));
  }
  return first(["/usr/bin/git", "/usr/local/bin/git", "/opt/homebrew/bin/git"]);
}

/** How long a failed lookup is remembered, in ms. A git installed meanwhile is found after this. */
const NOT_FOUND_TTL_MS = 15_000;
let found: { readonly path: string | null; readonly at: number } | null = null;

/** The absolute path of git, looked up once and cached (a miss for 15 s). `reset` forgets the cache (tests). */
export function resolveGit(reset = false): string | null {
  if (reset) found = null;
  if (found !== null && (found.path !== null || Date.now() - found.at < NOT_FOUND_TTL_MS)) return found.path;
  found = { path: locateGit(), at: Date.now() };
  return found.path;
}

/** Test seam: the resolver `runGit` uses. */
let resolver: () => string | null = () => resolveGit();
/** The resolver `runGit` and `runGitAsync` use. */
export const gitResolver = (): (() => string | null) => resolver;
export function setGitResolver(next: (() => string | null) | null): void {
  resolver = next ?? (() => resolveGit());
}

/** The variables that point git at another repository. A host started from a git hook or a tool may carry them; git must not see them. */
export const INHERITED_GIT_VARIABLES = ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE"] as const;

/** The largest output of one git call; the child is stopped beyond it. */
export const GIT_OUTPUT_LIMIT_BYTES = 32 * 1024 * 1024;

/**
 * The environment of a git child. The inherited process environment loses the repository variables; an environment a caller passes is used
 * as given (the checkpoint code sets `GIT_INDEX_FILE` on purpose).
 */
export function gitChildEnvironment(options: IGitOptions | undefined, exe: string): Record<string, string | undefined> {
  const env: Record<string, string | undefined> =
    options?.environment !== undefined ? { ...options.environment, GIT_TERMINAL_PROMPT: "0" } : { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  if (options?.environment === undefined) for (const name of INHERITED_GIT_VARIABLES) delete env[name];
  // a git found outside PATH may need its own folder on PATH to start its helpers
  const dir = exe.includes("/") || exe.includes("\\") ? exe.replace(/[\\/][^\\/]*$/, "") : "";
  if (dir !== "") {
    const key = Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "PATH";
    const sep = process.platform === "win32" ? ";" : ":";
    const parts = (env[key] ?? "").split(sep).filter((p) => p !== "");
    if (!parts.some((p) => p.replace(/[\\/]+$/, "").toLowerCase() === dir.toLowerCase())) env[key] = [...parts, dir].join(sep);
  }
  return env;
}

/** Runs git with `args` in `cwd` and returns its trimmed output; throws `GitError` with git's own message. */
export type GitRunner = (args: readonly string[], cwd?: string, options?: IGitOptions) => string;

export const runGit: GitRunner = (args, cwd, options) => {
  const exe = resolver();
  const notFound = (why: string): GitError => new GitError(`git ${args[0] ?? ""} failed: git not found (${why})`, [...args], false, GitErrorCode.NotFound);
  if (exe === null) throw notFound("it is not on PATH or in the usual folders");
  const spawn = (): Bun.SyncSubprocess<"pipe", "pipe"> => Bun.spawnSync([exe, "-c", "core.longpaths=true", ...args], {
      ...(cwd === undefined ? {} : { cwd }),
      stdout: "pipe",
      stderr: "pipe",
      env: gitChildEnvironment(options, exe),
      timeout: options?.timeoutMs ?? 120_000,
      maxBuffer: GIT_OUTPUT_LIMIT_BYTES,
      windowsHide: true,
    });
  let done: Bun.SyncSubprocess<"pipe", "pipe">;
  try {
    done = spawn();
  } catch (error) {
    if (/Executable not found|ENOENT/i.test(String(error))) {
      resolveGit(true);
      throw notFound(exe);
    }
    throw error;
  }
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
