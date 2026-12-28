import { existsSync, realpathSync } from "node:fs";
import { posix, win32 } from "node:path";

import { assertLeaseFree } from "@agent-harness/core/LeaseGuard";
import { syncCall } from "@agent-harness/core/SyncCalls";

export const GitErrorCode = { Failed: "git_failed", NotFound: "git_not_found", QueueFull: "git_queue_full" } as const;
export type GitErrorCode = (typeof GitErrorCode)[keyof typeof GitErrorCode];

export const GIT_FAILED = GitErrorCode.Failed;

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
  readonly timeoutMs?: number;
  readonly environment?: Readonly<Record<string, string>>;
  readonly raw?: boolean;
  /** The call only reads: the child gets GIT_OPTIONAL_LOCKS=0, so it never takes the index lock for a status refresh. */
  readonly readOnly?: boolean;
}

export interface IGitLocateOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly platform?: NodeJS.Platform;
  readonly exists?: (path: string) => boolean;
  readonly which?: (name: string, path: string) => string | null;
  readonly registryPath?: () => readonly string[];
}

const envOf = (env: Readonly<Record<string, string | undefined>>, name: string): string | undefined => {
  const key = Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : env[key];
};

function registryFolders(env: Readonly<Record<string, string | undefined>>): string[] {
  const reg = `${envOf(env, "SystemRoot") ?? "C:\\Windows"}\\System32\\reg.exe`;
  const out: string[] = [];
  for (const key of ["HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment", "HKCU\\Environment"]) {
    try {
      const done = syncCall("reg query", () => Bun.spawnSync([reg, "query", key, "/v", "Path"], { stdout: "pipe", stderr: "pipe", timeout: 5_000, windowsHide: true }));
      const value = /^\s*Path\s+REG_\w+\s+(.*)$/im.exec(done.stdout.toString())?.[1]?.trim();
      if (done.exitCode !== 0 || value === undefined) continue;
      const expanded = value.replace(/%([^%]+)%/g, (whole, name: string) => envOf(env, name) ?? whole);
      out.push(...expanded.split(";").filter((part) => part !== ""));
    } catch {
    }
  }
  return out;
}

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

const NOT_FOUND_TTL_MS = 15_000;
let found: { readonly path: string | null; readonly at: number } | null = null;

export function resolveGit(reset = false): string | null {
  if (reset) found = null;
  if (found !== null && (found.path !== null || Date.now() - found.at < NOT_FOUND_TTL_MS)) return found.path;
  found = { path: locateGit(), at: Date.now() };
  return found.path;
}

let resolver: () => string | null = () => resolveGit();
export const gitResolver = (): (() => string | null) => resolver;
export function setGitResolver(next: (() => string | null) | null): void {
  resolver = next ?? (() => resolveGit());
}

export const INHERITED_GIT_VARIABLES = ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE"] as const;

export const GIT_OUTPUT_LIMIT_BYTES = 32 * 1024 * 1024;

export function gitChildEnvironment(options: IGitOptions | undefined, exe: string): Record<string, string | undefined> {
  const env: Record<string, string | undefined> =
    options?.environment !== undefined ? { ...options.environment, GIT_TERMINAL_PROMPT: "0" } : { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  if (options?.environment === undefined) for (const name of INHERITED_GIT_VARIABLES) delete env[name];
  if (options?.readOnly === true) env["GIT_OPTIONAL_LOCKS"] = "0";
  const dir = exe.includes("/") || exe.includes("\\") ? exe.replace(/[\\/][^\\/]*$/, "") : "";
  if (dir !== "") {
    const key = Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "PATH";
    const sep = process.platform === "win32" ? ";" : ":";
    const parts = (env[key] ?? "").split(sep).filter((p) => p !== "");
    if (!parts.some((p) => p.replace(/[\\/]+$/, "").toLowerCase() === dir.toLowerCase())) env[key] = [...parts, dir].join(sep);
  }
  return env;
}

export type GitRunner = (args: readonly string[], cwd?: string, options?: IGitOptions) => string;

/** Default timeout of the blocking runner. The event loop stops for this long, so it is short; use runGitAsync on a hot path. */
export const GIT_SYNC_TIMEOUT_MS = 20_000;

export const runGit: GitRunner = (args, cwd, options) => syncCall(`git ${args[0] ?? ""}`, () => runGitBlocking(args, cwd, options));

const runGitBlocking: GitRunner = (args, cwd, options) => {
  const exe = resolver();
  const notFound = (why: string): GitError => new GitError(`git ${args[0] ?? ""} failed: git not found (${why})`, [...args], false, GitErrorCode.NotFound);
  if (exe === null) throw notFound("it is not on PATH or in the usual folders");
  assertLeaseFree(`git ${args[0] ?? ""}`);
  const spawnGit = (): Bun.SyncSubprocess<"pipe", "pipe"> => Bun.spawnSync([exe, "-c", "core.longpaths=true", ...args], {
      ...(cwd === undefined ? {} : { cwd }),
      stdout: "pipe",
      stderr: "pipe",
      env: gitChildEnvironment(options, exe),
      timeout: options?.timeoutMs ?? GIT_SYNC_TIMEOUT_MS,
      maxBuffer: GIT_OUTPUT_LIMIT_BYTES,
      windowsHide: true,
    });
  let done: Bun.SyncSubprocess<"pipe", "pipe">;
  try {
    done = spawnGit();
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

/** How long a passed trusted-config check is reused for one repository folder. */
export const TRUSTED_CONFIG_TTL_MS = 30_000;
const trustedChecks = new Map<string, { readonly at: number; readonly runner: GitRunner }>();
const trustedKey = (cwd: string | undefined): string => (cwd === undefined ? "" : normalizePath(cwd));

/** Forget the passed check of one repository folder, or of all folders. Call it after a write to git config. */
export function invalidateTrustedConfig(cwd?: string): void {
  if (cwd === undefined) trustedChecks.clear();
  else trustedChecks.delete(trustedKey(cwd));
}

const isConfigWrite = (args: readonly string[]): boolean => {
  const at = args.indexOf("config");
  return at >= 0 && !args.slice(at + 1).some((arg) => /^--(get|get-all|get-regexp|list)$|^-l$/.test(arg));
};

export function prepareTrustedWorktreeGit(args: readonly string[], cwd?: string, runner: GitRunner = runGit, now: () => number = Date.now): PreparedGitInvocation {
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
  const key = trustedKey(cwd);
  const checked = trustedChecks.get(key);
  const fresh = checked !== undefined && checked.runner === runner && now() - checked.at < TRUSTED_CONFIG_TTL_MS;
  try {
    if (!fresh) {
      const names = runner([...config, "config", "--includes", "--name-only", "--list"], cwd, options);
      if (names.split(/\r?\n/).some((name) => /^filter\./i.test(name))) {
        throw new Error("external_filter");
      }
      trustedChecks.set(key, { at: now(), runner });
    }
    return Object.freeze({ args: Object.freeze([...config, ...args]), cwd, options });
  } catch {
    throw new Error(`Trusted preparation Git ${args[0] ?? "operation"} refused configuration or failed`);
  }
}
export function trustedWorktreeGit(runner: GitRunner = runGit): GitRunner {
  return (args, cwd) => {
    const invocation = prepareTrustedWorktreeGit(args, cwd, runner);
    try { return runner(invocation.args, invocation.cwd, invocation.options); }
    catch { throw new Error(`Trusted preparation Git ${args[0] ?? "operation"} refused configuration or failed`); }
    finally { if (isConfigWrite(args)) invalidateTrustedConfig(cwd); }
  };
}

export function normalizePath(path: string, platform: NodeJS.Platform = process.platform): string {
  const windows = platform === "win32";
  const text = windows ? path.replace(/^\\\\\?\\/, "") : path;
  const slashed = (windows ? win32 : posix).resolve(text).replace(/\\/g, "/").replace(/\/+$/, "");
  return windows ? slashed.toLowerCase() : slashed;
}

export function realKey(path: string): string | null {
  try {
    return normalizePath(realpathSync.native(path));
  } catch {
    return null;
  }
}

export function samePath(a: string, b: string): boolean {
  if (normalizePath(a) === normalizePath(b)) return true;
  const real = realKey(a);
  return real !== null && real === realKey(b);
}
