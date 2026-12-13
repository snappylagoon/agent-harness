import { PausableSink } from "./PtyDriver";
import type { PtyDriver, PtyExit, PtyHandle, PtySpawn } from "./PtyDriver";

/**
 * A scripted pty for the tests (and for hosts that must not start a process): the test feeds output chunks, reads what was typed and resized,
 * simulates an exit, and sees pause and resume (a slow consumer). It never starts a process.
 */
export class FakePty implements PtyHandle {
  readonly pid: number | null;
  readonly inputs: Uint8Array[] = [];
  readonly resizes: { readonly cols: number; readonly rows: number }[] = [];
  interrupts = 0;
  killed = 0;
  pauses = 0;
  resumes = 0;
  private readonly sink = new PausableSink();
  private exitListener: ((exit: PtyExit) => void) | null = null;
  private exit: PtyExit | null = null;

  constructor(
    readonly spec: PtySpawn,
    pid: number,
  ) {
    this.pid = pid;
  }

  /** Everything typed, as text. */
  get typed(): string {
    return this.inputs.map((chunk) => new TextDecoder().decode(chunk)).join("");
  }

  get isPaused(): boolean {
    return this.sink.isPaused;
  }

  /** The pty writes `data`. */
  emit(data: string | Uint8Array): void {
    this.sink.push(typeof data === "string" ? new TextEncoder().encode(data) : data);
  }

  /** The process ends. */
  end(code: number | null = 0, signal: string | null = null): void {
    if (this.exit !== null) {
      return;
    }
    this.exit = { code, signal };
    this.exitListener?.(this.exit);
  }

  write(data: Uint8Array | string): void {
    this.inputs.push(typeof data === "string" ? new TextEncoder().encode(data) : data);
  }

  resize(cols: number, rows: number): void {
    this.resizes.push({ cols, rows });
  }

  onData(listener: (chunk: Uint8Array) => void): void {
    this.sink.set(listener);
  }

  onExit(listener: (exit: PtyExit) => void): void {
    this.exitListener = listener;
    if (this.exit !== null) {
      listener(this.exit);
    }
  }

  pause(): void {
    this.pauses += 1;
    this.sink.pause();
  }

  resume(): void {
    this.resumes += 1;
    this.sink.resume();
  }

  interrupt(): void {
    this.interrupts += 1;
    this.write("\x03");
  }

  async kill(): Promise<void> {
    this.killed += 1;
    this.end(null, "SIGKILL");
  }
}

export class FakePtyDriver implements PtyDriver {
  readonly spawned: FakePty[] = [];
  private nextPid = 1000;

  spawn(options: PtySpawn): FakePty {
    const pty = new FakePty(options, ++this.nextPid);
    this.spawned.push(pty);
    return pty;
  }

  /** The most recent pty. */
  get last(): FakePty {
    const pty = this.spawned.at(-1);
    if (pty === undefined) {
      throw new Error("nothing was spawned");
    }
    return pty;
  }
}
