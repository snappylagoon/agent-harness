// `bun run app:prepare:desktop` (the pre-hook of `app:desktop`, `app:desktop:watch` and `app:desktop:build`): stop what an earlier run of the desktop app left of this checkout.
//
//   bun scripts/StopStaleDesktop.ts
//
// Why: the Tauri build copies the compiled sidecar to `src-tauri/target/debug/agent-harness-api.exe`, and Windows refuses to replace an exe that is running
// (`failed to run custom build command ... Access is denied`, `os error 5`). A window closed with Ctrl+C, a crash or a killed terminal leaves its sidecar
// (and often the app and its Vite server) running, and the next start then fails, or fails on port 1420. Only processes of THIS checkout are stopped: the app and
// the sidecar by their exe in this folder's `src-tauri/target`, and the Vite server by the script of this folder's app in its command line. Another checkout's app,
// the test builds elsewhere and anything else is left alone. Windows only (elsewhere a running binary can be replaced and nothing is done).
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");

export type Running = { readonly id: number; readonly name: string; readonly path: string | null; readonly command: string | null };

const norm = (path: string): string => path.replaceAll("/", "\\").toLowerCase();

/**
 * The managed owner (`owner.exe`, started with `--desktop-client <pid>`) belongs to one app process. When the app is quit or killed the owner can stay, with its engine, holding the
 * files of its managed build: the next build then fails with `os error 32` and the next start with `managed_desktop_unavailable`. An owner is orphaned when that app process is gone.
 */
const ownerClientGone = (owner: Running, running: readonly Running[]): boolean => {
  const client = /--desktop-client\s+(\d+)/.exec(owner.command ?? "")?.[1];
  return client !== undefined && !running.some((one) => one.id === Number(client));
};

/** The processes of the checkout `root` that a new run would collide with: its app and sidecar exes (debug and release), and its app's Vite server. */
export function staleOf(running: readonly Running[], root: string, self: number = process.pid): Running[] {
  const target = norm(join(root, "apps", "agent-harness-app", "src-tauri", "target")) + "\\";
  const exes = ["agent-harness-app.exe", "agent-harness-api.exe", "normal-outer.exe"];
  const vite = norm(join(root, "apps", "agent-harness-app", "node_modules", "vite", "bin", "vite.js"));
  return running.filter((one) => {
    if (one.id === self) {
      return false;
    }
    const path = one.path === null ? null : norm(one.path);
    if (path !== null && path.startsWith(target) && exes.some((exe) => path.endsWith(`\\${exe}`))) {
      return true;
    }
    // Windows may hide ExecutablePath on a surviving sidecar. Verify its executable token, not an arbitrary mention in arguments.
    const executable = one.command?.match(/^\s*(?:"([^"]+)"|(\S+))/);
    const commandPath = executable?.[1] ?? executable?.[2];
    if (path === null && exes.includes(one.name.toLowerCase()) && commandPath !== undefined) {
      const exact = norm(commandPath);
      if (exact.startsWith(target) && exes.some((exe) => exact.endsWith(`\\${exe}`))) return true;
    }
    if (path !== null && path.startsWith(target) && path.includes("\\managed\\") && path.endsWith("\\runtime\\bun.exe")) {
      return true;
    }
    if (path !== null && path.startsWith(target) && path.endsWith("\\owner.exe") && ownerClientGone(one, running)) {
      return true;
    }
    return one.command !== null && norm(one.command).includes(vite);
  });
}

export function listRunning(): Running[] {
  const script = "Get-CimInstance Win32_Process | Select-Object @{n='id';e={[int]$_.ProcessId}},@{n='name';e={$_.Name}},@{n='path';e={$_.ExecutablePath}},@{n='command';e={$_.CommandLine}} | ConvertTo-Json -Compress";
  const out = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 5000 });
  if (out.status !== 0 || out.stdout.trim() === "") {
    throw new Error(`could not list the running processes: ${out.stderr.trim() || `exit ${out.status}`}`);
  }
  const parsed = JSON.parse(out.stdout) as Running | Running[];
  return Array.isArray(parsed) ? parsed : [parsed];
}

/**
 * Why the managed desktop registration of the app data cannot be used by the build in this checkout, or null when it can. The registration names the helper (`owner.exe`)
 * of one prepared build by its digest; a different build compiled into the app (`resources/managed/install.json`) refuses it, and the app starts with
 * `managed_desktop_unavailable` ("The engine did not start"). Missing or unreadable input is not a reason: the build then decides on its own.
 */
export function staleRegistration(registration: unknown, installed: unknown): string | null {
  const digest = (value: unknown): string | null => {
    const helper = typeof value === "object" && value !== null ? (value as { helper?: unknown }).helper : undefined;
    const found = typeof helper === "object" && helper !== null ? (helper as { digest?: unknown }).digest : undefined;
    return typeof found === "string" ? found : null;
  };
  const registered = digest(registration);
  const current = digest(installed);
  return registered !== null && current !== null && registered !== current ? `it names the helper ${registered.slice(0, 12)}, this build has ${current.slice(0, 12)}` : null;
}

export type RegistrationPorts = { read(path: string): unknown; exists(path: string): boolean; backup(from: string, to: string): void; remove(path: string): void; running(): Running[] };

/** The app data folder of the desktop app (Windows: `%APPDATA%/com.agentharness.desktop`). */
const appData = (): string | null => (process.env.APPDATA === undefined ? null : join(process.env.APPDATA, "com.agentharness.desktop"));

/**
 * A registration of another build is backed up (the whole deployment folder, next to it) and only its JSON file is removed: the app writes a new one at its next start.
 * Left alone when a process runs the registered helper (the registration is in use), or when there is nothing to compare.
 */
export function clearStaleRegistration(root: string, dataDir: string, ports: RegistrationPorts, stamp: string = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14)): { cleared: boolean; note: string } {
  const deployment = join(dataDir, "managed-desktop", "deployment");
  const file = join(deployment, "native-desktop-registration.json");
  const installPath = join(root, "apps", "agent-harness-app", "src-tauri", "resources", "managed", "install.json");
  if (!ports.exists(file) || !ports.exists(installPath)) return { cleared: false, note: "no registration to check" };
  let registration: unknown;
  let installed: unknown;
  try {
    registration = ports.read(file);
    installed = ports.read(installPath);
  } catch {
    return { cleared: false, note: "the registration could not be read, left alone" };
  }
  const why = staleRegistration(registration, installed);
  if (why === null) return { cleared: false, note: "the registration matches this build" };
  const helper = (registration as { helper?: { program?: unknown } }).helper?.program;
  const inUse = typeof helper === "string" && ports.running().some((one) => one.path !== null && norm(one.path) === norm(helper));
  if (inUse) return { cleared: false, note: "the registration is of another build but its helper is running: quit the app first" };
  const backup = `${deployment}-backup-${stamp}`;
  ports.backup(deployment, backup);
  ports.remove(file);
  return { cleared: true, note: `removed the registration of another build (${why}); the deployment folder is saved as ${backup}` };
}

export type DesktopStopPorts = { list(): Running[]; stop(process: Running, timeoutMs: number): string | null };

/** Inspect -> stop -> inspect again: include late children, and refuse a build while a matching process remains. */
export function stopStaleDesktop(root: string = ROOT, ports?: DesktopStopPorts): { stopped: Running[]; failed: { process: Running; why: string }[] } {
  if (process.platform !== "win32" && ports === undefined) return { stopped: [], failed: [] };
  const native: DesktopStopPorts = ports ?? { list: listRunning, stop(one, timeoutMs) {
    const killed = spawnSync("taskkill.exe", ["/PID", String(one.id), "/T", "/F"], { encoding: "utf8", timeout: timeoutMs });
    return killed.status === 0 ? null : (killed.stderr || killed.stdout || "stop timed out").trim();
  } };
  const attempted = new Map<number, Running>();
  const reasons = new Map<number, string>();
  const deadline = Date.now() + 20000;
  for (let pass = 0; pass < 3; pass++) {
    const remaining = staleOf(native.list(), root);
    if (remaining.length === 0) break;
    for (const one of remaining) {
      if (Date.now() >= deadline) break;
      attempted.set(one.id, one);
      const why = native.stop(one, Math.max(1, Math.min(5000, deadline - Date.now())));
      if (why !== null) reasons.set(one.id, why);
    }
    if (Date.now() >= deadline) break;
  }
  const remaining = staleOf(native.list(), root);
  const pending = new Set(remaining.map((one) => one.id));
  return {
    stopped: [...attempted.values()].filter((one) => !pending.has(one.id)),
    failed: remaining.map((one) => ({ process: one, why: reasons.get(one.id) ?? "process remained after bounded shutdown" })),
  };
}

if (import.meta.main) {
  try {
    const data = appData();
    // `--registration`: only the registration check. It runs AFTER the preparation of the managed build (which rewrites `install.json` to the build about to start), so it compares with that build and
    // not with the one before it; the processes are stopped before the preparation, by the plain run (the pre-hook).
    const registrationOnly = process.argv.includes("--registration");
    if (data !== null && process.platform === "win32") {
      const result = clearStaleRegistration(ROOT, data, { read: (path) => JSON.parse(readFileSync(path, "utf8")), exists: existsSync, backup: (from, to) => cpSync(from, to, { recursive: true }), remove: (path) => rmSync(path), running: listRunning });
      console.log(`desktop: ${result.note}`);
    }
    if (registrationOnly) process.exit(process.exitCode ?? 0);
    const { stopped, failed } = stopStaleDesktop();
    console.log(stopped.length === 0 ? "desktop: nothing left over from an earlier run" : `desktop: stopped what an earlier run left: ${stopped.map((one) => `${one.name} (${one.id})`).join(", ")}`);
    for (const one of failed) {
      console.warn(`desktop: could not stop ${one.process.name} (${one.process.id}): ${one.why}`);
    }
    if (failed.length > 0) process.exitCode = 1;
  } catch (error) {
    console.warn(`desktop: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
