/**
 * The process around a CLI: started once, read as lines, and stopped completely.
 *
 * `runProcess` starts the CLI in `cwd` with exactly the environment it is given (it adds nothing), in its own
 * process group on POSIX so that stopping it stops everything it started, and yields each stdout line as it arrives and
 * then one `AiCliExit`. stderr is read at the same time into a bounded tail, so a CLI that fills it cannot block stdout. A
 * deadline, a close of the reader (`return()` of the generator), or an exception in it kills the whole tree before
 * `runProcess` returns, and waits for it.
 */

import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";

import { LineFramer } from "./Lines";
import { launchable } from "./WindowsShim";

/** Seconds a stopped process (or the tool that stops it) is waited for. */
const REAP_MS = 10_000;
/** Seconds a pipe is read on after its process exited: a grandchild holding it open must not hold the turn. */
const GRACE_MS = 2_000;

/** How the process ended: its exit code (none when it was stopped), what it said on stderr, and why it was stopped. */
export type AiCliExit = {
  readonly type: "exit";
  readonly code: number | null;
  readonly stderr: string;
  readonly timedOut: boolean;
};

/** Whether an item `runProcess` yielded is the exit rather than a line. */
export function isAiCliExit(item: string | AiCliExit): item is AiCliExit {
  return typeof item !== "string";
}

export function aiCliExit(code: number | null, stderr = "", timedOut = false): AiCliExit {
  return { type: "exit", code, stderr, timedOut };
}

export type RunProcessOptions = {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly stdin?: string | null;
  /** Seconds from the start, plus the seconds `held()` says the CLI was kept waiting for a person. */
  readonly deadline?: number | null;
  /** The seconds the CLI was kept waiting for a person (an approval, a question): a person's time is not the CLI's. */
  readonly held?: (() => number) | null;
  readonly maxLine?: number;
  readonly stderrLimit?: number;
  /** Aborted, the process tree is stopped and the generator ends without an exit (what a cancelled reader did). */
  readonly signal?: AbortSignal;
};

/** A latch that wakes whoever waits on it: the waiter re-checks its conditions, so a wake before a wait is never lost. */
class Wake {
  private waiting: (() => void) | null = null;

  notify(): void {
    const resolve = this.waiting;
    this.waiting = null;
    resolve?.();
  }

  /** Resolves on `notify`, or after `timeoutMs`. */
  async wait(timeoutMs: number | null): Promise<void> {
    await new Promise<void>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      this.waiting = (): void => {
        if (timer !== undefined) {
          clearTimeout(timer);
        }
        resolve();
      };
      if (timeoutMs !== null) {
        timer = setTimeout(() => {
          this.waiting = null;
          resolve();
        }, Math.max(0, timeoutMs));
      }
    });
  }
}

/** Start `argv`, yield its stdout lines, then its exit. */
export async function* runProcess(
  argv: readonly string[],
  options: RunProcessOptions,
): AsyncGenerator<string | AiCliExit, void, undefined> {
  const [given, ...rest] = argv;
  if (given === undefined) {
    throw new Error("runProcess needs a command");
  }
  const { command, args } = launchable(given, rest);
  const posix = process.platform !== "win32";
  const child = spawn(command, [...args], {
    cwd: options.cwd,
    env: { ...options.env },
    stdio: [options.stdin !== undefined && options.stdin !== null ? "pipe" : "ignore", "pipe", "pipe"],
    detached: posix,
    windowsHide: true,
  });

  const wake = new Wake();
  const chunks: Uint8Array[] = [];
  let stdoutClosed = false;
  let exited = false;
  let exitCode: number | null = null;
  let spawnError: Error | null = null;
  const tail: number[] = [];
  const stderrLimit = options.stderrLimit ?? 16_000;

  child.stdout?.on("data", (chunk: Uint8Array) => {
    chunks.push(chunk);
    wake.notify();
  });
  child.stdout?.on("close", () => {
    stdoutClosed = true;
    wake.notify();
  });
  child.stderr?.on("data", (chunk: Uint8Array) => {
    // the last of it: a CLI says why it failed at the end
    for (const byte of chunk) {
      tail.push(byte);
    }
    if (tail.length > stderrLimit) {
      tail.splice(0, tail.length - stderrLimit);
    }
  });
  child.on("exit", (code) => {
    exited = true;
    exitCode = code;
    wake.notify();
  });
  child.on("error", (error) => {
    spawnError = error;
    exited = true;
    stdoutClosed = true;
    wake.notify();
  });

  let aborted = options.signal?.aborted ?? false;
  options.signal?.addEventListener("abort", () => {
    aborted = true;
    wake.notify();
  });

  const began = Date.now();
  const timeLeft = (): number | null => {
    if (options.deadline === undefined || options.deadline === null) {
      return null;
    }
    return began + (options.deadline + (options.held?.() ?? 0)) * 1000 - Date.now();
  };

  let timedOut = false;
  try {
    if (options.stdin !== undefined && options.stdin !== null && child.stdin !== null) {
      child.stdin.on("error", () => {
        // a CLI that exited without reading its prompt: the exit says why
      });
      child.stdin.end(options.stdin);
    }
    const frames = new LineFramer({ maxLine: options.maxLine ?? 1_000_000 });
    let graceEnds: number | null = null;
    while (!timedOut) {
      if (aborted) {
        return;
      }
      const next = chunks.shift();
      if (next !== undefined) {
        for (const line of frames.feed(next)) {
          yield line;
        }
        continue;
      }
      if (stdoutClosed) {
        break;
      }
      const left = timeLeft();
      if (exited) {
        // the leader is gone: what is still in the pipe is read, and a pipe held open is not waited on
        graceEnds ??= Date.now() + GRACE_MS;
        const graceLeft = graceEnds - Date.now();
        if (graceLeft <= 0) {
          break;
        }
        await wake.wait(left === null ? graceLeft : Math.max(0, Math.min(left, graceLeft)));
        continue;
      }
      if (left !== null && left <= 0) {
        timedOut = true;
        break;
      }
      await wake.wait(left);
    }
    if (!timedOut) {
      const rest = frames.finish();
      if (rest !== null) {
        yield rest;
      }
    }
    if (!timedOut) {
      // a CLI that closes stdout may not exit
      while (!exited) {
        if (aborted) {
          return;
        }
        const left = timeLeft();
        if (left !== null && left <= 0) {
          timedOut = true;
          break;
        }
        await wake.wait(left);
      }
    }
  } finally {
    await stopProcess(child, () => exited);
  }
  if (spawnError !== null) {
    throw spawnError;
  }
  yield aiCliExit(timedOut ? null : exitCode, Buffer.from(tail).toString("utf-8"), timedOut);
}

/**
 * The whole tree stopped, and waited for: the process and everything it started.
 *
 * POSIX: the process group is always killed, after the leader exited too, so a background process the CLI started does not
 * outlive the turn (the group id is the leader's pid, and a group with no member left is no one: ESRCH is ignored).
 * Windows: the tree is killed while the leader runs; once it has exited its children are no longer reachable by it.
 */
export async function stopProcess(child: ChildProcess, hasExited: () => boolean): Promise<void> {
  const pid = child.pid;
  if (pid !== undefined && (!hasExited() || process.platform !== "win32")) {
    await killTree(pid);
  }
  if (hasExited() || child.exitCode !== null) {
    return;
  }
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      // the tree kill did not take: the leader itself, once more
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
    // pgid == pid (detached); a group with no member left is no one
    process.kill(-pid, "SIGKILL");
  } catch {
    // ESRCH or EPERM: nothing left to stop
  }
}
