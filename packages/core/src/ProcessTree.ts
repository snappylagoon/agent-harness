// Stop a child process and the processes it started, without blocking the host event loop.
import { join } from "node:path";

const windowsSystemRoot = (): string => process.env.SystemRoot ?? process.env.SYSTEMROOT ?? "C:\\Windows";

/**
 * Kill `pid` and its children. Windows: `taskkill /T /F` (async, hidden window). Elsewhere: the process group the child leads, then the pid alone.
 * Resolves when the kill command ended (or at once on Unix). Never throws: a process that is gone is not an error.
 */
export async function killProcessTree(pid: number, platform: NodeJS.Platform = process.platform): Promise<void> {
  try {
    if (platform === "win32") {
      const proc = Bun.spawn([join(windowsSystemRoot(), "System32", "taskkill.exe"), "/PID", String(pid), "/T", "/F"], {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
        windowsHide: true,
      });
      const timer = setTimeout(() => proc.kill(), 10_000);
      try {
        await proc.exited;
      } finally {
        clearTimeout(timer);
      }
      return;
    }
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      process.kill(pid, "SIGKILL");
    }
  } catch {
    // it is gone already
  }
}
