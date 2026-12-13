// Started processes of one e2e run, their logs, bounded waits and the cleanup that kills ONLY what this run started.
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { join } from "node:path";

export type Started = { readonly name: string; readonly pid: number; readonly child: ChildProcess; readonly logFile: string };
export type Listed = { readonly id: number; readonly parent: number; readonly name: string };

const started: Started[] = [];
const extraPids = new Set<number>();
let hooked = false;

/** The error `waitFor` throws; its message starts with `STALE: <label>`. */
export class StaleError extends Error {}

/** Poll `condition` every `everyMs` until it returns a truthy value; after `timeoutMs` print and throw `STALE: <label>`. Never unbounded. */
export async function waitFor<T>(condition: () => T | Promise<T>, timeoutMs: number, label: string, everyMs: number = 250): Promise<NonNullable<T>> {
  const begin = Date.now();
  let last = "";
  while (Date.now() - begin < timeoutMs) {
    try {
      const value = await condition();
      if (value) {
        return value as NonNullable<T>;
      }
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, everyMs));
  }
  const message = `STALE: ${label}${last === "" ? "" : ` (last error: ${last})`}`;
  console.error(message);
  throw new StaleError(message);
}

/** Start a named child; stdout and stderr go to `<runDir>/<name>.log`. It is registered for `cleanupAll`. */
export function startProcess(name: string, command: string, args: readonly string[], options: { runDir: string; env?: Record<string, string>; cwd?: string }): Started {
  hookCleanup();
  mkdirSync(options.runDir, { recursive: true });
  const logFile = join(options.runDir, `${name}.log`);
  const fd = openSync(logFile, "a");
  const child = spawn(command, [...args], { cwd: options.cwd, env: { ...process.env, ...options.env }, stdio: ["ignore", fd, fd], windowsHide: false });
  closeSync(fd);
  if (child.pid === undefined) {
    throw new Error(`could not start ${name}: ${command}`);
  }
  const one: Started = { name, pid: child.pid, child, logFile };
  started.push(one);
  return one;
}

/** Kill a process and its children (taskkill /T /F on Windows, SIGKILL elsewhere). Returns whether it was stopped or already gone. */
export function killTree(pid: number): boolean {
  if (process.platform === "win32") {
    const out = spawnSync("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { encoding: "utf8" });
    return out.status === 0 || /not found|no running instance/i.test(`${out.stderr}${out.stdout}`);
  }
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // already gone
  }
  return true;
}

/** Register a pid started outside `startProcess` (for example a browser the run launched) so the cleanup stops it too. */
export function registerPid(pid: number): void {
  hookCleanup();
  extraPids.add(pid);
}

export function listProcesses(): Listed[] {
  if (process.platform !== "win32") {
    return [];
  }
  const script = "Get-CimInstance Win32_Process | Select-Object @{n='id';e={[int]$_.ProcessId}},@{n='parent';e={[int]$_.ParentProcessId}},@{n='name';e={$_.Name}} | ConvertTo-Json -Compress";
  const out = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 30_000 });
  if (out.status !== 0 || out.stdout.trim() === "") {
    return [];
  }
  const parsed = JSON.parse(out.stdout) as Listed | Listed[];
  return Array.isArray(parsed) ? parsed : [parsed];
}

const OWN_CHILD_NAMES = ["msedgewebview2.exe", `${HARNESS_NAME}-api.exe`];

/** The processes below `roots` (any depth) whose exe is one the app starts: the WebView2 processes and the sidecar. Pure. */
export function descendantsOf(all: readonly Listed[], roots: readonly number[], names: readonly string[] = OWN_CHILD_NAMES): Listed[] {
  const found = new Map<number, Listed>();
  let frontier = [...roots];
  while (frontier.length > 0) {
    const next: number[] = [];
    for (const one of all) {
      if (frontier.includes(one.parent) && !found.has(one.id)) {
        found.set(one.id, one);
        next.push(one.id);
      }
    }
    frontier = next;
  }
  return [...found.values()].filter((one) => names.includes(one.name.toLowerCase()));
}

/**
 * Stop everything this run started: the registered processes (by pid, with their trees), the WebView2 and sidecar processes below them (found
 * before the kill, since a killed parent loses its children's link), then check nothing is left and print the result. Safe to call twice.
 */
export function cleanupAll(): { stopped: number; leftover: number[] } {
  const roots = [...started.map((one) => one.pid), ...extraPids];
  if (roots.length === 0) {
    return { stopped: 0, leftover: [] };
  }
  const below = descendantsOf(listProcesses(), roots).map((one) => one.id);
  for (const pid of [...below, ...roots]) {
    killTree(pid);
  }
  started.length = 0;
  extraPids.clear();
  const remaining = new Set(listProcesses().map((one) => one.id));
  const leftover = [...below, ...roots].filter((pid) => remaining.has(pid));
  console.log(leftover.length === 0 ? `cleanup: stopped ${roots.length + below.length} processes, none left` : `cleanup: LEFTOVER pids ${leftover.join(", ")}`);
  return { stopped: roots.length + below.length - leftover.length, leftover };
}

function hookCleanup(): void {
  if (hooked) {
    return;
  }
  hooked = true;
  process.on("exit", () => {
    cleanupAll();
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      cleanupAll();
      process.exit(130);
    });
  }
  process.on("uncaughtException", (error) => {
    console.error(error);
    cleanupAll();
    process.exit(1);
  });
}
