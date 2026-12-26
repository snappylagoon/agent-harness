
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";

import { assertCliInputFrame, CliInput } from "./Input";
import type { AiCliInput } from "./Input";
import { LineFramer } from "./Lines";
import { launchable } from "./WindowsShim";

export { AiCliInputError, CliInputFailureKind, CliInputPhase } from "./Input";
export type { AiCliInput } from "./Input";

const REAP_MS = 10_000;
const GRACE_MS = 2_000;

export type AiCliExit = {
  readonly type: "exit";
  readonly code: number | null;
  readonly stderr: string;
  readonly timedOut: boolean;
};

export function isAiCliExit(item: string | AiCliExit): item is AiCliExit {
  return typeof item !== "string";
}

export function aiCliExit(code: number | null, stderr = "", timedOut = false): AiCliExit {
  return { type: "exit", code, stderr, timedOut };
}

export type RunProcessInput = {
  /** Frames written, in order, as soon as the child's stdin opens. */
  readonly initial?: readonly string[];
  /** Receives the live handle for later frames and for closing stdin. */
  readonly open?: (input: AiCliInput) => void;
};

export type RunProcessOptions = {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  /** One-shot prompt: written whole and stdin is closed at once. */
  readonly stdin?: string | null;
  /**
   * Opt-in writable stdin. Stdin stays open for newline-delimited frames until
   * the caller ends it or the process stops. Cannot be combined with `stdin`.
   */
  readonly input?: RunProcessInput | null;
  readonly deadline?: number | null;
  readonly held?: (() => number) | null;
  readonly maxLine?: number;
  readonly stderrLimit?: number;
  readonly signal?: AbortSignal;
};

class Wake {
  private waiting: (() => void) | null = null;

  notify(): void {
    const resolve = this.waiting;
    this.waiting = null;
    resolve?.();
  }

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

export async function* runProcess(
  argv: readonly string[],
  options: RunProcessOptions,
): AsyncGenerator<string | AiCliExit, void, undefined> {
  const [given, ...rest] = argv;
  if (given === undefined) {
    throw new Error("runProcess needs a command");
  }
  const oneShot = options.stdin !== undefined && options.stdin !== null;
  const streaming = options.input ?? null;
  if (oneShot && streaming !== null) {
    throw new Error("runProcess takes stdin or input, not both");
  }
  if (streaming !== null) {
    for (const frame of streaming.initial ?? []) {
      assertCliInputFrame(frame);
    }
  }
  const { command, args } = launchable(given, rest);
  const posix = process.platform !== "win32";
  const child = spawn(command, [...args], {
    cwd: options.cwd,
    env: { ...options.env },
    stdio: [oneShot || streaming !== null ? "pipe" : "ignore", "pipe", "pipe"],
    detached: posix,
    windowsHide: true,
  });
  const input = streaming !== null && child.stdin !== null ? new CliInput(child.stdin) : null;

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
    if (oneShot && child.stdin !== null && options.stdin !== undefined && options.stdin !== null) {
      child.stdin.on("error", () => {
      });
      child.stdin.end(options.stdin);
    } else if (input !== null) {
      for (const frame of streaming?.initial ?? []) {
        void input.write(frame).catch(() => undefined);
      }
      streaming?.open?.(input);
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
    if (input !== null) {
      if (aborted) {
        input.abort("stdin closed because the process was canceled");
      } else if (timedOut) {
        input.abort("stdin closed because the process deadline expired");
      }
    }
    await stopProcess(child, () => exited);
    input?.dispose();
  }
  if (spawnError !== null) {
    throw spawnError;
  }
  yield aiCliExit(timedOut ? null : exitCode, Buffer.from(tail).toString("utf-8"), timedOut);
}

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
      try {
        child.kill("SIGKILL");
      } catch {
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
    process.kill(-pid, "SIGKILL");
  } catch {
  }
}
