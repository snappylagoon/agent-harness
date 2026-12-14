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
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");

export type Running = { readonly id: number; readonly name: string; readonly path: string | null; readonly command: string | null };

const norm = (path: string): string => path.replaceAll("/", "\\").toLowerCase();

/** The processes of the checkout `root` that a new run would collide with: its app and sidecar exes (debug and release), and its app's Vite server. */
export function staleOf(running: readonly Running[], root: string, self: number = process.pid): Running[] {
  const target = norm(join(root, "apps", "agent-harness-app", "src-tauri", "target")) + "\\";
  const exes = ["agent-harness-app.exe", "agent-harness-api.exe"];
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
    return one.command !== null && norm(one.command).includes(vite);
  });
}

function listRunning(): Running[] {
  const script = "Get-CimInstance Win32_Process | Select-Object @{n='id';e={[int]$_.ProcessId}},@{n='name';e={$_.Name}},@{n='path';e={$_.ExecutablePath}},@{n='command';e={$_.CommandLine}} | ConvertTo-Json -Compress";
  const out = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 5000 });
  if (out.status !== 0 || out.stdout.trim() === "") {
    throw new Error(`could not list the running processes: ${out.stderr.trim() || `exit ${out.status}`}`);
  }
  const parsed = JSON.parse(out.stdout) as Running | Running[];
  return Array.isArray(parsed) ? parsed : [parsed];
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
