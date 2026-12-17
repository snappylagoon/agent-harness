/**
 * The process of an ACP agent: started with a minimal env, `windowsHide`, stdio piped, stderr kept (bounded) for the
 * error message, and stopped as a whole tree (`taskkill /T /F` on Windows, the process group elsewhere).
 * It never reads the ambient environment: the caller gives the env.
 */
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { acpDuplexFromNodeStreams, nextAcpDepthEnv, type AcpDuplex } from "@agent-harness/acp";
import { launchable } from "@agent-harness/agent/harness/cli/WindowsShim";

const REAP_MS = 10_000;
const STDERR_LIMIT = 16_000;

export interface AcpProcessOptions {
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
}

export interface AcpProcess {
  readonly duplex: AcpDuplex;
  readonly pid: number | undefined;
  /** What the process wrote on stderr (the last part of it). */
  stderr(): string;
  /** Called once with a description when the process has exited or could not start. */
  onExit(handler: (description: string) => void): void;
  /** Stop the whole tree and wait for it. */
  kill(): Promise<void>;
}

/**
 * The env of a child ACP agent: the one the caller built, plus the loop-guard depth of the caller's own env + 1,
 * so a loop agha -> harness -> `agha acp` -> harness ... is refused by `agha acp` above its limit.
 * `parentEnv` is given by the caller: this file never reads the ambient environment.
 */
export function acpChildEnv(env: Readonly<Record<string, string>>, parentEnv: Readonly<Record<string, string | undefined>>): Record<string, string> {
  return { ...env, ...nextAcpDepthEnv(parentEnv) };
}

export function spawnAcpProcess(options: AcpProcessOptions): AcpProcess {
  const [given, ...rest] = options.argv;
  if (given === undefined) throw new Error("an ACP process needs a command");
  const { command, args } = launchable(given, rest);
  const posix = process.platform !== "win32";
  const child = spawn(command, [...args], {
    cwd: options.cwd,
    env: { ...options.env },
    stdio: ["pipe", "pipe", "pipe"],
    detached: posix,
    windowsHide: true,
  });
  let tail = "";
  let exited = false;
  const exitHandlers: Array<(description: string) => void> = [];
  const finish = (description: string): void => {
    if (exited) return;
    exited = true;
    for (const h of exitHandlers) h(description);
  };
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    tail = (tail + chunk).slice(-STDERR_LIMIT);
  });
  child.stdin?.on("error", () => {
    // the agent exited without reading: the exit says why
  });
  child.on("exit", (code, signal) => finish(`the agent process exited (${code !== null ? `code ${code}` : `signal ${signal}`})`));
  child.on("error", (error) => finish(`the agent process could not run: ${error.message}`));
  const duplex = acpDuplexFromNodeStreams(child.stdout as NonNullable<ChildProcess["stdout"]>, child.stdin as NonNullable<ChildProcess["stdin"]>);
  return {
    duplex,
    pid: child.pid,
    stderr: () => tail.trim(),
    onExit(handler) {
      if (exited) queueMicrotask(() => handler("the agent process exited"));
      else exitHandlers.push(handler);
    },
    async kill() {
      const pid = child.pid;
      if (pid !== undefined && (!exited || posix)) await killTree(pid);
      if (exited || child.exitCode !== null) return;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            // already gone
          }
          resolve();
        }, REAP_MS);
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
  };
}

async function killTree(pid: number): Promise<void> {
  if (process.platform === "win32") {
    await new Promise<void>((resolve) => {
      const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      const timer = setTimeout(resolve, REAP_MS);
      killer.on("exit", () => {
        clearTimeout(timer);
        resolve();
      });
      killer.on("error", () => {
        clearTimeout(timer);
        resolve();
      });
    });
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // nothing left to stop
  }
}
