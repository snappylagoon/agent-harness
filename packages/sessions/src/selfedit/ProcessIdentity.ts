export type SelfEditProcessIdentity = { readonly processId: number; readonly creationTime: string };
import { selfEditWindowsTools } from "./Windows";

let identity: SelfEditProcessIdentity | undefined;
/** OS metadata of this engine instance, never a generation token or a PID-liveness inference. */
export function selfEditProcessIdentity(): SelfEditProcessIdentity {
  if (process.platform !== "win32") throw new Error("Native process identity is unavailable on this platform");
  if (identity) return identity;
  const command = `[Console]::Write([Diagnostics.Process]::GetProcessById(${process.pid}).StartTime.ToFileTimeUtc())`;
  const tools = selfEditWindowsTools();
  const result = Bun.spawnSync([tools.executable, "-NoProfile", "-NonInteractive", "-Command", command], { env: tools.environment, stdout: "pipe", stderr: "pipe", timeout: 10000, windowsHide: true });
  const creationTime = result.stdout.toString().trim();
  if (result.exitCode !== 0 || !/^\d+$/.test(creationTime)) throw new Error("Native process identity unavailable");
  identity = Object.freeze({ processId: process.pid, creationTime });
  return identity;
}
