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
    return one.command !== null && norm(one.command).includes(vite);
  });
}

function listRunning(): Running[] {
  const script = "Get-CimInstance Win32_Process | Select-Object @{n='id';e={[int]$_.ProcessId}},@{n='name';e={$_.Name}},@{n='path';e={$_.ExecutablePath}},@{n='command';e={$_.CommandLine}} | ConvertTo-Json -Compress";
  const out = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (out.status !== 0 || out.stdout.trim() === "") {
    throw new Error(`could not list the running processes: ${out.stderr.trim() || `exit ${out.status}`}`);
  }
  const parsed = JSON.parse(out.stdout) as Running | Running[];
  return Array.isArray(parsed) ? parsed : [parsed];
}

/** Stop them. Returns what was stopped, and what could not be (with why). */
export function stopStaleDesktop(root: string = ROOT): { stopped: Running[]; failed: { process: Running; why: string }[] } {
  const stopped: Running[] = [];
  const failed: { process: Running; why: string }[] = [];
  if (process.platform !== "win32") {
    return { stopped, failed };
  }
  for (const one of staleOf(listRunning(), root)) {
    const killed = spawnSync("taskkill.exe", ["/PID", String(one.id), "/T", "/F"], { encoding: "utf8" });
    if (killed.status === 0) {
      stopped.push(one);
    } else {
      failed.push({ process: one, why: (killed.stderr || killed.stdout).trim() });
    }
  }
  return { stopped, failed };
}

if (import.meta.main) {
  try {
    const { stopped, failed } = stopStaleDesktop();
    console.log(stopped.length === 0 ? "desktop: nothing left over from an earlier run" : `desktop: stopped what an earlier run left: ${stopped.map((one) => `${one.name} (${one.id})`).join(", ")}`);
    for (const one of failed) {
      console.warn(`desktop: could not stop ${one.process.name} (${one.process.id}): ${one.why}`);
    }
  } catch (error) {
    // never the reason a start fails: the build then says what it cannot replace
    console.warn(`desktop: ${error instanceof Error ? error.message : String(error)}`);
  }
}
