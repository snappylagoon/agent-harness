// The rebuild of the desktop app, run by the app itself ("Rebuild the app" in the command palette) or by hand:
//   bun apps/agent-harness-app/scripts/RebuildDesktop.ts --data <app data folder> --root <running checkout> [--profile <name>] [--ref dev]
//
// It runs apart from the app (the native command starts it detached), because the last step stops the app.
//   1. build: a clean worktree of the ref (a "slot"), the optional per-machine hook, the dependencies, the managed build.
//      The app keeps running. Two slots take turns, because a running exe is locked and cannot be built over.
//   2. ready_to_swap: it waits for the person's "go" (a file the app writes), for at most 30 minutes.
//   3. swap: stop the running app, run the new build (the managed run step), report `done`.
// A failed or canceled build leaves the running app alone. State lives in `<data>/rebuild/status.json` (see State.ts).
//
// The per-machine hook is `local/rebuild.json` (git-ignored): { "before": { "<profile>": ["bun", "run", "local", "<script>"] } }.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, cpSync, copyFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { PROFILE_PATTERN, RebuildEventKind, RebuildPhase, RebuildState, IDLE, parseStatus, slotFor, stepRebuild } from "../src/features/rebuild/State";
import type { RebuildEvent, RebuildStatus } from "../src/features/rebuild/State";
import { buildEnv, hookOf, slotsOf } from "../src/features/rebuild/Plan";

export const GO_FILE = "go";
export const CANCEL_FILE = "cancel";
export const LOCK_FILE = "lock";
export const STATUS_FILE = "status.json";
export const LAST_PROFILE_FILE = "last-profile.txt";
export const BEAT_MS = 5_000;
export const WAIT_FOR_GO_MS = 30 * 60_000;
export const BUILD_MS = 40 * 60_000;
export const SWAP_MS = 5 * 60_000;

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

async function main(argv: readonly string[]): Promise<number> {
  if (process.platform !== "win32") throw new Error("the rebuild runs on Windows only");
  const data = resolve(arg(argv, "--data"));
  const root = resolve(arg(argv, "--root"));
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

  const main = mainCheckoutOf(root);
  const slot = slotFor(root, slotsOf(main));
  let status: RebuildStatus = IDLE;
  const apply = (event: RebuildEvent): void => {
    status = stepRebuild(status, event);
    write(file(STATUS_FILE), JSON.stringify(status));
  };
  apply({ kind: RebuildEventKind.Start, profile, ref, slot, now: Date.now() });
  writeFileSync(file(LAST_PROFILE_FILE), profile);
  const beat = setInterval(() => apply({ kind: RebuildEventKind.Beat, now: Date.now() }), BEAT_MS);

  let child: { readonly pid: number; kill(): void } | null = null;
  const canceled = (): boolean => existsSync(file(CANCEL_FILE));
  const watch = setInterval(() => {
    if (canceled() && child !== null) killTree(child.pid);
  }, 1000);
  const check = (step: string): void => {
    if (canceled()) throw new Stop(step, "canceled", true);
  };
  /** Runs one command to its end, writes its output to the log, and stops on a non-zero exit, a timeout or a cancel. */
  const run = async (step: string, cmd: readonly string[], cwd: string, env: Record<string, string | undefined>, timeoutMs: number): Promise<void> => {
    check(step);
    log(`${step}: ${cmd.join(" ")}`);
    const proc = Bun.spawn([...cmd], { cwd, env: env as Record<string, string>, stdout: "inherit", stderr: "inherit", stdin: "ignore", windowsHide: true });
    child = proc;
    const timer = setTimeout(() => killTree(proc.pid), timeoutMs);
    const code = await proc.exited;
    clearTimeout(timer);
    child = null;
    check(step);
    if (code !== 0) throw new Stop(step, `${cmd.join(" ")} exited with ${code}`);
  };
  const phase = (next: RebuildPhase): void => apply({ kind: RebuildEventKind.Phase, phase: next, now: Date.now() });

  try {
    const env = buildEnv(process.env, profile);
    const bun = process.execPath;

    phase(RebuildPhase.Prepare);
    const git = (cwd: string, ...args: string[]): string => {
      const result = Bun.spawnSync(["git", ...args], { cwd, windowsHide: true });
      if (result.exitCode !== 0) throw new Stop("prepare", `git ${args.join(" ")}: ${result.stderr.toString().trim()}`);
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
    await run("build", [bun, "run", "app:desktop:local:build"], slot, env, BUILD_MS);
    apply({ kind: RebuildEventKind.Built, commit, now: Date.now() });
    log(`built ${commit}; waiting for the go to swap`);

    const until = Date.now() + WAIT_FOR_GO_MS;
    while (!existsSync(file(GO_FILE))) {
      check("wait");
      if (Date.now() > until) throw new Stop("wait", "nobody confirmed the swap in 30 minutes; the build is kept for the next try");
      await Bun.sleep(500);
    }
    check("wait");
    apply({ kind: RebuildEventKind.Go, now: Date.now() });

    log("swap: stopping the running app");
    await run("stop", [bun, join(root, "scripts", "StopStaleDesktop.ts")], root, env, 2 * 60_000);
    log("swap: starting the new build");
    await run("run", [bun, "run", "app:desktop:local:run"], slot, env, SWAP_MS);
    apply({ kind: RebuildEventKind.Finished, now: Date.now() });
    log(`done: ${commit}`);
    return 0;
  } catch (error) {
    const stop = error instanceof Stop ? error : new Stop("runner", error instanceof Error ? error.message : String(error));
    apply(stop.canceled ? { kind: RebuildEventKind.Cancel, now: Date.now() } : { kind: RebuildEventKind.Fail, step: stop.step, error: stop.message, now: Date.now() });
    log(`${stop.canceled ? "canceled" : "failed"} at ${stop.step}: ${stop.message}`);
    return stop.canceled ? 0 : 1;
  } finally {
    clearInterval(beat);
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

function killTree(pid: number): void {
  Bun.spawnSync(["taskkill.exe", "/PID", String(pid), "/T", "/F"], { windowsHide: true });
}

/** The main checkout: the parent of the git common directory (a slot is a worktree of it). */
export function mainCheckoutOf(root: string): string {
  const result = Bun.spawnSync(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: root, windowsHide: true });
  if (result.exitCode !== 0) throw new Stop("prepare", `${root} is not a git checkout`);
  return dirname(resolve(result.stdout.toString().trim()));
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
    const source = pick(from);
    if (source === null) throw new Stop("install", `no source for ${from}`);
    copyFileSync(source, join(resources, to));
  }
  const profilePlugins = join(slot, "local", "profiles", profile, "plugins.yaml");
  if (profile !== "" && existsSync(profilePlugins)) copyFileSync(profilePlugins, join(resources, "profile_plugins.yaml"));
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
