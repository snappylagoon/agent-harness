import type { SelfEditProcessIdentity } from "./NativeProcess";
import { selfEditWindowsTools } from "./Windows";
import { syncCall } from "@agent-harness/core/SyncCalls";

let identity: SelfEditProcessIdentity | undefined;
export function selfEditProcessIdentity(): SelfEditProcessIdentity {
  if (process.platform !== "win32") throw new Error("Native process identity is unavailable on this platform");
  if (identity) return identity;
  const command = `[Console]::Write([Diagnostics.Process]::GetProcessById(${process.pid}).StartTime.ToFileTimeUtc())`;
  const tools = selfEditWindowsTools();
  const result = syncCall("process identity", () => Bun.spawnSync([tools.executable, "-NoProfile", "-NonInteractive", "-Command", command], { env: tools.environment, stdout: "pipe", stderr: "pipe", timeout: 10000, windowsHide: true }));
  const creationTime = result.stdout.toString().trim();
  if (result.exitCode !== 0 || !/^\d+$/.test(creationTime)) throw new Error("Native process identity unavailable");
  identity = Object.freeze({ processId: process.pid, creationTime });
  return identity;
}
