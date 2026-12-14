import type { SelfEditProcessIdentity } from "./NativeProcess";

let identity: SelfEditProcessIdentity | undefined;
/** OS metadata of this engine instance, never a generation token or a PID-liveness inference. */
export function selfEditProcessIdentity(): SelfEditProcessIdentity {
  if (process.platform !== "win32") throw new Error("Native process identity is unavailable on this platform");
  if (identity) return identity;
  const command = `[Console]::Write([Diagnostics.Process]::GetProcessById(${process.pid}).StartTime.ToFileTimeUtc())`;
  const env: Record<string, string> = {};
  for (const key of ["PATH", "SystemRoot", "TEMP", "TMP"]) if (process.env[key]) env[key] = process.env[key]!;
  const result = Bun.spawnSync(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", command], { env, stdout: "pipe", stderr: "pipe", timeout: 10000, windowsHide: true });
  const creationTime = result.stdout.toString().trim();
  if (result.exitCode !== 0 || !/^\d+$/.test(creationTime)) throw new Error("Native process identity unavailable");
  identity = Object.freeze({ processId: process.pid, creationTime });
  return identity;
}
