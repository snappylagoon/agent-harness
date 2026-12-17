import { killTree } from "@agent-harness/agent";

import { PausableSink } from "./PtyDriver";
import type { PtyDriver, PtyExit, PtyHandle, PtySpawn } from "./PtyDriver";

/** How long `interrupt()` waits for a sign of the interrupt before it kills the shell's children (PowerShell and cmd on ConPTY ignore `\x03` while a command runs). */
export const INTERRUPT_GRACE_MS = 1000;
/** How long `kill()` waits for the process to end. */
const KILL_WAIT_MS = 3000;

type BunProc = ReturnType<typeof Bun.spawn>;

/** The pids of the direct children of `pid` on Windows (one `Get-CimInstance` call). Empty when none, or when the query fails. */
export async function childPids(pid: number): Promise<number[]> {
  let text = "";
  try {
    const proc = Bun.spawn(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", `(Get-CimInstance Win32_Process -Filter 'ParentProcessId=${pid}').ProcessId`], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
    });
    const timer = setTimeout(() => proc.kill(), 8000);
    try {
      text = (await new Response(proc.stdout).text());
      await proc.exited;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return [];
  }
  return text
    .split(/\s+/)
    .map(Number)
    .filter((value) => Number.isInteger(value) && value > 0);
}

class BunPty implements PtyHandle {
  private readonly sink = new PausableSink();
  private readonly proc: BunProc;
  private readonly exitListeners: ((exit: PtyExit) => void)[] = [];
  private lastDataAt = 0;
  private closed = false;

  constructor(private readonly spec: PtySpawn) {
    this.proc = Bun.spawn([spec.file, ...spec.args], {
      cwd: spec.cwd,
      env: { ...spec.env },
      terminal: {
        cols: spec.cols,
        rows: spec.rows,
        data: (_terminal: unknown, chunk: Uint8Array): void => {
          this.lastDataAt = Date.now();
          this.sink.push(chunk);
        },
      },
    });
    void this.proc.exited.then((code) => {
      const exit: PtyExit = { code: typeof code === "number" ? code : null, signal: signalName(this.proc.signalCode) };
      for (const listener of this.exitListeners) {
        listener(exit);
      }
    });
  }

  get pid(): number | null {
    return this.proc.pid ?? null;
  }

  write(data: Uint8Array | string): void {
    if (!this.closed) {
      this.proc.terminal?.write(data);
    }
  }

  resize(cols: number, rows: number): void {
    if (!this.closed) {
      this.proc.terminal?.resize(cols, rows);
    }
  }

  onData(listener: (chunk: Uint8Array) => void): void {
    this.sink.set(listener);
  }

  onExit(listener: (exit: PtyExit) => void): void {
    this.exitListeners.push(listener);
    if (this.proc.exitCode !== null) {
      listener({ code: this.proc.exitCode, signal: signalName(this.proc.signalCode) });
    }
  }

  pause(): void {
    this.sink.pause();
  }

  resume(): void {
    this.sink.resume();
  }

  interrupt(): void {
    const sent = Date.now();
    this.write("\x03");
    if (this.spec.interruptKillsChildren !== true || process.platform !== "win32" || this.pid === null) {
      return;
    }
    const shell = this.pid;
    // the interrupt shows as output (a new prompt, `^C`): when nothing arrived, the shell ignored it, so what it runs is killed and it stays
    setTimeout(() => {
      if (this.closed || this.proc.exitCode !== null || this.lastDataAt >= sent) {
        return;
      }
      void childPids(shell).then((children) => {
        for (const child of children) {
          killTree(child);
        }
      });
    }, INTERRUPT_GRACE_MS).unref();
  }

  async kill(): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    if (this.proc.exitCode === null && this.pid !== null) {
      killTree(this.pid);
    }
    try {
      this.proc.terminal?.close();
    } catch {
      // closed already
    }
    await Promise.race([this.proc.exited, new Promise((resolve) => setTimeout(resolve, KILL_WAIT_MS).unref())]);
  }
}

export class BunPtyDriver implements PtyDriver {
  spawn(options: PtySpawn): PtyHandle {
    return new BunPty(options);
  }
}

function signalName(signal: number | string | null | undefined): string | null {
  return signal === null || signal === undefined ? null : String(signal);
}
