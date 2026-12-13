/**
 * The seam under terminals (docs/specs/DOCK_WORKSPACE_PLAN.md, 5.3): a pty and the process on it. `BunPtyDriver` runs real shells over
 * `Bun.spawn({ terminal })`; `FakePtyDriver` is the scripted one the tests use. The `terminals.*` wire and this interface are the product:
 * the process that runs them may change (a separate pty host would be a move, not a rewrite).
 */

export type PtySpawn = {
  readonly file: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly cols: number;
  readonly rows: number;
  /**
   * The shell does not stop a running command on `\x03` (PowerShell and cmd on ConPTY: the D4a spike): `interrupt()` then kills the shell's
   * child processes (not the shell) when no sign of the interrupt shows within `interruptGraceMs`.
   */
  readonly interruptKillsChildren?: boolean;
};

export type PtyExit = { readonly code: number | null; readonly signal: string | null };

export interface PtyHandle {
  /** The shell's process id; null when the driver has none (a fake). */
  readonly pid: number | null;
  write(data: Uint8Array | string): void;
  resize(cols: number, rows: number): void;
  /** One reader: what the pty writes. While `pause()`d the chunks are held (up to a cap) and delivered at `resume()`. */
  onData(listener: (chunk: Uint8Array) => void): void;
  onExit(listener: (exit: PtyExit) => void): void;
  /** Stop delivering output (flow control). Bun's terminal has no read pause of its own, so the driver holds what arrives. */
  pause(): void;
  resume(): void;
  /** `\x03`, and for a shell that ignores it, kill its children after a grace period. Never kills the shell. */
  interrupt(): void;
  /** Kill the tree first (`killTree`), then close the pty: never `close` alone. Resolves when the process has ended or after a short wait. */
  kill(): Promise<void>;
}

export interface PtyDriver {
  spawn(options: PtySpawn): PtyHandle;
}

/** The most a paused handle holds; older chunks are dropped (the registry's ring is smaller, so a reader sees a gap, never a stall). */
export const PAUSED_HOLD_BYTES = 4_000_000;

/** Delivers chunks to one listener, or holds them while paused. Shared by the drivers. */
export class PausableSink {
  private listener: ((chunk: Uint8Array) => void) | null = null;
  private held: Uint8Array[] = [];
  private heldBytes = 0;
  private paused = false;

  constructor(private readonly cap = PAUSED_HOLD_BYTES) {}

  get isPaused(): boolean {
    return this.paused;
  }

  get holding(): number {
    return this.heldBytes;
  }

  set(listener: (chunk: Uint8Array) => void): void {
    this.listener = listener;
  }

  push(chunk: Uint8Array): void {
    if (!this.paused) {
      this.listener?.(chunk);
      return;
    }
    this.held.push(chunk);
    this.heldBytes += chunk.length;
    while (this.heldBytes > this.cap && this.held.length > 1) {
      this.heldBytes -= this.held.shift()?.length ?? 0;
    }
  }

  pause(): void {
    this.paused = true;
  }

  resume(): void {
    this.paused = false;
    const held = this.held;
    this.held = [];
    this.heldBytes = 0;
    for (const chunk of held) {
      this.listener?.(chunk);
    }
  }
}
