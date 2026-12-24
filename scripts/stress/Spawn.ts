import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";

import { consumerRows } from "@agent-harness/api/ConsumerPlugins";

import { defaultCommand, spawnSidecar } from "../golden/SpawnSidecar";
import type { SpawnedSidecar } from "../golden/SpawnSidecar";
import { AGENTS_DIR_ENV } from "./Agents";
import { isolationEnv } from "../golden/Steps";

export const STRESS_PROFILE = "stress-mock-wide";
export const STRESS_MODEL = "stress:mock";
export const PROFILE_ENV = "AGENT_HARNESS_MODEL_PROFILE";
export const PROJECTS_DIR_ENV = "AGENT_HARNESS_PROJECTS_DIR";
/** A folder name: the host runs with bun --cpu-prof and writes its CPU profile there when it exits (a diagnosis aid, off by default). */
export const CPU_PROF_DIR_ENV = "AGENT_HARNESS_STRESS_CPU_PROF_DIR";
export const LOCK_FILE_NAME = "agent-harness-stress.lock";
const HOST_LOG_PARTS = ["logs", "host.log"] as const;

const DATA_PLACEHOLDER = "${data}";
const PROFILES_PARTS = ["config", "profiles"] as const;
const ROOT = join(import.meta.dir, "..", "..");

function expandData(value: unknown, data: string): unknown {
  if (typeof value === "string") return value.split(DATA_PLACEHOLDER).join(data);
  if (Array.isArray(value)) return value.map((item) => expandData(item, data));
  if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, expandData(item, data)]));
  return value;
}

/** The plugin rows of a stress host: the consumer rows without the scripted fake, the model catalogue of the profile, and the profile rows with the data folder filled in. */
export function stressRows(dataDir: string, profile: string): readonly Record<string, unknown>[] {
  const dir = join(ROOT, ...PROFILES_PARTS, profile);
  const own = (Bun.YAML.parse(readFileSync(join(dir, "plugins.yaml"), "utf8")) as { plugins?: Record<string, unknown>[] } | null)?.plugins ?? [];
  const rows = consumerRows(dataDir).flatMap((row) => {
    if (row["id"] === "fake") return [];
    return [row];
  });
  return [...rows, ...own.map((row) => ({ ...row, options: expandData(row["options"], dataDir) }))];
}

export type StressHost = {
  readonly url: string;
  readonly port: number;
  readonly token: string;
  readonly dataDir: string;
  readonly pid: number;
  readonly hostLogPath: string;
  readonly sidecar: SpawnedSidecar;
  stop(): Promise<{ exitCode: number }>;
};

export type StartStressHostOptions = {
  readonly id: string;
  readonly profile?: string;
  /** An os.constants.priority value; default below normal. */
  readonly priority?: number;
  readonly listenTimeoutMs?: number;
  /** Runs after the folders exist and before the host starts: seeds the data folder or the projects folder. */
  readonly prepare?: (dirs: StressDirs) => Promise<void>;
  /** Catalog agents (file name to text) written to an isolated agents folder the host reads (AGENT_HARNESS_AGENTS_DIR). */
  readonly agentFiles?: Readonly<Record<string, string>>;
};

export type StressDirs = { readonly root: string; readonly data: string; readonly projects: string };

/** Lowers the priority of one pid. Best effort: it never throws. Returns whether it worked. */
export function lowerPriority(pid: number, priority: number = os.constants.priority.PRIORITY_BELOW_NORMAL): boolean {
  try {
    os.setPriority(pid, priority);
    return true;
  } catch {
    return false;
  }
}

export function hostLogPathOf(dataDir: string): string {
  return join(dataDir, ...HOST_LOG_PARTS);
}

function removeTree(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch {
  }
}

/** Starts one isolated host: own temp folders, own port and token, the mock model, below-normal priority. */
export async function startStressHost(options: StartStressHostOptions): Promise<StressHost> {
  const profile = options.profile ?? STRESS_PROFILE;
  const root = mkdtempSync(join(os.tmpdir(), `agent-harness-stress-${options.id}-`));
  const projects = join(root, "projects");
  mkdirSync(projects, { recursive: true });
  const data = join(root, "data");
  mkdirSync(data, { recursive: true });
  const plugins = join(root, "plugins.json");
  const agents = join(root, "agents");
  mkdirSync(agents, { recursive: true });
  for (const [file, text] of Object.entries(options.agentFiles ?? {})) writeFileSync(join(agents, file), text);
  let sidecar: SpawnedSidecar;
  try {
    await options.prepare?.({ root, data, projects });
    writeFileSync(plugins, JSON.stringify({ plugins: stressRows(data, profile) }));
    sidecar = await spawnSidecar({
      dataDir: data,
      plugins,
      id: `stress-${options.id}`,
      agentModel: STRESS_MODEL,
      ...(process.env[CPU_PROF_DIR_ENV] ? { command: ["bun", "--cpu-prof", "--cpu-prof-dir", process.env[CPU_PROF_DIR_ENV]!, ...defaultCommand().slice(1)] } : {}),
      env: { ...isolationEnv(root), [PROJECTS_DIR_ENV]: projects, [PROFILE_ENV]: profile, [AGENTS_DIR_ENV]: agents },
      ...(options.listenTimeoutMs === undefined ? {} : { listenTimeoutMs: options.listenTimeoutMs }),
    });
  } catch (error) {
    removeTree(root);
    throw error;
  }
  lowerPriority(sidecar.pid, options.priority);
  let pending: Promise<{ exitCode: number }> | undefined;
  return {
    url: sidecar.url,
    port: sidecar.port,
    token: sidecar.token,
    dataDir: sidecar.dataDir,
    pid: sidecar.pid,
    hostLogPath: hostLogPathOf(sidecar.dataDir),
    sidecar,
    stop: () => (pending ??= sidecar.stop().finally(() => removeTree(root))),
  };
}

export type LockDeps = {
  readonly path?: string;
  readonly timeoutMs: number;
  readonly pollMs?: number;
  readonly pid?: number;
  readonly pidAlive?: (pid: number) => boolean;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
  readonly log?: (line: string) => void;
};

export type StressLock = { readonly path: string; release(): void };

export const STALE_LOCK_MESSAGE = "STALE: stress lock";

export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function readOwner(path: string): number | undefined {
  try {
    const value = Number.parseInt(readFileSync(path, "utf8").trim(), 10);
    return Number.isInteger(value) && value > 0 ? value : undefined;
  } catch {
    return undefined;
  }
}

function tryCreate(path: string, pid: number): boolean {
  try {
    const fd = openSync(path, "wx");
    try {
      writeSync(fd, String(pid));
    } finally {
      closeSync(fd);
    }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

/** One stress run at a time: an exclusive lock file holding the owner pid. A dead owner's lock is taken over. */
export async function acquireStressLock(deps: LockDeps): Promise<StressLock> {
  const path = deps.path ?? join(os.tmpdir(), LOCK_FILE_NAME);
  const pid = deps.pid ?? process.pid;
  const alive = deps.pidAlive ?? processAlive;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((line: string) => console.error(line));
  const pollMs = deps.pollMs ?? 1000;
  const deadline = now() + deps.timeoutMs;
  let announced = false;
  for (;;) {
    if (tryCreate(path, pid)) break;
    const owner = readOwner(path);
    if (owner === undefined || !alive(owner)) {
      log(`stress lock: taking over the lock of ${owner === undefined ? "an unreadable owner" : `dead pid ${owner}`}`);
      removeTree(path);
      continue;
    }
    if (now() >= deadline) {
      log(`${STALE_LOCK_MESSAGE} held by pid ${owner} for ${deps.timeoutMs} ms`);
      throw new Error(STALE_LOCK_MESSAGE);
    }
    if (!announced) {
      log(`stress lock: waiting for pid ${owner} to finish its stress run`);
      announced = true;
    }
    await sleep(pollMs);
  }
  let released = false;
  return {
    path,
    release() {
      if (released) return;
      released = true;
      if (existsSync(path) && readOwner(path) === pid) removeTree(path);
    },
  };
}
