// The rebuild of the desktop app, run by the app itself ("Rebuild the app" in the command palette) or by hand:
//   bun apps/agent-harness-app/scripts/RebuildDesktop.ts [--spawn] --data <app data folder> --root <running checkout> [--profile <name>] [--ref dev]
//
// It runs apart from the app (with `--spawn`, it opens `<data>/rebuild/rebuild.log`, starts a detached background copy of itself and exits
// at once), because the last step stops the app.
//   1. build: a clean worktree of the ref (a "slot"), the optional per-machine hook, the dependencies, the managed build.
//      The app keeps running. Two slots take turns, because a running exe is locked and cannot be built over.
//   2. ready_to_swap: it waits for the person's "go" (a file the app writes), for at most 30 minutes.
//   3. swap: stop the running app, run the new build (the managed run step), report `done`.
// A failed or canceled build leaves the running app alone. State lives in `<data>/rebuild/status.json` (see State.ts).
//
// The per-machine hook is `local/rebuild.json` (git-ignored): { "before": { "<profile>": ["bun", "run", "local", "<script>"] } }.
import { refreshDesktopShortcut } from "./DesktopShortcut";
import { spawn } from "node:child_process";
import { closeSync, copyFileSync, cpSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PROFILE_PATTERN, RebuildEventKind, RebuildPhase, RebuildState, IDLE, parseStatus, slotFor, stepRebuild } from "../src/features/rebuild/State";
import type { RebuildEvent, RebuildStatus } from "../src/features/rebuild/State";
import { buildEnv, hookOf, launchEnv, plainWindowsPath, slotsOf } from "../src/features/rebuild/Plan";
import { GuardState, nativeGuardPorts, proceed, runGuard } from "./RebuildGuard";
import { listRunning, staleOf } from "./StopStaleDesktop";

export const GO_FILE = "go";
/** What the go file says when the person chose to stop the running turns; an empty file waits for them to end. */
export const FORCE_GO = "force";
export const CANCEL_FILE = "cancel";
export const LOCK_FILE = "lock";
export const STATUS_FILE = "status.json";
export const LOG_FILE = "rebuild.log";
export const LAST_PROFILE_FILE = "last-profile.txt";
export const BEAT_MS = 5_000;
export const WAIT_FOR_GO_MS = 30 * 60_000;
export const BUILD_MS = 40 * 60_000;
export const SWAP_MS = 5 * 60_000;
export const WAIT_FOR_TURNS_MS = 30 * 60_000;

const MACHINE_ENV_KEY = "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment";
const USER_ENV_KEY = "HKCU\\Environment";

class Stop extends Error {
  constructor(
    readonly step: string,
    message: string,
    readonly canceled = false,
  ) {
    super(message);
  }
}

function arg(argv: readonly string[], name: string, fallback: string | null = null): string {
  const at = argv.indexOf(name);
  const value = at >= 0 ? argv[at + 1] : undefined;
  if (value !== undefined) return value;
  if (fallback !== null) return fallback;
  throw new Error(`${name} is required`);
}

const getCaseInsensitive = (env: Readonly<Record<string, string | undefined>>, name: string): string | undefined => {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === target && value !== undefined && value !== "") return value;
  }
  return undefined;
};

const setIfMissing = (env: Record<string, string | undefined>, name: string, value: string): void => {
  if (getCaseInsensitive(env, name) === undefined) env[name] = value;
};

/** Expands `%NAME%` placeholders case-insensitively against `env`. */
export function expandWindowsVars(text: string, env: Readonly<Record<string, string | undefined>>): string {
  return text.replace(/%([^%]+)%/g, (whole, name: string) => getCaseInsensitive(env, name) ?? whole);
}

function readRegistryPath(systemRoot: string, key: string): string {
  const reg = join(systemRoot, "System32", "reg.exe");
  if (!existsSync(reg)) return "";
  const out = Bun.spawnSync([reg, "query", key, "/v", "Path"], { env: { SystemRoot: systemRoot }, timeout: 5_000, windowsHide: true });
  if (out.exitCode !== 0) return "";
  return /\bPath\s+REG_(?:EXPAND_)?SZ\s+([^\r\n]+)/i.exec(out.stdout.toString())?.[1]?.trim() ?? "";
}

export type WindowsEnvPorts = {
  readonly bunPath?: string;
  readonly home?: string;
  readonly temp?: string;
  readonly registryPaths?: (systemRoot: string) => readonly string[];
};

/**
 * Completes the Windows build environment when the running app started under the managed launcher's scrubbed 6-variable environment
 * (`SystemRoot`, `APPDATA`, `LOCALAPPDATA`, `TEMP`, `TMP`, `AGENT_HARNESS_DATA_DIR`), where `PATH`, `SystemDrive`, `USERPROFILE` and
 * `ComSpec` were cleared. Keeps `buildEnv`'s rule that no `AGENT_HARNESS_*` or `TAURI_*` variable from the running app leaks in.
 */
export function windowsRunnerEnv(source: Readonly<Record<string, string | undefined>>, profile: string, ports: WindowsEnvPorts = {}): Record<string, string | undefined> {
  const env = buildEnv(source, profile);
  const bunPath = plainWindowsPath(ports.bunPath ?? process.execPath);
  const systemRoot = plainWindowsPath(getCaseInsensitive(env, "SystemRoot") ?? getCaseInsensitive(env, "windir") ?? "C:\\Windows");
  const systemDrive = getCaseInsensitive(env, "SystemDrive") ?? (/^[A-Za-z]:/.exec(systemRoot)?.[0] ?? "C:");
  const home = plainWindowsPath(getCaseInsensitive(env, "USERPROFILE") ?? ports.home ?? homedir());
  const homeDrive = /^[A-Za-z]:/.exec(home)?.[0] ?? systemDrive;
  const temp = plainWindowsPath(getCaseInsensitive(env, "TEMP") ?? getCaseInsensitive(env, "TMP") ?? ports.temp ?? tmpdir());

  setIfMissing(env, "SystemRoot", systemRoot);
  setIfMissing(env, "windir", systemRoot);
  setIfMissing(env, "SystemDrive", systemDrive);
  setIfMissing(env, "USERPROFILE", home);
  setIfMissing(env, "HOME", home);
  setIfMissing(env, "HOMEDRIVE", homeDrive);
  setIfMissing(env, "HOMEPATH", home.replace(/^[A-Za-z]:/, "") || "\\");
  setIfMissing(env, "APPDATA", join(home, "AppData", "Roaming"));
  setIfMissing(env, "LOCALAPPDATA", join(home, "AppData", "Local"));
  setIfMissing(env, "ProgramFiles", `${systemDrive}\\Program Files`);
  setIfMissing(env, "ProgramFiles(x86)", `${systemDrive}\\Program Files (x86)`);
  setIfMissing(env, "ProgramData", `${systemDrive}\\ProgramData`);
  setIfMissing(env, "ALLUSERSPROFILE", `${systemDrive}\\ProgramData`);
  setIfMissing(env, "ComSpec", join(systemRoot, "System32", "cmd.exe"));
  setIfMissing(env, "PATHEXT", ".COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC");
  setIfMissing(env, "TEMP", temp);
  setIfMissing(env, "TMP", temp);

  const existingPath = getCaseInsensitive(env, "PATH") ?? "";
  const registry = existingPath !== ""
    ? [existingPath]
    : (ports.registryPaths ?? ((root) => [readRegistryPath(root, MACHINE_ENV_KEY), readRegistryPath(root, USER_ENV_KEY)]))(systemRoot);
  const programFiles = getCaseInsensitive(env, "ProgramFiles") ?? `${systemDrive}\\Program Files`;
  const parts = [
    dirname(bunPath),
    ...registry.flatMap((chunk) => expandWindowsVars(chunk, env).split(";")).map((entry) => entry.trim()).filter(Boolean),
    join(home, ".cargo", "bin"),
    join(systemRoot, "System32"),
    systemRoot,
    join(systemRoot, "System32", "Wbem"),
    join(systemRoot, "System32", "WindowsPowerShell", "v1.0"),
    join(programFiles, "Git", "cmd"),
  ];
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === "path" && key !== "PATH") delete env[key];
  }
  const seen = new Set<string>();
  env.PATH = parts
    .filter((entry) => {
      const norm = entry.replace(/[\\/]+$/, "").toLowerCase();
      if (norm === "" || seen.has(norm)) return false;
      seen.add(norm);
      return true;
    })
    .join(delimiter);
  return env;
}

/** Starts a detached copy of `RebuildDesktop.ts` without `--spawn`, writing both stdout and stderr to `<data>/rebuild/rebuild.log`. */
export function spawnDetachedRunner(argv: readonly string[]): number {
  const data = resolve(plainWindowsPath(arg(argv, "--data")));
  const root = resolve(plainWindowsPath(arg(argv, "--root")));
  const profile = arg(argv, "--profile", "");
  const ref = arg(argv, "--ref", "dev");
  if (profile !== "" && !PROFILE_PATTERN.test(profile)) throw new Error(`not a profile name: ${profile}`);
  if (!/^[A-Za-z0-9._/-]+$/.test(ref)) throw new Error(`not a ref: ${ref}`);

  const dir = join(data, "rebuild");
  mkdirSync(dir, { recursive: true });
  const logFd = openSync(join(dir, LOG_FILE), "w");
  try {
    const childArgs = ["--no-install", "--no-env-file", fileURLToPath(import.meta.url), ...argv.filter((item) => item !== "--spawn")];
    const child = spawn(plainWindowsPath(process.execPath), childArgs, {
      cwd: root,
      detached: true,
      stdio: ["ignore", logFd, logFd],
      windowsHide: true,
    });
    child.unref();
    return 0;
  } finally {
    closeSync(logFd);
  }
}

async function main(argv: readonly string[]): Promise<number> {
  if (process.platform !== "win32") throw new Error("the rebuild runs on Windows only");
  if (argv.includes("--spawn")) return spawnDetachedRunner(argv);
  const data = resolve(plainWindowsPath(arg(argv, "--data")));
  const root = resolve(plainWindowsPath(arg(argv, "--root")));
  const profile = arg(argv, "--profile", "");
  const ref = arg(argv, "--ref", "dev");
  if (profile !== "" && !PROFILE_PATTERN.test(profile)) throw new Error(`not a profile name: ${profile}`);
  if (!/^[A-Za-z0-9._/-]+$/.test(ref)) throw new Error(`not a ref: ${ref}`);

  const dir = join(data, "rebuild");
  mkdirSync(dir, { recursive: true });
  const file = (name: string): string => join(dir, name);
  const log = (line: string): void => console.log(`[${new Date().toISOString().slice(11, 19)}] ${line}`);

  // One runner at a time: the lock names its process, and a lock whose process is gone is taken over.
  if (existsSync(file(LOCK_FILE))) {
    const other = Number(readFileSync(file(LOCK_FILE), "utf8").trim());
    const status = parseStatus(readText(file(STATUS_FILE)));
    const fresh = status.state !== RebuildState.Idle && "updatedAt" in status && Date.now() - status.updatedAt < 30_000;
    if (Number.isInteger(other) && other > 0 && alive(other) && fresh) {
      log(`another rebuild is running (process ${other})`);
      return 3;
    }
  }
  writeFileSync(file(LOCK_FILE), String(process.pid));
  for (const stale of [GO_FILE, CANCEL_FILE]) rmSync(file(stale), { force: true });

  const env = windowsRunnerEnv(process.env, profile);
  const bun = plainWindowsPath(process.execPath);
  const systemRoot = getCaseInsensitive(env, "SystemRoot") ?? "C:\\Windows";
  const gitProgram = Bun.which("git", { PATH: env.PATH }) ?? "git";

  let status: RebuildStatus = IDLE;
  const apply = (event: RebuildEvent): void => {
    status = stepRebuild(status, event);
    write(file(STATUS_FILE), JSON.stringify(status));
  };
  let beat: ReturnType<typeof setInterval> | null = null;
  let child: { readonly pid: number; kill(): void } | null = null;
  const canceled = (): boolean => existsSync(file(CANCEL_FILE));
  const watch = setInterval(() => {
    if (canceled() && child !== null) killTree(child.pid, systemRoot);
  }, 1000);
  const check = (step: string): void => {
    if (canceled()) throw new Stop(step, "canceled", true);
  };
  /** Runs one command to its end, writes its output to the log, and stops on a non-zero exit, a timeout or a cancel. */
  const run = async (step: string, cmd: readonly string[], cwd: string, runEnv: Record<string, string | undefined>, timeoutMs: number): Promise<void> => {
    check(step);
    log(`${step}: ${cmd.join(" ")}`);
    const resolved = cmd[0] === "bun" ? [bun, ...cmd.slice(1)] : [...cmd];
    const proc = Bun.spawn(resolved, { cwd, env: runEnv as Record<string, string>, stdout: "inherit", stderr: "inherit", stdin: "ignore", windowsHide: true });
    child = proc;
    const timer = setTimeout(() => killTree(proc.pid, systemRoot), timeoutMs);
    const code = await proc.exited;
    clearTimeout(timer);
    child = null;
    check(step);
    if (code !== 0) throw new Stop(step, `${cmd.join(" ")} exited with ${code}`);
  };
  const phase = (next: RebuildPhase): void => apply({ kind: RebuildEventKind.Phase, phase: next, now: Date.now() });

  try {
    // Enter Building before invoking git so any failure (missing git, invalid checkout) is recorded in status.json.
    apply({ kind: RebuildEventKind.Start, profile, ref, slot: "", now: Date.now() });
    writeFileSync(file(LAST_PROFILE_FILE), profile);
    beat = setInterval(() => apply({ kind: RebuildEventKind.Beat, now: Date.now() }), BEAT_MS);

    const main = mainCheckoutOf(root, env, gitProgram);
    const slot = slotFor(root, slotsOf(main));
    status = { state: RebuildState.Building, phase: RebuildPhase.Prepare, slot, profile, ref, startedAt: status.state === RebuildState.Building ? status.startedAt : Date.now(), updatedAt: Date.now() };
    write(file(STATUS_FILE), JSON.stringify(status));

    phase(RebuildPhase.Prepare);
    const git = (cwd: string, ...args: string[]): string => {
      const result = Bun.spawnSync([gitProgram, ...args], { cwd, env: env as Record<string, string>, timeout: 60_000, windowsHide: true });
      if (result.exitCode !== 0) throw new Stop("prepare", `git ${args.join(" ")}: ${result.stderr.toString().trim() || `exit ${result.exitCode}`}`);
      return result.stdout.toString().trim();
    };
    if (profile !== "" && !existsSync(join(main, "local", "profiles", profile)) && !existsSync(join(main, "config", "profiles", profile))) {
      throw new Stop("prepare", `no profile named ${profile}`);
    }
    if (!existsSync(slot)) {
      mkdirSync(dirname(slot), { recursive: true });
      git(main, "worktree", "add", "--detach", slot, ref);
      log(`created ${slot} at ${ref}`);
    } else {
      // Unstage any generated resource file an earlier run left in the index before checking tracked cleanliness.
      const accidentalResource = join(slot, "apps", "agent-harness-app", "src-tauri", "resources", "profile_plugins.yaml");
      if (existsSync(accidentalResource)) {
        Bun.spawnSync([gitProgram, "rm", "--cached", "-f", "--ignore-unmatch", "--", "apps/agent-harness-app/src-tauri/resources/profile_plugins.yaml"], {
          cwd: slot,
          env: env as Record<string, string>,
          timeout: 15_000,
          windowsHide: true,
        });
      }
      if (git(slot, "status", "--porcelain", "--untracked-files=no") !== "") throw new Stop("prepare", `${slot} has tracked changes; it must stay clean`);
      git(slot, "checkout", "--detach", ref);
      log(`moved ${slot} to ${ref}`);
    }
    const commit = git(slot, "rev-parse", "--short", "HEAD");
    log(`building commit ${commit} (${git(slot, "log", "-1", "--format=%s")})`);

    phase(RebuildPhase.Hook);
    const hook = hookOf(readText(join(main, "local", "rebuild.json")), profile);
    if (hook !== null) await run("hook", hook, main, env, 10 * 60_000);
    else log("no hook for this profile");
    // The git-ignored local/ files (profiles, scripts) are not in a worktree: copy them in.
    for (const part of ["profiles", "scripts"]) {
      const from = join(main, "local", part);
      if (existsSync(from)) cpSync(from, join(slot, "local", part), { recursive: true, force: true });
    }

    phase(RebuildPhase.Install);
    const lock = createHash("sha256").update(readFileSync(join(slot, "bun.lock"))).digest("hex");
    const marker = join(slot, "node_modules", ".rebuild-lock");
    if (!existsSync(marker) || readFileSync(marker, "utf8") !== lock) {
      await run("install", [bun, "install", "--frozen-lockfile"], slot, env, 10 * 60_000);
      mkdirSync(dirname(marker), { recursive: true });
      writeFileSync(marker, lock);
    } else log("dependencies unchanged");
    copyResources(slot, profile);

    phase(RebuildPhase.Build);
    await run("build", [bun, "run", "agha:build:windows:local"], slot, env, BUILD_MS);
    apply({ kind: RebuildEventKind.Built, commit, now: Date.now() });
    log(`built ${commit}; waiting for the go to swap`);

    const until = Date.now() + WAIT_FOR_GO_MS;
    while (!existsSync(file(GO_FILE))) {
      check("wait");
      if (Date.now() > until) throw new Stop("wait", "nobody confirmed the swap in 30 minutes; the build is kept for the next try");
      await Bun.sleep(500);
    }
    check("wait");
    // The running turns decide whether the app may be stopped (apps/agent-harness-app/scripts/RebuildGuard.ts). The state stays ready_to_swap while they
    // are waited for, so the dialog still offers Cancel and "stop them now". Non-interactive: a refusal ends the rebuild, never a hang.
    const goes = (): string => (readText(file(GO_FILE)) ?? "").trim();
    const guard = await runGuard(
      { force: goes() === FORCE_GO, waitMs: WAIT_FOR_TURNS_MS, interactive: false },
      { ...(await nativeGuardPorts(data, () => staleOf(listRunning(), root))), log, canceled, forced: () => goes() === FORCE_GO },
    );
    if (guard.state === GuardState.Canceled) throw new Stop("wait", "canceled", true);
    if (!proceed(guard)) throw new Stop("wait", "agent turns are still running; the app was not stopped. Swap again when they end, or choose to stop them");
    apply({ kind: RebuildEventKind.Go, now: Date.now() });

    log("swap: stopping the running app");
    // The guard above has decided; the stop script must not ask again (it would refuse here, with no one to ask).
    await run("stop", [bun, join(root, "scripts", "StopStaleDesktop.ts"), "--force-stop-turns"], root, env, 2 * 60_000);
    log("swap: starting the new build"); // the guard has decided already, so the launcher does not ask again
    await run("run", [bun, "run", "agha:launch:windows:local"], slot, { ...launchEnv(env, process.env), AGENT_HARNESS_DATA_DIR: data, AGENT_HARNESS_FORCE_STOP_TURNS: "1" }, SWAP_MS);
    // A canceled or failed swap must leave the main checkout pointing at the last working build.
    try {
      refreshDesktopShortcut(main, slot);
    } catch (error) {
      log("The desktop started but the shortcut update failed. " + String(error));
    }
    apply({ kind: RebuildEventKind.Finished, now: Date.now() });
    log(`done: ${commit}`);
    return 0;
  } catch (error) {
    const stop = error instanceof Stop ? error : new Stop("runner", error instanceof Error ? error.message : String(error));
    apply(stop.canceled ? { kind: RebuildEventKind.Cancel, now: Date.now() } : { kind: RebuildEventKind.Fail, step: stop.step, error: stop.message, now: Date.now() });
    log(`${stop.canceled ? "canceled" : "failed"} at ${stop.step}: ${stop.message}`);
    return stop.canceled ? 0 : 1;
  } finally {
    if (beat !== null) clearInterval(beat);
    clearInterval(watch);
    rmSync(file(LOCK_FILE), { force: true });
    for (const spent of [GO_FILE, CANCEL_FILE]) rmSync(file(spent), { force: true });
  }
}

const readText = (path: string): string | null => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};

/** Write whole or not at all: the app reads this file while the runner writes it. */
function write(path: string, text: string): void {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, text);
  try {
    renameSync(temporary, path);
  } catch {
    rmSync(temporary, { force: true }); // the app held the file for a moment; the next write is at most a few seconds away
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function killTree(pid: number, systemRoot = process.env.SystemRoot ?? "C:\\Windows"): void {
  const candidate = join(plainWindowsPath(systemRoot), "System32", "taskkill.exe");
  const program = existsSync(candidate) ? candidate : "taskkill.exe";
  Bun.spawnSync([program, "/PID", String(pid), "/T", "/F"], { timeout: 10_000, windowsHide: true });
}

/** The main checkout: the parent of the git common directory (a slot is a worktree of it). */
export function mainCheckoutOf(root: string, env: Readonly<Record<string, string | undefined>> = process.env, gitProgram = "git"): string {
  const cleanRoot = plainWindowsPath(root);
  const result = Bun.spawnSync([gitProgram, "rev-parse", "--path-format=absolute", "--git-common-dir"], {
    cwd: cleanRoot,
    env: env as Record<string, string>,
    timeout: 15_000,
    windowsHide: true,
  });
  if (result.exitCode !== 0) throw new Stop("prepare", `${cleanRoot} is not a git checkout`);
  return dirname(resolve(plainWindowsPath(result.stdout.toString().trim())));
}

/** `tauri dev` and the managed prepare need the resource files: take each from the profile (local/, then config/profiles), else config/. */
function copyResources(slot: string, profile: string): void {
  const resources = join(slot, "apps", "agent-harness-app", "src-tauri", "resources");
  mkdirSync(resources, { recursive: true });
  const pick = (name: string): string | null =>
    [...(profile === "" ? [] : [join(slot, "local", "profiles", profile, name), join(slot, "config", "profiles", profile, name)]), join(slot, "config", name)].find((path) => existsSync(path)) ?? null;
  for (const [from, to] of [
    ["model_labs.yaml", "model_labs.yaml"],
    ["model_providers.yaml", "model_providers.yaml"],
    ["system_prompt.md", "system_prompt.md"],
    ["plugins.desktop.yaml", "plugins.yaml"],
  ] as const) {
    const source = from === "plugins.desktop.yaml" ? join(slot, "apps", "agent-harness-api", "resources", "plugins.desktop.yaml") : pick(from);
    if (source === null || !existsSync(source)) throw new Stop("install", `no source for ${from}`);
    copyFileSync(source, join(resources, to));
  }
  const profilePlugins = join(slot, "local", "profiles", profile, "plugins.yaml");
  const targetProfilePlugins = join(resources, "profile_plugins.yaml");
  if (profile !== "" && existsSync(profilePlugins)) copyFileSync(profilePlugins, targetProfilePlugins);
  else rmSync(targetProfilePlugins, { force: true });
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(2);
    },
  );
}
