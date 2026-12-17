import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { posix, win32 } from "node:path";

import { envValue, type EnvSource } from "./Env.ts";
import { ScriptLanguage, ScriptRunnerError, ScriptRunnerErrorCode } from "./Types.ts";

/** An interpreter ready to start: `argv` is the program and its fixed leading arguments. */
export type ResolvedRuntime = {
  readonly language: ScriptLanguage;
  readonly argv: readonly string[];
  /** Folders put on the script's PATH (the interpreter's own). */
  readonly pathDirs: readonly string[];
  /** Variables the runner must set (`BUN_BE_BUN=1` when the host is the compiled sidecar). */
  readonly extraEnv: Readonly<Record<string, string>>;
};

export type ExecFn = (command: string, args: readonly string[]) => Promise<{ readonly code: number | null; readonly stdout: string }>;
export type RuntimeCache = Map<string, { readonly at: number; readonly runtime: ResolvedRuntime }>;

export type ResolveDeps = {
  readonly exec: ExecFn;
  readonly platform: NodeJS.Platform;
  readonly env: EnvSource;
  readonly cache: RuntimeCache;
  readonly now: () => number;
  readonly which: (program: string) => string | null;
  readonly exists: (path: string) => boolean;
  readonly execPath: string;
  readonly ttlMs: number;
};

export const defaultRuntimeCache: RuntimeCache = new Map();
const TTL_MS = 60_000;
const DETECT_TIMEOUT_MS = 5_000;

/** Run `command args` for detection: 5 s, hidden window, minimal environment, stdout and stderr together. */
export const defaultExec: ExecFn = (command, args) =>
  new Promise((resolve) => {
    const env: Record<string, string> = {};
    for (const name of ["PATH", "Path", "SystemRoot", "TEMP", "TMP"]) {
      const value = process.env[name];
      if (value !== undefined) {
        env[name] = value;
      }
    }
    let out = "";
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (code: number | null): void => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        resolve({ code, stdout: out });
      }
    };
    try {
      const child = spawn(command, [...args], { env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      timer = setTimeout(() => {
        child.kill();
        finish(null);
      }, DETECT_TIMEOUT_MS);
      child.stdout?.on("data", (chunk: Buffer) => (out += chunk.toString("utf8")));
      child.stderr?.on("data", (chunk: Buffer) => (out += chunk.toString("utf8")));
      child.on("error", () => finish(null));
      child.on("close", (code) => finish(code));
    } catch {
      resolve({ code: null, stdout: "" });
    }
  });

function processDeps(): ResolveDeps {
  return {
    exec: defaultExec,
    platform: process.platform,
    env: process.env,
    cache: defaultRuntimeCache,
    now: Date.now,
    which: (program) => Bun.which(program),
    exists: existsSync,
    execPath: process.execPath,
    ttlMs: TTL_MS,
  };
}

/** Drop the cached runtime of a language (after a failed run) or all of them. */
export function invalidateRuntime(language?: ScriptLanguage, cache: RuntimeCache = defaultRuntimeCache): void {
  if (language === undefined) {
    cache.clear();
  } else {
    cache.delete(language);
  }
}

/** The runtime for `language`, detected once and kept for a short time; throws `runtime_missing` that says what to install. */
export async function resolveRuntime(language: ScriptLanguage, overrides: Partial<ResolveDeps> = {}): Promise<ResolvedRuntime> {
  const deps = { ...processDeps(), ...overrides };
  const hit = deps.cache.get(language);
  if (hit !== undefined && deps.now() - hit.at < deps.ttlMs) {
    return hit.runtime;
  }
  const runtime = await detect(language, deps);
  deps.cache.set(language, { at: deps.now(), runtime });
  return runtime;
}

function detect(language: ScriptLanguage, deps: ResolveDeps): Promise<ResolvedRuntime> {
  switch (language) {
    case ScriptLanguage.typescript:
      return detectBun(deps);
    case ScriptLanguage.bash:
      return detectBash(deps);
    case ScriptLanguage.python:
      return detectPython(deps);
  }
}

const missing = (message: string): ScriptRunnerError => new ScriptRunnerError(ScriptRunnerErrorCode.runtime_missing, message);
const baseName = (path: string): string => path.split(/[\\/]/).pop()!.toLowerCase().replace(/\.exe$/, "");
const dirOf = (path: string, platform: NodeJS.Platform): string => (platform === "win32" ? win32.dirname(path) : posix.dirname(path));

const SHIM = /\.(cmd|bat|ps1)$/i;

async function detectBun(deps: ResolveDeps): Promise<ResolvedRuntime> {
  const none = {};
  if (baseName(deps.execPath) === "bun") {
    return { language: ScriptLanguage.typescript, argv: [deps.execPath], pathDirs: [dirOf(deps.execPath, deps.platform)], extraEnv: none };
  }
  const found = deps.which("bun");
  // an npm shim (bun.cmd) cannot be spawned without a shell on Windows (EINVAL): skip it and use the host
  if (found !== null && !SHIM.test(found)) {
    return { language: ScriptLanguage.typescript, argv: [found], pathDirs: [dirOf(found, deps.platform)], extraEnv: none };
  }
  if (deps.exists(deps.execPath) && typeof process.versions.bun === "string") {
    // the compiled host is Bun itself: it runs a script when told so
    return { language: ScriptLanguage.typescript, argv: [deps.execPath], pathDirs: [dirOf(deps.execPath, deps.platform)], extraEnv: { BUN_BE_BUN: "1" } };
  }
  throw missing("TypeScript tools need Bun, and it was not found. Install Bun (https://bun.sh) and restart the app.");
}

const SYSTEM32 = /[\\/]system32[\\/]|[\\/]windowsapps[\\/]/i;

async function detectBash(deps: ResolveDeps): Promise<ResolvedRuntime> {
  const language = ScriptLanguage.bash;
  if (deps.platform !== "win32") {
    for (const name of ["bash", "sh"]) {
      const found = deps.which(name);
      if (found === null) {
        continue;
      }
      // dash and others have no --version: a found `sh` is taken as it is
      if (name === "sh" || (await deps.exec(found, ["--version"])).code === 0) {
        return { language, argv: [found], pathDirs: [posix.dirname(found)], extraEnv: {} };
      }
    }
    throw missing("Bash tools need bash or sh, and neither was found. Install bash.");
  }
  // Windows: only Git Bash. Never PowerShell, never the WSL launcher in System32.
  const roots = ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"].map((name) => envValue(deps.env, name, "win32")).filter((one): one is string => one !== undefined);
  const local = envValue(deps.env, "LOCALAPPDATA", "win32");
  const gitRoots = [...roots.map((root) => win32.join(root, "Git")), ...(local === undefined ? [] : [win32.join(local, "Programs", "Git")])];
  const git = deps.which("git");
  if (git !== null) {
    gitRoots.push(win32.dirname(win32.dirname(git)));
  }
  const seen = new Set<string>();
  for (const root of gitRoots) {
    for (const bash of [win32.join(root, "bin", "bash.exe"), win32.join(root, "usr", "bin", "bash.exe")]) {
      const key = bash.toLowerCase();
      if (seen.has(key) || SYSTEM32.test(bash) || !deps.exists(bash)) {
        continue;
      }
      seen.add(key);
      if ((await deps.exec(bash, ["--version"])).code === 0) {
        return { language, argv: [bash], pathDirs: [win32.join(root, "usr", "bin"), win32.join(root, "bin")], extraEnv: {} };
      }
    }
  }
  throw missing("Bash tools on Windows need Git Bash. Install Git for Windows (https://git-scm.com/download/win) and restart the app.");
}

async function detectPython(deps: ResolveDeps): Promise<ResolvedRuntime> {
  const candidates: ReadonlyArray<{ readonly command: string; readonly lead: readonly string[] }> = [
    { command: "uv", lead: ["run", "--no-project", "python"] },
    { command: "python3", lead: [] },
    { command: "python", lead: [] },
    { command: "py", lead: ["-3"] },
  ];
  for (const { command, lead } of candidates) {
    const found = deps.which(command);
    const program = found ?? command;
    const probe = await deps.exec(program, [...lead, "--version"]);
    // the Microsoft Store stub exits non-zero or prints no Python 3 version
    if (probe.code === 0 && /^Python 3\./.test(probe.stdout.trim())) {
      return { language: ScriptLanguage.python, argv: [program, ...lead], pathDirs: found === null ? [] : [dirOf(found, deps.platform)], extraEnv: {} };
    }
  }
  throw missing("Python tools need Python 3 or uv, and neither was found. Install Python 3 (https://www.python.org) or uv (https://docs.astral.sh/uv/) and restart the app.");
}
