
export type PtySpawn = {
  readonly file: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly cols: number;
  readonly rows: number;
  readonly interruptKillsChildren?: boolean;
};

export type PtyExit = { readonly code: number | null; readonly signal: string | null };

export interface PtyHandle {
  readonly pid: number | null;
  write(data: Uint8Array | string): void;
  resize(cols: number, rows: number): void;
  onData(listener: (chunk: Uint8Array) => void): void;
  onExit(listener: (exit: PtyExit) => void): void;
  pause(): void;
  resume(): void;
  interrupt(): void;
  kill(): Promise<void>;
}

export interface PtyDriver {
  spawn(options: PtySpawn): PtyHandle;
}

export const PAUSED_HOLD_BYTES = 4_000_000;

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
