import { existsSync } from "node:fs";
import { join } from "node:path";
import { HarnessAvailability, type HarnessId } from "@agent-harness/core";
import { AvailabilityEventKind, INITIAL_AVAILABILITY, reduceAvailability, type HarnessAvailabilityState, type ProbeFinding } from "./Availability";
import { descriptorOf, NewerVersionPolicy, type HarnessDescriptor } from "./Descriptors";
import { compareVersions, parseVersion } from "./Versions";

export const DEFAULT_PROBE_TIMEOUT_MS = 10_000;

export interface SpawnResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

export interface SpawnOptions {
  readonly env: Record<string, string>;
  readonly timeoutMs: number;
}

export type ProbeSpawn = (argv: readonly string[], options: SpawnOptions) => Promise<SpawnResult>;
export type ProbeResolve = (descriptor: HarnessDescriptor, pathEnv: string) => string | null;

export interface HarnessProbeOptions {
  /** The PATH to search and to give the child; defaults to the process PATH. Tests point it at a folder of stubs. */
  readonly path?: string;
  readonly timeoutMs?: number;
  readonly resolve?: ProbeResolve;
  readonly spawn?: ProbeSpawn;
}

/** The only variables a probe child gets. Never a key or a token: no ANTHROPIC_API_KEY, no OPENAI_API_KEY. */
const ENV_ALLOW = ["path", "systemroot", "windir", "comspec", "pathext", "temp", "tmp", "tmpdir", "home", "userprofile", "appdata", "localappdata", "homedrive", "homepath", "lang"];

/** A minimal env from the parent's: the allow list only, with PATH replaced when given. */
export function minimalEnv(parent: Record<string, string | undefined>, path?: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(parent)) {
    if (value !== undefined && ENV_ALLOW.includes(key.toLowerCase())) {
      env[key] = value;
    }
  }
  if (path !== undefined) {
    const pathKey = Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "PATH";
    env[pathKey] = path;
  }
  return env;
}

function pathEntries(pathEnv: string): string[] {
  return pathEnv.split(process.platform === "win32" ? ";" : ":").filter((p) => p.length > 0);
}

/** The first file on PATH that is the executable, or on Windows one of its shim names. */
export const resolveExecutable: ProbeResolve = (descriptor, pathEnv) => {
  const names = process.platform === "win32" ? descriptor.windowsNames : [descriptor.executable];
  for (const dir of pathEntries(pathEnv)) {
    for (const name of names) {
      const full = join(dir, name);
      if (existsSync(full)) {
        return full;
      }
    }
  }
  return null;
};

/** Kills the child and its tree: Windows needs `taskkill /T /F`, a plain kill leaves the grandchildren. */
function killTree(proc: { readonly pid: number; kill(): void }): void {
  if (process.platform === "win32") {
    try {
      Bun.spawnSync(["taskkill", "/T", "/F", "/PID", String(proc.pid)], { windowsHide: true, stdout: "ignore", stderr: "ignore" });
      return;
    } catch {
      // fall through to a plain kill
    }
  }
  proc.kill();
}

export const bunSpawn: ProbeSpawn = async (argv, options) => {
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn([...argv], { env: options.env, stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true });
  } catch {
    return { exitCode: null, stdout: "", stderr: "", timedOut: false };
  }
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    killTree(proc);
  }, options.timeoutMs);
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout as ReadableStream).text(),
      new Response(proc.stderr as ReadableStream).text(),
      proc.exited,
    ]);
    return { exitCode, stdout, stderr, timedOut };
  } finally {
    clearTimeout(timer);
  }
};

/** Compares the version text with the descriptor. `null` for the ok case is not used: ok returns the version for the caller. */
export function classifyVersion(descriptor: HarnessDescriptor, text: string): ProbeFinding | { readonly kind: "ok"; readonly version: string } {
  const parsed = parseVersion(text);
  if (parsed === null) {
    return { kind: HarnessAvailability.Outdated, found: "unknown", minimum: descriptor.minimumVersion };
  }
  const version = parsed.join(".");
  if ((compareVersions(version, descriptor.minimumVersion) ?? 0) < 0) {
    return { kind: HarnessAvailability.Outdated, found: version, minimum: descriptor.minimumVersion };
  }
  if (descriptor.newerVersion === NewerVersionPolicy.Unsupported && (compareVersions(version, descriptor.recordedVersion) ?? 0) > 0) {
    return { kind: HarnessAvailability.UnsupportedVersion, found: version, recorded: descriptor.recordedVersion };
  }
  return { kind: "ok", version };
}

/**
 * Runs the version command, then the auth-status command, and keeps the last state per harness.
 * A probe id grows per harness on every call; a result older than the newest applied never overwrites it.
 */
export class HarnessProbe {
  readonly #states = new Map<HarnessId, HarnessAvailabilityState>();
  readonly #lastId = new Map<HarnessId, number>();
  readonly #options: HarnessProbeOptions;

  constructor(options: HarnessProbeOptions = {}) {
    this.#options = options;
  }

  /** The cached state, or the unprobed one. */
  state(id: HarnessId): HarnessAvailabilityState {
    return this.#states.get(id) ?? INITIAL_AVAILABILITY;
  }

  /** `kind` is the event the result is applied as: `probe_result` (default) or `login_finished` (the re-probe after a sign-in terminal ended: applied only from `signed_out`). */
  async probe(id: HarnessId, options: HarnessProbeOptions = {}, kind: AvailabilityEventKind = AvailabilityEventKind.ProbeResult): Promise<HarnessAvailabilityState> {
    const probeId = (this.#lastId.get(id) ?? 0) + 1;
    this.#lastId.set(id, probeId);
    const finding = await this.#run(descriptorOf(id), { ...this.#options, ...options });
    const next = reduceAvailability(this.state(id), { kind, probeId, finding });
    this.#states.set(id, next);
    return next;
  }

  async #run(descriptor: HarnessDescriptor, options: HarnessProbeOptions): Promise<ProbeFinding> {
    const pathEnv = options.path ?? process.env.PATH ?? process.env.Path ?? "";
    const missing: ProbeFinding = { kind: HarnessAvailability.Missing, installHint: descriptor.installHint };
    const exe = (options.resolve ?? resolveExecutable)(descriptor, pathEnv);
    if (exe === null) {
      return missing;
    }
    const spawn = options.spawn ?? bunSpawn;
    const spawnOptions: SpawnOptions = { env: minimalEnv(process.env, pathEnv), timeoutMs: options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS };
    const versionRun = await spawn([exe, ...descriptor.versionArgv], spawnOptions);
    if (versionRun.timedOut || versionRun.exitCode !== 0) {
      return missing;
    }
    const checked = classifyVersion(descriptor, `${versionRun.stdout}\n${versionRun.stderr}`);
    if (checked.kind !== "ok") {
      return checked;
    }
    if (descriptor.authStatusArgv === null) {
      // No status command is known: cannot tell, so a working version counts as ready.
      return { kind: HarnessAvailability.Ready, version: checked.version };
    }
    const authRun = await spawn([exe, ...descriptor.authStatusArgv], spawnOptions);
    // A timeout or a failure to start says nothing about the login; only a clean nonzero exit means signed out.
    if (!authRun.timedOut && authRun.exitCode !== null && authRun.exitCode !== 0) {
      return { kind: HarnessAvailability.SignedOut, version: checked.version };
    }
    return { kind: HarnessAvailability.Ready, version: checked.version };
  }
}
