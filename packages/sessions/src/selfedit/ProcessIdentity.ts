import type { SelfEditProcessIdentity } from "./NativeProcess";
import { isAbsolute, join, parse } from "node:path";

let identity: SelfEditProcessIdentity | undefined;
/** OS metadata of this engine instance, never a generation token or a PID-liveness inference. */
export function selfEditProcessIdentity(): SelfEditProcessIdentity {
  if (process.platform !== "win32") throw new Error("Native process identity is unavailable on this platform");
  if (identity) return identity;
  const command = `[Console]::Write([Diagnostics.Process]::GetProcessById(${process.pid}).StartTime.ToFileTimeUtc())`;
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot || !isAbsolute(systemRoot)) throw new Error("OS Windows root is unavailable");
  const executable = join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const env = { SystemRoot: systemRoot, SystemDrive: parse(systemRoot).root.replace(/[\\/]$/, "") };
  const result = Bun.spawnSync([executable, "-NoProfile", "-NonInteractive", "-Command", command], { env, stdout: "pipe", stderr: "pipe", timeout: 10000, windowsHide: true });
  const creationTime = result.stdout.toString().trim();
  if (result.exitCode !== 0 || !/^\d+$/.test(creationTime)) throw new Error("Native process identity unavailable");
  identity = Object.freeze({ processId: process.pid, creationTime });
  return identity;
}
