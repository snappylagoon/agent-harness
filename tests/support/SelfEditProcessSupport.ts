import type { SelfEditProcessIdentity } from "../../packages/sessions/src/selfedit/NativeProcess";
let identity: SelfEditProcessIdentity | undefined;
/** Metadata of this live test process only; never inferred from PID liveness or wall-clock time. */
export function currentSelfEditTestProcess(): SelfEditProcessIdentity {
  if (identity) return identity;
  const command = `[Console]::Write([Diagnostics.Process]::GetProcessById(${process.pid}).StartTime.ToFileTimeUtc())`;
  const env: Record<string, string> = {}; for (const key of ["PATH", "SystemRoot", "TEMP", "TMP"]) if (process.env[key]) env[key] = process.env[key]!;
  const result = Bun.spawnSync(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", command], { env, stdout: "pipe", stderr: "pipe", timeout: 10000 });
  const creationTime = result.stdout.toString().trim();
  if (result.exitCode !== 0 || !/^\d+$/.test(creationTime)) throw new Error("Synthetic process identity unavailable");
  identity = { processId: process.pid, creationTime };
  return identity;
}
