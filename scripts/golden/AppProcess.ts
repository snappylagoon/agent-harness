import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type AppProcessExit = { exitCode: number | null; signalCode: NodeJS.Signals | number | null; error?: string };
export const appExitConfirmed = (exit: AppProcessExit): boolean => exit.error === undefined && (
  (typeof exit.exitCode === "number" && Number.isInteger(exit.exitCode)) ||
  (typeof exit.signalCode === "string" && exit.signalCode.length > 0) ||
  (typeof exit.signalCode === "number" && Number.isInteger(exit.signalCode) && exit.signalCode > 0)
);

/** A retained supervisor/process-group capability; never recover ownership by numeric PID. */
export function spawnAppProcess(argv: string[], cwd: string, env: Record<string, string | undefined>, dir: string) {
  const cancel = join(dir, "cancel-job");
  const statusPath = join(dir, "job-status.txt");
  let command = argv;
  if (process.platform === "win32") {
    const config = join(dir, "job.json");
    writeFileSync(config, JSON.stringify({ argv, cwd, cancel, status: statusPath }), { flag: "wx" });
    command = ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", join(import.meta.dir, "AppJob.ps1"), "-Config", config];
  }
  let exited = false;
  let released = false;
  let settled = false;
  let resolveExit: (exit: AppProcessExit) => void = () => undefined;
  const termination = new Promise<AppProcessExit>((done) => { resolveExit = done; });
  const recordExit = (exit: AppProcessExit): void => {
    if (settled) return;
    settled = true;
    exited = appExitConfirmed(exit);
    resolveExit(exit);
  };
  let child: Bun.Subprocess<"ignore", "pipe", "pipe">;
  try {
    child = Bun.spawn(command, {
      cwd, env, stdout: "pipe", stderr: "pipe", stdin: "ignore", detached: process.platform !== "win32",
      onExit: (_child, exitCode, signalCode, error) => recordExit({ exitCode: exitCode ?? null, signalCode: signalCode ?? null, ...(error ? { error: `${error.message}${error.code ? ` (${error.code})` : ""}` } : {}) }),
    });
  } catch (error) { throw new Error(`app supervisor spawn failed (${command[0]}): ${String(error)}`, { cause: error }); }
  // onExit is authoritative for signals; exitCode can remain null after SIGKILL.
  void child.exited.catch((error: unknown) => recordExit({ exitCode: null, signalCode: null, error: String(error) }));
  const forceStop = (): void => {
    if (released || (process.platform === "win32" && exited)) return;
    // Bun retains the Windows process handle. Closing the supervisor closes its job.
    if (process.platform === "win32") child.kill("SIGKILL");
    else { try { process.kill(-child.pid, "SIGKILL"); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; } }
  };
  const stop = (): void => {
    if (process.platform === "win32") {
      if (!existsSync(cancel)) writeFileSync(cancel, "cancel", { flag: "wx" });
    } else forceStop();
  };
  return { child, termination, statusPath, stop, forceStop, release: (): void => { released = true; } };
}
