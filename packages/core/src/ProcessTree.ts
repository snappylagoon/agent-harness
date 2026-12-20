import { join } from "node:path";

const windowsSystemRoot = (): string => process.env.SystemRoot ?? process.env.SYSTEMROOT ?? "C:\\Windows";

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
  }
}
