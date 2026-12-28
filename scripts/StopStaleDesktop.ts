import { spawnSync } from "node:child_process";
import { closeSync, cpSync, existsSync, openSync, readFileSync, rmSync } from "node:fs";
import { join, resolve, win32 } from "node:path";
import { ACTIVE_MANAGED_DIRECTORY } from "../apps/agent-harness-app/scripts/ManagedActiveResources";
import { REFUSED_EXIT_CODE, isInteractive, nativeGuardPorts, parseGuardOptions, proceed, runGuard } from "./RebuildGuard";
import type { GuardPorts, GuardStatus } from "./RebuildGuard";

const ROOT = resolve(import.meta.dir, "..");

export type Running = { readonly id: number; readonly name: string; readonly path: string | null; readonly command: string | null; readonly parentId?: number };

const norm = (path: string): string => path.replaceAll("/", "\\").toLowerCase();

const ownerClientGone = (owner: Running, running: readonly Running[]): boolean => {
  const client = /--desktop-client\s+(\d+)/.exec(owner.command ?? "")?.[1];
  return client !== undefined && !running.some((one) => one.id === Number(client));
};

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

export const DesktopCleanupMode = {
  Full: "full",
  DesktopOnly: "desktop_only",
} as const;
export type DesktopCleanupMode = typeof DesktopCleanupMode[keyof typeof DesktopCleanupMode];

export type DesktopCleanupPlan = {
  readonly mode: DesktopCleanupMode;
  readonly targets: readonly { readonly process: Running; readonly args: readonly string[] }[];
  readonly ambiguous: readonly Running[];
};

/** Snapshot-only planning. Desktop-only plans are not wired to the shutdown executor or CLI. */
export function planDesktopCleanup(running: readonly Running[], root: string, mode: DesktopCleanupMode = DesktopCleanupMode.Full, self: number = process.pid): DesktopCleanupPlan {
  switch (mode) {
    case DesktopCleanupMode.Full:
      return { mode, targets: staleOf(running, root, self).map((process) => ({ process, args: ["/PID", String(process.id), "/T", "/F"] })), ambiguous: [] };
    case DesktopCleanupMode.DesktopOnly: {
      const target = norm(win32.resolve(root, "apps", "agent-harness-app", "src-tauri", "target")) + "\\";
      const desktop = "agent-harness-app.exe";
      const counts = new Map<number, number>();
      for (const one of running) counts.set(one.id, (counts.get(one.id) ?? 0) + 1);
      const targets: DesktopCleanupPlan["targets"][number][] = [];
      const ambiguous: Running[] = [];
      for (const one of running) {
        if (one.id === self) continue;
        const executable = one.command?.match(/^\s*(?:"([^"]+)"|(\S+))/);
        const commandPath = executable?.[1] ?? executable?.[2];
        const path = one.path ?? commandPath;
        const looksDesktop = one.name.toLowerCase() === desktop
          || (path !== undefined && win32.basename(path).toLowerCase() === desktop);
        if (!looksDesktop) continue;
        // Metadata must agree. Neither ancestry nor a mention in arguments proves desktop identity.
        if (one.name.toLowerCase() !== desktop || path === undefined || !win32.isAbsolute(path)
            || win32.basename(path).toLowerCase() !== desktop
            || (one.command !== null && (commandPath === undefined || !win32.isAbsolute(commandPath)
              || norm(win32.normalize(commandPath)) !== norm(win32.normalize(path))))
            || !Number.isSafeInteger(one.id) || one.id <= 0 || counts.get(one.id) !== 1) {
          ambiguous.push(one);
          continue;
        }
        if (!norm(win32.normalize(path)).startsWith(target)) continue;
        targets.push({ process: one, args: ["/PID", String(one.id), "/F"] });
      }
      return { mode, targets, ambiguous };
    }
    default: {
      const invalid: never = mode;
      throw new Error("unknown desktop cleanup mode: " + invalid);
    }
  }
}

const systemBinary = (...parts: string[]): string => {
  const root = process.env.SystemRoot ?? process.env.windir ?? "C:\\Windows";
  const candidate = join(root, "System32", ...parts);
  return existsSync(candidate) ? candidate : parts[parts.length - 1]!;
};

export function listRunning(): Running[] {
  const script = "Get-CimInstance Win32_Process | Select-Object @{n='id';e={[int]$_.ProcessId}},@{n='name';e={$_.Name}},@{n='path';e={$_.ExecutablePath}},@{n='command';e={$_.CommandLine}},@{n='parentId';e={[int]$_.ParentProcessId}} | ConvertTo-Json -Compress";
  const out = spawnSync(systemBinary("WindowsPowerShell", "v1.0", "powershell.exe"), ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 5000 });
  if (out.status !== 0 || out.stdout.trim() === "") {
    throw new Error(`could not list the running processes: ${out.stderr.trim() || `exit ${out.status}`}`);
  }
  const parsed = JSON.parse(out.stdout) as Running | Running[];
  return Array.isArray(parsed) ? parsed : [parsed];
}

type DesktopRegistration = {
  readonly helper?: { readonly program?: unknown; readonly digest?: unknown };
  readonly resource?: { readonly owner?: { readonly pid?: unknown } };
};

type DesktopInstall = { readonly directory?: unknown; readonly helper?: { readonly digest?: unknown } };
const isGeneration = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

export function staleRegistration(registration: unknown, installed: unknown): string | null {
  const registered = (registration as DesktopRegistration | null)?.helper;
  const current = installed as DesktopInstall | null;
  const oldDigest = registered?.digest;
  const newDigest = current?.helper?.digest;
  if (typeof oldDigest === "string" && typeof newDigest === "string" && oldDigest !== newDigest) {
    return `it names the helper ${oldDigest.slice(0, 12)}, this build has ${newDigest.slice(0, 12)}`;
  }
  const oldDirectory = typeof registered?.program === "string" ? win32.basename(win32.dirname(registered.program)) : null;
  const newDirectory = current?.directory;
  if (isGeneration(oldDirectory) && isGeneration(newDirectory) && oldDirectory !== newDirectory) {
    return `it names generation ${oldDirectory.slice(0, 12)}, this build has ${newDirectory.slice(0, 12)}`;
  }
  return null;
}

export type RegistrationPorts = { read(path: string): unknown; exists(path: string): boolean; backup(from: string, to: string): void; remove(path: string): void; running(): Running[] };

const appData = (): string | null => {
  const override = process.env.AGENT_HARNESS_DATA_DIR;
  if (override) {
    const clean = override.startsWith("\\\\?\\UNC\\") ? `\\\\${override.slice(8)}` : /^\\\\\?\\[A-Za-z]:/.test(override) ? override.slice(4) : override;
    return resolve(clean);
  }
  return process.env.APPDATA === undefined ? null : join(process.env.APPDATA, "com.agentharness.desktop");
};

export function clearStaleRegistration(root: string, dataDir: string, ports: RegistrationPorts, stamp: string = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14)): { cleared: boolean; note: string } {
  const deployment = join(dataDir, "managed-desktop", "deployment");
  const file = join(deployment, "native-desktop-registration.json");
  const installPath = join(root, "apps", "agent-harness-app", "src-tauri", "resources", "managed", ACTIVE_MANAGED_DIRECTORY, "install.json");
  if (!ports.exists(file) || !ports.exists(installPath)) return { cleared: false, note: "no registration to check" };
  let registration: unknown;
  let installed: unknown;
  try {
    registration = ports.read(file);
    installed = ports.read(installPath);
  } catch {
    return { cleared: false, note: "the registration could not be read, left alone" };
  }
  const record = registration as DesktopRegistration | null;
  const current = installed as DesktopInstall | null;
  const helper = record?.helper?.program;
  const ownerPid = record?.resource?.owner?.pid;
  if (!isGeneration(current?.directory) || typeof current.helper?.digest !== "string" || typeof record?.helper?.digest !== "string") {
    return { cleared: false, note: "the build or registration has no usable helper identity, left alone" };
  }
  if (typeof helper !== "string" || !win32.isAbsolute(helper) || win32.basename(helper).toLowerCase() !== "owner.exe"
      || !isGeneration(win32.basename(win32.dirname(helper))) || typeof ownerPid !== "number" || !Number.isSafeInteger(ownerPid) || ownerPid <= 0) {
    return { cleared: false, note: "the registration has no usable owner identity, left alone" };
  }
  const why = staleRegistration(registration, installed);
  const inUse = () => ports.running().some((one) => {
    if (one.id === ownerPid) return true;
    if (!one.path || normalPath(one.path) !== normalPath(helper)) return false;
    const args = ownerArguments(one);
    return !args || args[5] === normalPath(deployment);
  });
  if (inUse()) return { cleared: false, note: why === null ? "the matching registration has a running owner" : "the registration is of another build but its helper is running: quit the app first" };
  const backup = `${deployment}-backup-${stamp}`;
  ports.backup(deployment, backup);
  if (!ports.exists(file) || JSON.stringify(ports.read(file)) !== JSON.stringify(registration) || inUse()) {
    return { cleared: false, note: "the registration changed or its helper started during backup, left alone" };
  }
  ports.remove(file);
  return { cleared: true, note: `removed the registration of an exited owner (PID ${ownerPid}${why === null ? "" : `, ${why}`}); the deployment folder is saved as ${backup}` };
}

// Normal startup can retire the registration while the owner still holds its
// exclusive deployment lease. Probe the handle, never the presence of the file.
function ownerBusy(lock: string): boolean {
  try {
    closeSync(openSync(lock, "r"));
    return false;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return false;
    if (code === "EBUSY") return true;
    throw error;
  }
}

const normalPath = (path: string) => norm(path).replace(/^\\\\\?\\/, "");

function ownerArguments(owner: Running): string[] | null {
  const args = owner.command?.match(/"[^"]*"|\S+/g)?.map((arg) => normalPath(arg.replace(/^"|"$/g, "")));
  if (!owner.path || !args || args.length !== 6 || args[0] !== normalPath(owner.path) || args[1] !== "--desktop-client"
      || !win32.isAbsolute(args[5]!) || win32.basename(args[5]!) !== "deployment"
      || args[4] !== win32.join(win32.dirname(args[5]!), "source")) return null;
  return args;
}

type DesktopOwner = { pid: number; birth: string; path: string; ownerId: number };

/** A checkout path alone cannot identify the app that owns this database. */
export function desktopOwner(running: readonly Running[], deployment: string): DesktopOwner | null {
  const matches: DesktopOwner[] = [];
  for (const owner of running) {
    if (!owner.path || owner.name.toLowerCase() !== "owner.exe" || !owner.command) continue;
    const args = ownerArguments(owner);
    if (!args || args[5] !== normalPath(deployment)) continue;
    const pid = owner.parentId;
    if (!pid || args[2] !== String(pid) || !/^[1-9]\d*$/.test(args[3]!)) continue;
    const app = running.find((one) => one.id === pid);
    if (!app?.path || app.name.toLowerCase() !== "agent-harness-app.exe" || !win32.isAbsolute(app.path)
        || win32.basename(app.path).toLowerCase() !== "agent-harness-app.exe") continue;
    const generation = win32.basename(win32.dirname(owner.path));
    if (!isGeneration(generation) || normalPath(owner.path) !== normalPath(win32.join(win32.dirname(app.path), "managed", generation, "owner.exe"))) continue;
    matches.push({ pid, birth: args[3]!, path: app.path, ownerId: owner.id });
  }
  return matches.length === 1 ? matches[0]! : null;
}

// Stop the verified desktop first. WebView2 releases its profile when the
// client exits. Killing the browser tree first can strand the profile lock.
function stopDesktopOwner(owner: DesktopOwner): void {
  const script = [
    "$ErrorActionPreference='Stop'",
    "$app=Get-Process -Id $env:SWAP_PID",
    "$owner=Get-Process -Id $env:SWAP_OWNER",
    "$null=$app.Handle",
    "$null=$owner.Handle",
    "if ($app.StartTime.ToFileTimeUtc().ToString() -ne $env:SWAP_BIRTH -or $app.Path -ne $env:SWAP_PATH -or $app.HasExited -or $owner.HasExited) {exit 2}",
    "$app.Kill()",
    "if (!$app.WaitForExit(3000)) {exit 3}",
    "if (!$owner.WaitForExit(4000)) {& $env:SWAP_TASKKILL /PID $owner.Id /T /F}",
    "if (!$owner.WaitForExit(4000)) {exit 4}",
    "exit 0",
  ].join("; ");
  const result = spawnSync(systemBinary("WindowsPowerShell", "v1.0", "powershell.exe"), ["-NoProfile", "-NonInteractive", "-Command", script], {
    env: { ...process.env, SWAP_PID: String(owner.pid), SWAP_OWNER: String(owner.ownerId), SWAP_BIRTH: owner.birth, SWAP_PATH: owner.path, SWAP_TASKKILL: systemBinary("taskkill.exe") },
    encoding: "utf8", windowsHide: true, timeout: 18000,
  });
  if (result.status !== 0) throw new Error("Could not confirm desktop shutdown for PID " + owner.pid + " " + (result.stderr?.trim() || result.error?.message || result.status));
}

// WebView2 opens this file with delete access. Bun's shared open permits
// deletion, so use a Windows handle without FileShare.Delete to detect it.
function waitForWebView(data: string): void {
  const script = [
    "$ErrorActionPreference='Stop'",
    "$timer=[Diagnostics.Stopwatch]::StartNew()",
    "$report=0",
    "while ($timer.Elapsed.TotalSeconds -lt 90) {",
    "  try {",
    "    $handle=[IO.File]::Open($env:SWAP_WEBVIEW_LOCK, 'Open', 'Read', 'ReadWrite')",
    "    $handle.Dispose()",
    "    exit 0",
    "  } catch {",
    "    $code=$_.Exception.GetBaseException().HResult -band 65535",
    "    if ($code -in 2,3) {exit 0}",
    "    if ($code -notin 5,32,33) {throw}",
    "  }",
    "  if ($timer.Elapsed.TotalSeconds -ge $report) {Write-Output ('Waiting for WebView2 to release the profile, elapsed ' + [int]$timer.Elapsed.TotalSeconds + 's'); $report+=10}",
    "  Start-Sleep -Milliseconds 250",
    "}",
    "exit 124",
  ].join("\n");
  const result = spawnSync(systemBinary("WindowsPowerShell", "v1.0", "powershell.exe"), ["-NoProfile", "-NonInteractive", "-Command", script], {
    env: { ...process.env, SWAP_WEBVIEW_LOCK: join(data, "webview", "EBWebView", "lockfile") },
    stdio: "inherit", windowsHide: true, timeout: 95000,
  });
  if (result.status !== 0) throw new Error("STALE: WebView2 profile release unconfirmed at " + data);
}

/**
 * Lists the running agent turns before anything of the desktop is stopped, and waits, asks or refuses (scripts/RebuildGuard.ts).
 * Options come from the command line (--force-stop-turns, --wait-for-turns[=minutes]) or AGENT_HARNESS_FORCE_STOP_TURNS and
 * AGENT_HARNESS_WAIT_FOR_TURNS: a pre-script of `bun run` gets no arguments, so the environment is the way through it.
 */
export async function guardTurns(data: string, over: Partial<GuardPorts> = {}, argv: readonly string[] = process.argv.slice(2), env: Readonly<Record<string, string | undefined>> = process.env): Promise<GuardStatus> {
  const native = await nativeGuardPorts(data, () => staleOf(listRunning(), ROOT));
  return runGuard(parseGuardOptions(argv, env, isInteractive()), { ...native, ...over });
}

export async function awaitDesktopLaunch(): Promise<void> {
  const data = appData();
  if (data === null) throw new Error("Missing desktop data folder. Check APPDATA.");
  const deployment = join(data, "managed-desktop", "deployment");
  const lock = join(deployment, "owner.lock");
  if (ownerBusy(lock)) {
    const owner = desktopOwner(listRunning(), deployment);
    if (owner && ownerBusy(lock)) {
      const guard = await guardTurns(data, { engineAlive: () => true });
      if (!proceed(guard)) throw new Error("Desktop PID " + owner.pid + " left running: its agent turns were not stopped. " + (guard.state === "refused" ? "Add --force-stop-turns (or AGENT_HARNESS_FORCE_STOP_TURNS=1) to stop them." : "Cancelled."));
      console.log("Swapping desktop PID " + owner.pid + " on the same profile at " + data);
      stopDesktopOwner(owner);
    }
    const deadline = performance.now() + 15000;
    while (ownerBusy(lock)) {
      if (performance.now() >= deadline) throw new Error("STALE: desktop profile still locked at " + data + ". No other profile was opened.");
      await Bun.sleep(150);
    }
  }
  waitForWebView(data);
  process.env.AGENT_HARNESS_DATA_DIR = data;
  checkLocalDesktopRegistration();
  if (existsSync(join(deployment, "native-desktop-registration.json")) || ownerBusy(lock)) {
    throw new Error("Cannot confirm exclusive access to " + data + ". No second desktop was started.");
  }
}

export function checkLocalDesktopRegistration(root: string = ROOT): void {
  const data = appData();
  if (data === null || process.platform !== "win32") return;
  const result = clearStaleRegistration(root, data, { read: (path) => JSON.parse(readFileSync(path, "utf8")), exists: existsSync, backup: (from, to) => cpSync(from, to, { recursive: true }), remove: (path) => rmSync(path), running: listRunning });
  console.log(`desktop: ${result.note}`);
}

export type DesktopStopPorts = { list(): Running[]; stop(process: Running, timeoutMs: number): string | null };

export function stopStaleDesktop(root: string = ROOT, ports?: DesktopStopPorts): { stopped: Running[]; failed: { process: Running; why: string }[] } {
  if (process.platform !== "win32" && ports === undefined) return { stopped: [], failed: [] };
  const native: DesktopStopPorts = ports ?? { list: listRunning, stop(one, timeoutMs) {
    const killed = spawnSync(systemBinary("taskkill.exe"), ["/PID", String(one.id), "/T", "/F"], { encoding: "utf8", timeout: timeoutMs });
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

/** The pid `rootPid` and every process below it, built from the parent pids. */
export function descendantsOf(running: readonly Running[], rootPid: number): Running[] {
  const seen = new Set<number>([rootPid]);
  const queue = [rootPid];
  while (queue.length > 0) {
    const parent = queue.shift();
    for (const one of running) {
      if (one.parentId === parent && !seen.has(one.id)) {
        seen.add(one.id);
        queue.push(one.id);
      }
    }
  }
  return running.filter((one) => seen.has(one.id));
}

const slashed = (text: string): string => text.toLowerCase().replaceAll("\\", "/");

/** True when the command line names the data folder as a whole path (`-a` does not match `-ab`). */
export function namesDataDir(command: string | null, dataDir: string): boolean {
  if (command === null) return false;
  const text = slashed(command);
  const needle = slashed(dataDir).replace(/\/+$/, "");
  for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + 1)) {
    if (!/[a-z0-9._-]/.test(text[at + needle.length] ?? "")) return true;
  }
  return false;
}

/** Only what belongs to one parallel instance: its process tree and the processes that name its data folder. */
export function instanceProcessesOf(running: readonly Running[], rootPid: number, dataDir: string, self: number = process.pid): Running[] {
  const tree = new Set(descendantsOf(running, rootPid).map((one) => one.id));
  return running.filter((one) => one.id !== self && (tree.has(one.id) || namesDataDir(one.command, dataDir)));
}

const killTree: DesktopStopPorts = { list: listRunning, stop(one, timeoutMs) {
  const killed = spawnSync(systemBinary("taskkill.exe"), ["/PID", String(one.id), "/T", "/F"], { encoding: "utf8", timeout: timeoutMs });
  return killed.status === 0 ? null : (killed.stderr || killed.stdout || "stop timed out").trim();
} };

export function stopInstanceProcesses(record: { readonly pid: number; readonly dataDir: string }, ports?: DesktopStopPorts): { stopped: Running[]; failed: { process: Running; why: string }[] } {
  if (process.platform !== "win32" && ports === undefined) return { stopped: [], failed: [] };
  const native = ports ?? killTree;
  const select = (): Running[] => instanceProcessesOf(native.list(), record.pid, record.dataDir);
  const attempted = new Map<number, Running>();
  const reasons = new Map<number, string>();
  const deadline = Date.now() + 20000;
  for (let pass = 0; pass < 3; pass++) {
    const remaining = select();
    if (remaining.length === 0) break;
    for (const one of remaining) {
      if (Date.now() >= deadline) break;
      attempted.set(one.id, one);
      const why = native.stop(one, Math.max(1, Math.min(5000, deadline - Date.now())));
      if (why !== null) reasons.set(one.id, why);
    }
    if (Date.now() >= deadline) break;
  }
  const remaining = select();
  const pending = new Set(remaining.map((one) => one.id));
  return {
    stopped: [...attempted.values()].filter((one) => !pending.has(one.id)),
    failed: remaining.map((one) => ({ process: one, why: reasons.get(one.id) ?? "process remained after bounded shutdown" })),
  };
}

if (import.meta.main) {
  try {
    const registrationOnly = process.argv.includes("--registration");
    if (!registrationOnly && process.platform === "win32") {
      const data = appData();
      if (data !== null) {
        const guard = await guardTurns(data);
        if (!proceed(guard)) {
          process.exitCode = REFUSED_EXIT_CODE;
          process.exit(REFUSED_EXIT_CODE);
        }
      }
    }
    checkLocalDesktopRegistration();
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
