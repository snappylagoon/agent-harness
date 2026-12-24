import { HostLogKind, HostLogLevel, hostLog } from "@agent-harness/core/HostLog";
import { busy } from "./Begin";
import type { ConnectionTransactions } from "./Unit";

export const UpkeepConstants = {
  TickMs: 5_000,
  /** The writer must be quiet this long before a PASSIVE checkpoint. */
  PassiveQuietMs: 2_000,
  /** Writes since the last checkpoint that count as a burst. */
  BurstWrites: 200,
  /** The writer must be quiet this long before a TRUNCATE checkpoint. */
  TruncateQuietMs: 60_000,
  /** A TRUNCATE is worth it only with this many pages in the WAL, when the count is known. */
  TruncateMinWalPages: 1,
  OptimizeEveryMs: 4 * 60 * 60 * 1000,
} as const;

export const UpkeepAction = {
  None: "none",
  Optimize: "optimize",
  CheckpointPassive: "checkpoint_passive",
  CheckpointTruncate: "checkpoint_truncate",
} as const;
export type UpkeepAction = (typeof UpkeepAction)[keyof typeof UpkeepAction];

export const UpkeepPhase = { Idle: "idle", Running: "running", Stopped: "stopped" } as const;
export type UpkeepPhase = (typeof UpkeepPhase)[keyof typeof UpkeepPhase];

export type UpkeepState =
  | { readonly phase: typeof UpkeepPhase.Idle }
  | { readonly phase: typeof UpkeepPhase.Running; readonly action: UpkeepAction }
  | { readonly phase: typeof UpkeepPhase.Stopped };

export type UpkeepInput = {
  readonly phase: UpkeepPhase;
  readonly leaseHeld: boolean;
  readonly waiters: number;
  readonly readerSnapshotActive: boolean;
  readonly msSinceLastWrite: number;
  readonly writesSinceCheckpoint: number;
  /** null: never optimized since the start. */
  readonly msSinceOptimize: number | null;
  readonly walPages?: number;
};

export function decideUpkeep(input: UpkeepInput): UpkeepAction {
  if (input.phase !== UpkeepPhase.Idle || input.leaseHeld || input.waiters > 0) return UpkeepAction.None;
  if (input.msSinceOptimize === null || input.msSinceOptimize >= UpkeepConstants.OptimizeEveryMs) return UpkeepAction.Optimize;
  if (input.writesSinceCheckpoint > 0 && input.msSinceLastWrite >= UpkeepConstants.TruncateQuietMs && !input.readerSnapshotActive
    && (input.walPages === undefined || input.walPages >= UpkeepConstants.TruncateMinWalPages)) {
    return UpkeepAction.CheckpointTruncate;
  }
  if (input.writesSinceCheckpoint >= UpkeepConstants.BurstWrites && input.msSinceLastWrite >= UpkeepConstants.PassiveQuietMs) {
    return UpkeepAction.CheckpointPassive;
  }
  return UpkeepAction.None;
}

export type UpkeepTimers = {
  readonly now: () => number;
  readonly setInterval: (run: () => void, ms: number) => unknown;
  readonly clearInterval: (handle: unknown) => void;
};

const realTimers: UpkeepTimers = {
  now: () => performance.now(),
  setInterval: (run, ms) => {
    const handle = setInterval(run, ms);
    (handle as { unref?: () => void }).unref?.();
    return handle;
  },
  clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
};

export type UpkeepOptions = {
  readonly writer: ConnectionTransactions;
  readonly reader: ConnectionTransactions;
  /** Runs one action on the writer connection; called while the writer lease is held. */
  readonly run: (action: Exclude<UpkeepAction, "none">) => Promise<Readonly<Record<string, unknown>>>;
  readonly timers?: UpkeepTimers;
  readonly tickMs?: number;
};

export class UpkeepScheduler {
  private state: UpkeepState = { phase: UpkeepPhase.Idle };
  private handle: unknown;
  private readonly timers: UpkeepTimers;
  private lastWriteAt: number;
  private lastOptimizeAt: number | null = null;
  private seenAcquisitions: number;
  private writesSinceCheckpoint = 0;
  private current: Promise<void> = Promise.resolve();

  constructor(private readonly options: UpkeepOptions) {
    this.timers = options.timers ?? realTimers;
    this.lastWriteAt = this.timers.now();
    this.seenAcquisitions = options.writer.acquisitions;
  }

  get phase(): UpkeepPhase { return this.state.phase; }

  start(): void {
    if (this.handle !== undefined || this.state.phase === UpkeepPhase.Stopped) return;
    this.handle = this.timers.setInterval(() => { void this.tick(); }, this.options.tickMs ?? UpkeepConstants.TickMs);
  }

  async stop(): Promise<void> {
    this.state = { phase: UpkeepPhase.Stopped };
    if (this.handle !== undefined) this.timers.clearInterval(this.handle);
    this.handle = undefined;
    await this.current;
  }

  private decide(ownLease = false): UpkeepAction {
    const { writer, reader } = this.options;
    const now = this.timers.now();
    const grants = writer.acquisitions;
    if (!ownLease && (grants !== this.seenAcquisitions || writer.current !== null)) {
      this.writesSinceCheckpoint += grants - this.seenAcquisitions;
      this.seenAcquisitions = grants;
      this.lastWriteAt = now;
    }
    return decideUpkeep({
      phase: this.state.phase,
      leaseHeld: !ownLease && writer.current !== null,
      waiters: writer.waiters,
      readerSnapshotActive: reader.current !== null || reader.waiters > 0,
      msSinceLastWrite: now - this.lastWriteAt,
      writesSinceCheckpoint: this.writesSinceCheckpoint,
      msSinceOptimize: this.lastOptimizeAt === null ? null : now - this.lastOptimizeAt,
    });
  }

  /** One scheduler step; the timer calls it. Returns the action it ran. */
  tick(): Promise<UpkeepAction> {
    const result = this.step();
    this.current = result.then(() => undefined, () => undefined);
    return result;
  }

  private async step(): Promise<UpkeepAction> {
    if (this.decide() === UpkeepAction.None) return UpkeepAction.None;
    const release = await this.options.writer.acquire(undefined, "upkeep");
    let action: UpkeepAction = UpkeepAction.None;
    try {
      // The lease is ours now: decide again, without counting our own grant as a write.
      const input = this.decide(true);
      action = input === UpkeepAction.None || this.options.writer.waiters > 0 ? UpkeepAction.None : input;
      if (action === UpkeepAction.None) return action;
      this.state = { phase: UpkeepPhase.Running, action };
      const startedAt = this.timers.now();
      let outcome = "done";
      let fields: Readonly<Record<string, unknown>> = {};
      try {
        fields = await this.options.run(action);
      } catch (error) {
        if (!busy(error)) outcome = "failed";
        else outcome = "busy";
        if (outcome === "failed") fields = { error: String(error) };
      }
      hostLog(outcome === "failed" ? HostLogLevel.Warn : HostLogLevel.Info, HostLogKind.Upkeep, { action, ms: Math.round(this.timers.now() - startedAt), outcome, ...fields });
      if (outcome !== "busy") {
        if (action === UpkeepAction.Optimize) this.lastOptimizeAt = this.timers.now();
        else this.writesSinceCheckpoint = 0;
      }
      return action;
    } finally {
      this.seenAcquisitions = this.options.writer.acquisitions;
      if (this.state.phase === UpkeepPhase.Running) this.state = { phase: UpkeepPhase.Idle };
      release();
    }
  }
}
