import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync, closeSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";

import { DEFAULT_DEV_PORT } from "../apps/agent-harness-app/DevPort";
import { clearStaleRegistration, descendantsOf, listRunning, namesDataDir, staleOf, stopInstanceProcesses } from "./StopStaleDesktop";
import type { Running } from "./StopStaleDesktop";

const ROOT = resolve(import.meta.dir, "..");
const APP = join(ROOT, "apps", "agent-harness-app");
const BASE_IDENTIFIER = "com.agentharness.desktop";
export const PORT_FIRST = 14200;
export const PORT_LAST = 14999;
export const DEFAULT_MODEL_PROFILE = "pc-aws-sso";
export const DEFAULT_AWS_PROFILE = "root-dev";
const STEP_LIMIT_MS = { resources: 30_000, prepare: 120_000, sidecar: 600_000, registration: 30_000, vite: 120_000, app: 30 * 60_000 } as const;


export function validateSlug(value: string | undefined): string {
  if (value === undefined || !/^[a-z0-9][a-z0-9-]{0,23}$/.test(value) || value.endsWith("-")) {
    throw new Error(`--name must be 1 to 24 characters of a-z, 0-9 and "-" (not first or last "-"), got ${JSON.stringify(value ?? null)}`);
  }
  return value;
}

export type InstancePaths = { readonly dataDir: string; readonly originalDataDir: string; readonly stateDir: string; readonly runFile: string; readonly logFile: string; readonly configFile: string };

export function instancePaths(slug: string, env: Readonly<Record<string, string | undefined>>): InstancePaths {
  const roaming = env.APPDATA;
  const local = env.LOCALAPPDATA;
  if (roaming === undefined || roaming === "" || local === undefined || local === "") throw new Error("APPDATA and LOCALAPPDATA are needed (Windows)");
  const originalDataDir = join(roaming, BASE_IDENTIFIER);
  const dataDir = join(roaming, `${BASE_IDENTIFIER}-${validateSlug(slug)}`);
  if (dataDir.toLowerCase() === originalDataDir.toLowerCase()) throw new Error("the data folder of an instance must not be the original one");
  const stateDir = join(local, "agent-harness-parallel", slug);
  return { dataDir, originalDataDir, stateDir, runFile: join(stateDir, "run.json"), logFile: join(stateDir, "desktop.log"), configFile: join(stateDir, "tauri.config.json") };
}

export async function pickPort(first: number, last: number, isFree: (port: number) => Promise<boolean>, taken: ReadonlySet<number>, offset = 0): Promise<number> {
  const size = last - first + 1;
  for (let i = 0; i < size; i++) {
    const port = first + ((i + offset) % size);
    if (!taken.has(port) && (await isFree(port))) return port;
  }
  throw new Error(`no free port in ${first}-${last}`);
}

type BaseConfig = { app: { windows: Record<string, unknown>[]; security: { devCsp: string } } };

export function tauriConfigOverride(slug: string, port: number, base: BaseConfig, tauriDevOverlay: (port: number) => { build: { devUrl: string }; app: { security: { devCsp: string } } }): Record<string, unknown> {
  const overlay = tauriDevOverlay(port);
  const [main, ...rest] = base.app.windows;
  if (main === undefined) throw new Error("tauri.conf.json has no window");
  return {
    identifier: `${BASE_IDENTIFIER}-${slug}`,
    build: overlay.build,
    app: { windows: [{ ...main, title: `Agent Harness [${slug}]` }, ...rest], security: overlay.app.security },
  };
}

export type Flags = { readonly name?: string; readonly stop: boolean; readonly dryRun: boolean; readonly check: boolean; readonly noWait: boolean; readonly modelProfile?: string; readonly awsProfile?: string; readonly devPort?: number; readonly cargoTarget?: string };

export function parseFlags(argv: readonly string[]): Flags {
  const value = (name: string): string | undefined => {
    const at = argv.indexOf(name);
    if (at < 0) return undefined;
    const next = argv[at + 1];
    if (next === undefined || next.startsWith("--")) throw new Error(`${name} needs a value`);
    return next;
  };
  const known = new Set(["--name", "--stop", "--dry-run", "--check", "--no-wait", "--model-profile", "--aws-profile", "--dev-port", "--cargo-target"]);
  for (const arg of argv) if (arg.startsWith("--") && !known.has(arg)) throw new Error(`unknown flag ${arg} (there is no flag that copies the original data folder)`);
  const port = value("--dev-port");
  if (port !== undefined && (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)) throw new Error(`--dev-port must be 1 to 65535, got "${port}"`);
  return { name: value("--name"), stop: argv.includes("--stop"), dryRun: argv.includes("--dry-run"), check: argv.includes("--check"), noWait: argv.includes("--no-wait"), modelProfile: value("--model-profile"), awsProfile: value("--aws-profile"), devPort: port === undefined ? undefined : Number(port), cargoTarget: value("--cargo-target") };
}

export function instanceEnv(base: Readonly<Record<string, string | undefined>>, flags: Flags, paths: InstancePaths, port: number): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {
    ...base,
    AGENT_HARNESS_MODEL_PROFILE: flags.modelProfile ?? (base.AGENT_HARNESS_MODEL_PROFILE || DEFAULT_MODEL_PROFILE),
    AGENT_HARNESS_DEV_AWS_PROFILE: flags.awsProfile ?? (base.AGENT_HARNESS_DEV_AWS_PROFILE || DEFAULT_AWS_PROFILE),
    AGENT_HARNESS_DATA_DIR: paths.dataDir,
    AGENT_HARNESS_DEV_PORT: String(port),
  };
  if (flags.cargoTarget !== undefined) env.CARGO_TARGET_DIR = resolve(flags.cargoTarget);
  return env;
}

export const SHOWN_ENV = ["AGENT_HARNESS_MODEL_PROFILE", "AGENT_HARNESS_DEV_AWS_PROFILE", "AGENT_HARNESS_DATA_DIR", "AGENT_HARNESS_DEV_PORT", "CARGO_TARGET_DIR"] as const;

export function resourceCopies(root: string): { from: string; to: string }[] {
  const res = join(root, "apps", "agent-harness-app", "src-tauri", "resources");
  return [
    { from: join(root, "apps", "agent-harness-api", "resources", "plugins.desktop.yaml"), to: join(res, "plugins.yaml") },
    { from: join(root, "config", "model_labs.yaml"), to: join(res, "model_labs.yaml") },
    { from: join(root, "config", "model_providers.yaml"), to: join(res, "model_providers.yaml") },
    { from: join(root, "config", "system_prompt.md"), to: join(res, "system_prompt.md") },
  ];
}

export type IsolationFacts = { readonly dataDir: string; readonly originalDataDir: string; readonly port: number; readonly defaultPort: number; readonly root: string; readonly mainRoot: string };

const sameFolder = (a: string, b: string): boolean => resolve(a).toLowerCase() === resolve(b).toLowerCase();

/** The instance must differ from the default app in data folder, port and checkout. */
export function assertIsolated(facts: IsolationFacts): void {
  if (sameFolder(facts.dataDir, facts.originalDataDir)) throw new Error(`the data folder of the instance is the default one: ${facts.dataDir}`);
  if (facts.port === facts.defaultPort) throw new Error(`the port ${facts.port} is the port of the default app`);
  if (sameFolder(facts.root, facts.mainRoot)) throw new Error(`this is the main checkout (${facts.root}): use a dedicated worktree`);
}

/** The first entry of git worktree list is the main checkout. */
export function mainWorktreeOf(porcelain: string): string {
  const line = porcelain.split(/\r?\n/).find((one) => one.startsWith("worktree "));
  if (line === undefined) throw new Error("could not find the main checkout in git worktree list");
  return line.slice("worktree ".length).trim();
}

function mainWorktree(): string {
  const out = spawnSync("git", ["worktree", "list", "--porcelain"], { cwd: ROOT, encoding: "utf8", timeout: 10_000 });
  if (out.status !== 0) throw new Error(`could not run git worktree list: ${(out.stderr || "").trim() || `exit ${out.status}`}`);
  return mainWorktreeOf(out.stdout);
}

/** An app of this checkout that no parallel instance owns: the default app, or another way of starting it. */
export function findForeignApp(running: readonly Running[], root: string, records: readonly { readonly pid: number; readonly dataDir: string }[]): Running | undefined {
  const owned = new Set(records.flatMap((record) => descendantsOf(running, record.pid).map((one) => one.id)));
  return staleOf(running, root).find((one) => one.name.toLowerCase() === "agent-harness-app.exe" && !owned.has(one.id) && !records.some((record) => namesDataDir(one.command, record.dataDir)));
}

export type RunRecord = { slug: string; pid: number; root: string; vitePort: number; dataDir: string; stateDir: string; logFile: string; hostLog: string; startedAt: string };


const t0 = Date.now();
const say = (line: string): void => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${line}`);

const portFree = (port: number, host: string): Promise<boolean> =>
  new Promise((done) => {
    const server = createServer();
    server.once("error", (error: NodeJS.ErrnoException) => done(error.code === "EAFNOSUPPORT" || error.code === "EADDRNOTAVAIL"));
    server.once("listening", () => server.close(() => done(true)));
    server.listen(port, host);
  });
const isFree = async (port: number): Promise<boolean> => (await portFree(port, "127.0.0.1")) && (await portFree(port, "::1"));

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const stateRoot = (env: Readonly<Record<string, string | undefined>>): string => join(env.LOCALAPPDATA ?? "", "agent-harness-parallel");

function otherRuns(env: Readonly<Record<string, string | undefined>>, slug: string | null): RunRecord[] {
  const root = stateRoot(env);
  if (!existsSync(root)) return [];
  return readdirSync(root).filter((name) => name !== slug && existsSync(join(root, name, "run.json"))).flatMap((name) => {
    try {
      return [JSON.parse(readFileSync(join(root, name, "run.json"), "utf8")) as RunRecord];
    } catch {
      return [];
    }
  });
}

async function step(label: string, limitMs: number, command: string[], cwd: string, env: Record<string, string | undefined>, logFd: number): Promise<void> {
  say(`step: ${label}`);
  const child = Bun.spawn(command, { cwd, env, stdin: "ignore", stdout: logFd, stderr: logFd, windowsHide: true });
  const ticker = setInterval(() => say(`step: ${label} still running`), 10_000);
  let stale = false;
  const timer = setTimeout(() => {
    stale = true;
    console.error(`STALE: ${label}`);
    spawnSync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"]);
  }, limitMs);
  const code = await child.exited;
  clearInterval(ticker);
  clearTimeout(timer);
  if (stale || code !== 0) throw new Error(`step failed: ${label} (${stale ? "stale" : `exit ${code}`}); see the log`);
}

async function waitFor(label: string, limitMs: number, check: () => Promise<boolean>): Promise<boolean> {
  const end = Date.now() + limitMs;
  let next = 0;
  while (Date.now() < end) {
    if (await check()) return true;
    if (Date.now() >= next) {
      say(`waiting: ${label}`);
      next = Date.now() + 10_000;
    }
    await Bun.sleep(1000);
  }
  console.error(`STALE: ${label}`);
  return false;
}

function plan(slug: string, flags: Flags, paths: InstancePaths, port: number, env: Record<string, string | undefined>, config: Record<string, unknown>): string[] {
  const tauri = ["bun", "scripts/Tauri.ts", "dev", "--no-watch", "--config", paths.configFile];
  return [
    `instance        ${slug}${flags.dryRun ? " (dry run: nothing is written or started)" : ""}`,
    `checkout        ${ROOT}`,
    `vite port       ${port} (devUrl http://localhost:${port})`,
    `data folder     ${paths.dataDir}   (the original ${paths.originalDataDir} is never touched)`,
    `state folder    ${paths.stateDir}`,
    `log             ${paths.logFile}`,
    `host log        ${join(paths.dataDir, "logs", "host.log")} (written by the instance when its build has the host log)`,
    `tauri config    ${paths.configFile}`,
    `environment     ${SHOWN_ENV.filter((name) => env[name] !== undefined).map((name) => `${name}=${env[name]}`).join("  ")}`,
    `steps           1 copy missing resource files  2 bun scripts/EnsureWorkspace.ts + ClearViteCache.ts  3 bun run --cwd apps/agent-harness-app sidecar  4 registration check of the data folder above  5 ${tauri.join(" ")} (detached, in ${APP})`,
    `tauri config    ${JSON.stringify(config)}`,
    "isolation       ok (data folder, port and checkout differ from the default app; no non-parallel app of this checkout runs)",
    `stop            bun scripts/DesktopParallel.ts --name ${slug} --stop`,
  ];
}

async function start(flags: Flags): Promise<number> {
  const slug = validateSlug(flags.name);
  const paths = instancePaths(slug, process.env);
  const others = otherRuns(process.env, slug);
  const taken = new Set(others.map((one) => one.vitePort));
  const foreign = findForeignApp(listRunning(), ROOT, otherRuns(process.env, null));
  if (foreign !== undefined) {
    console.error("this checkout runs a non-parallel app; use another worktree");
    return 1;
  }
  if (flags.check) {
    const port = flags.devPort ?? (await pickPort(PORT_FIRST, PORT_LAST, isFree, taken, Math.floor(Math.random() * (PORT_LAST - PORT_FIRST))));
    assertIsolated({ dataDir: paths.dataDir, originalDataDir: paths.originalDataDir, port, defaultPort: DEFAULT_DEV_PORT, root: ROOT, mainRoot: mainWorktree() });
    console.log("isolation: ok");
    return 0;
  }
  const mine = existsSync(paths.runFile) ? (JSON.parse(readFileSync(paths.runFile, "utf8")) as RunRecord) : undefined;
  if (mine !== undefined && alive(mine.pid)) {
    console.error(`instance "${slug}" is running (pid ${mine.pid}, port ${mine.vitePort}): stop it first with --stop`);
    return 1;
  }
  const sameRoot = others.find((one) => resolve(one.root).toLowerCase() === ROOT.toLowerCase() && alive(one.pid));
  if (sameRoot !== undefined) {
    console.error(`this checkout already runs instance "${sameRoot.slug}": both would build into the same src-tauri/target. Use another worktree, or stop it.`);
    return 1;
  }
  const port = flags.devPort ?? (await pickPort(PORT_FIRST, PORT_LAST, isFree, taken, Math.floor(Math.random() * (PORT_LAST - PORT_FIRST))));
  if (flags.devPort !== undefined && (taken.has(port) || !(await isFree(port)))) throw new Error(`port ${port} is not free`);
  assertIsolated({ dataDir: paths.dataDir, originalDataDir: paths.originalDataDir, port, defaultPort: DEFAULT_DEV_PORT, root: ROOT, mainRoot: mainWorktree() });
  const env = instanceEnv(process.env, flags, paths, port);
  const { tauriDevOverlay } = (await import(join(APP, "DevPort"))) as { tauriDevOverlay: Parameters<typeof tauriConfigOverride>[3] };
  const base = JSON.parse(readFileSync(join(APP, "src-tauri", "tauri.conf.json"), "utf8")) as BaseConfig;
  const config = tauriConfigOverride(slug, port, base, tauriDevOverlay);
  for (const line of plan(slug, flags, paths, port, env, config)) console.log(line);
  if (flags.dryRun) return 0;

  mkdirSync(paths.stateDir, { recursive: true });
  mkdirSync(paths.dataDir, { recursive: true });
  writeFileSync(paths.configFile, `${JSON.stringify(config, null, 2)}\n`);
  const logFd = openSync(paths.logFile, "a");
  try {
    say("step: copy missing resource files");
    for (const { from, to } of resourceCopies(ROOT)) if (!existsSync(to)) { mkdirSync(join(to, ".."), { recursive: true }); cpSync(from, to); }
    await step("workspace links", STEP_LIMIT_MS.prepare, ["bun", "scripts/EnsureWorkspace.ts"], ROOT, env, logFd);
    await step("Vite cache", STEP_LIMIT_MS.prepare, ["bun", "scripts/ClearViteCache.ts"], ROOT, env, logFd);
    await step("sidecar (managed build with the AWS profile and the port)", STEP_LIMIT_MS.sidecar, ["bun", "run", "--cwd", "apps/agent-harness-app", "sidecar"], ROOT, env, logFd);
    say("step: registration check (own data folder only)");
    const registration = clearStaleRegistration(ROOT, paths.dataDir, { read: (path) => JSON.parse(readFileSync(path, "utf8")), exists: existsSync, backup: (from, to) => cpSync(from, to, { recursive: true }), remove: (path) => rmSync(path), running: listRunning });
    say(`registration: ${registration.note}`);
  } finally {
    closeSync(logFd);
  }

  const out = openSync(paths.logFile, "a");
  const child = spawn("bun", ["scripts/Tauri.ts", "dev", "--no-watch", "--config", paths.configFile], { cwd: APP, env: env as NodeJS.ProcessEnv, detached: true, stdio: ["ignore", out, out], windowsHide: true, shell: false });
  child.unref();
  closeSync(out);
  if (child.pid === undefined) throw new Error("tauri did not start");
  const record: RunRecord = { slug, pid: child.pid, root: ROOT, vitePort: port, dataDir: paths.dataDir, stateDir: paths.stateDir, logFile: paths.logFile, hostLog: join(paths.dataDir, "logs", "host.log"), startedAt: new Date().toISOString() };
  writeFileSync(paths.runFile, `${JSON.stringify(record, null, 2)}\n`);
  say(`started: pid ${record.pid}, vite port ${port}`);
  say(`log: ${paths.logFile}`);
  say(`data: ${paths.dataDir}`);
  if (flags.noWait) return 0;
  const viteUp = await waitFor(`vite on ${port}`, STEP_LIMIT_MS.vite, async () => {
    try {
      return (await fetch(`http://localhost:${port}/`, { signal: AbortSignal.timeout(2000) })).ok;
    } catch {
      return false;
    }
  });
  if (!viteUp) return 1;
  say("vite answers; the first Rust build of this checkout can take many minutes");
  const appUp = await waitFor("the app window process", STEP_LIMIT_MS.app, async () => !alive(record.pid) || staleOf(listRunning(), ROOT).some((one) => one.name.toLowerCase() === "agent-harness-app.exe"));
  if (!alive(record.pid)) {
    console.error(`the instance ended early: read ${paths.logFile}`);
    return 1;
  }
  say(appUp ? `ready: window "Agent Harness [${slug}]"` : "not ready in time (see STALE above); it keeps building, follow the log");
  return appUp ? 0 : 1;
}

function stop(flags: Flags): number {
  const slug = validateSlug(flags.name);
  const paths = instancePaths(slug, process.env);
  if (!existsSync(paths.runFile)) {
    console.log(`instance "${slug}" has no run record: nothing to stop`);
    return 0;
  }
  const record = JSON.parse(readFileSync(paths.runFile, "utf8")) as RunRecord;
  say(`stopping "${slug}" (pid ${record.pid}, process tree)`);
  const { stopped, failed } = stopInstanceProcesses(record);
  if (stopped.length > 0) say(`stopped: ${stopped.map((one) => `${one.name} (${one.id})`).join(", ")}`);
  for (const one of failed) console.error(`could not stop ${one.process.name} (${one.process.id}): ${one.why}`);
  rmSync(paths.runFile, { force: true });
  say("stopped; the data folder is kept");
  return failed.length > 0 ? 1 : 0;
}

if (import.meta.main) {
  try {
    const flags = parseFlags(process.argv.slice(2));
    process.exit(flags.stop ? stop(flags) : await start(flags));
  } catch (error) {
    console.error(`desktop-parallel: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
