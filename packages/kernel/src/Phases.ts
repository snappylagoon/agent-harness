import { assertNever } from "@agent-harness/protocol/Never";

import type { IPluginRow } from "./Config";

// The kernel's state machines, each one stored value and one transition function (docs/CORDIS_PLUGIN_SYSTEM.md, "Life of a plugin
// entry"). The kernel, the reloader and the loader all go through `pluginStep`; `snapshot()` reads the record, it derives nothing.

// --- one plugin row ---

/**
 * Where a plugin row is, as the kernel itself knows it (what it did to it), not what Cordis' fiber says:
 * - `mounting`: the module is being imported or the plugin applied for the first time
 * - `mounted`: it was mounted; whether its fiber is waiting for a service, applying or serving is Cordis' own machine (`fiberStatus`)
 * - `swapping`: the reloader is replacing its code now (the old code may still serve, or be between two versions)
 * - `failed`: the import or the first mount failed; nothing runs for the row
 * - `disabled`: the row is `enabled: false`; nothing runs
 * - `lost`: a swap failed and the old code could not be put back: nothing runs, the row stays so it can be seen and healed
 * - `unmounting`: being disposed; the record is removed when that ends
 */
export const PluginPhase = {
  Mounting: "mounting",
  Mounted: "mounted",
  Swapping: "swapping",
  Failed: "failed",
  Disabled: "disabled",
  Lost: "lost",
  /** Disabled while attached runs are still active; new surfaces are withdrawn and disposal completes once active runs finish. */
  Draining: "draining",
  Unmounting: "unmounting",
} as const;
export type PluginPhase = (typeof PluginPhase)[keyof typeof PluginPhase];

/** How a row's code is mounted: through the reloader (a file) or the Cordis loader (`cordis:<name>`, an installed package). */
export const PluginVia = { Reloader: "reloader", Loader: "loader" } as const;
export type PluginVia = (typeof PluginVia)[keyof typeof PluginVia];

export type PluginRecord =
  | { readonly phase: typeof PluginPhase.Failed | typeof PluginPhase.Lost; readonly row: IPluginRow; readonly via: PluginVia; readonly error: string }
  | {
      readonly phase: Exclude<PluginPhase, typeof PluginPhase.Failed | typeof PluginPhase.Lost>;
      readonly row: IPluginRow;
      readonly via: PluginVia;
    };

export const PluginEventKind = {
  /** The import or the first mount worked (or the swap did). */
  Mounted: "mounted",
  /** The import or the first mount failed. */
  MountFailed: "mount_failed",
  /** The reloader began to swap the code. */
  SwapStarted: "swap_started",
  /** The swap ended with a plugin mounted: the new code, or the old code put back. */
  SwapSettled: "swap_settled",
  /** The swap ended and the old code could not be put back. */
  SwapLost: "swap_lost",
  /** The row changed in place (options or `enabled`, by the loader). */
  Updated: "updated",
  /** Disable requested while active runs are attached: enter `draining` until runs finish. */
  DrainStarted: "drain_started",
  /** Re-enabled while `draining`: return to `mounted` without disposing attached runs. */
  DrainCancelled: "drain_cancelled",
  Unmount: "unmount",
} as const;
export type PluginEventKind = (typeof PluginEventKind)[keyof typeof PluginEventKind];

export type PluginEvent =
  | { readonly kind: typeof PluginEventKind.Mounted }
  | { readonly kind: typeof PluginEventKind.MountFailed; readonly error: string }
  | { readonly kind: typeof PluginEventKind.SwapStarted }
  | { readonly kind: typeof PluginEventKind.SwapSettled }
  | { readonly kind: typeof PluginEventKind.SwapLost; readonly error: string }
  | { readonly kind: typeof PluginEventKind.Updated; readonly row: IPluginRow }
  | { readonly kind: typeof PluginEventKind.DrainStarted; readonly row: IPluginRow }
  | { readonly kind: typeof PluginEventKind.DrainCancelled; readonly row: IPluginRow }
  | { readonly kind: typeof PluginEventKind.Unmount };

/** An event that does not apply in the phase it met: a kernel bug, never a state to carry on from. */
export class IllegalPluginTransition extends Error {
  constructor(
    readonly id: string,
    readonly phase: PluginPhase,
    readonly event: PluginEventKind,
  ) {
    super(`plugin "${id}": the event "${event}" does not apply while it is ${phase}`);
    this.name = "IllegalPluginTransition";
  }
}

/** The record of a row about to be mounted: `disabled` rows run nothing. */
export function pluginStart(row: IPluginRow, via: PluginVia): PluginRecord {
  return { phase: row.enabled ? PluginPhase.Mounting : PluginPhase.Disabled, row, via };
}

/** A row that could not even begin (its module path is refused): failed at once. */
export function pluginFailedAtStart(row: IPluginRow, via: PluginVia, error: string): PluginRecord {
  return { phase: PluginPhase.Failed, row, via, error };
}

/** The one transition function: (record, event) to the next record. */
export function pluginStep(record: PluginRecord, event: PluginEvent): PluginRecord {
  const { row, via } = record;
  const illegal = (): never => {
    throw new IllegalPluginTransition(row.id, record.phase, event.kind);
  };
  switch (event.kind) {
    case PluginEventKind.Unmount:
      return { phase: PluginPhase.Unmounting, row, via };
    case PluginEventKind.Mounted:
      return record.phase === PluginPhase.Mounting ? { phase: PluginPhase.Mounted, row, via } : illegal();
    case PluginEventKind.MountFailed:
      return record.phase === PluginPhase.Mounting ? { phase: PluginPhase.Failed, row, via, error: event.error } : illegal();
    case PluginEventKind.SwapStarted:
      return record.phase === PluginPhase.Mounted ? { phase: PluginPhase.Swapping, row, via } : illegal();
    case PluginEventKind.SwapSettled:
      return record.phase === PluginPhase.Swapping ? { phase: PluginPhase.Mounted, row, via } : illegal();
    case PluginEventKind.SwapLost:
      return record.phase === PluginPhase.Swapping ? { phase: PluginPhase.Lost, row, via, error: event.error } : illegal();
    case PluginEventKind.Updated:
      return record.phase === PluginPhase.Mounted || record.phase === PluginPhase.Disabled || record.phase === PluginPhase.Failed
        ? { phase: event.row.enabled ? PluginPhase.Mounted : PluginPhase.Disabled, row: event.row, via }
        : illegal();
    case PluginEventKind.DrainStarted:
      return record.phase === PluginPhase.Mounted
        ? { phase: PluginPhase.Draining, row: event.row, via }
        : illegal();
    case PluginEventKind.DrainCancelled:
      return record.phase === PluginPhase.Draining
        ? { phase: PluginPhase.Mounted, row: event.row, via }
        : illegal();
    default:
      return assertNever(event, "plugin event");
  }
}

// --- what a person reads (`snapshot().plugins[].status`) ---

export const PluginStatus = {
  Active: "active",
  Pending: "pending",
  Loading: "loading",
  Failed: "failed",
  Disabled: "disabled",
  Draining: "draining",
  Unloading: "unloading",
  /** The reloader is replacing the plugin's code now. */
  Swapping: "swapping",
  /** A swap failed and the old code did not come back. */
  Lost: "lost",
} as const;
export type PluginStatus = (typeof PluginStatus)[keyof typeof PluginStatus];

/** Cordis' `FiberState` numbers (a `const enum` the build cannot import); `tests/kernel/Phases.test.ts` pins them against a live fiber. */
export const CordisFiberState = { Pending: 0, Loading: 1, Active: 2, Failed: 3, Disposed: 4, Unloading: 5 } as const;

/** What Cordis' fiber says (its own machine, which changes when a service appears or an effect throws), as a status. */
export function fiberStatus(state: number): PluginStatus {
  switch (state) {
    case CordisFiberState.Pending:
      return PluginStatus.Pending;
    case CordisFiberState.Loading:
      return PluginStatus.Loading;
    case CordisFiberState.Active:
      return PluginStatus.Active;
    case CordisFiberState.Failed:
      return PluginStatus.Failed;
    case CordisFiberState.Disposed:
    case CordisFiberState.Unloading:
      return PluginStatus.Unloading;
    default:
      throw new Error(`unknown Cordis fiber state ${state}`);
  }
}

/** The status of a record. A `mounted` row reads its fiber; one with no fiber is lost (the kernel believes it runs, nothing does). */
export function pluginStatus(record: PluginRecord, fiberState: number | undefined, fiberFailed: boolean): PluginStatus {
  switch (record.phase) {
    case PluginPhase.Mounting:
      return PluginStatus.Loading;
    case PluginPhase.Swapping:
      return PluginStatus.Swapping;
    case PluginPhase.Failed:
      return PluginStatus.Failed;
    case PluginPhase.Disabled:
      return PluginStatus.Disabled;
    case PluginPhase.Lost:
      return PluginStatus.Lost;
    case PluginPhase.Draining:
      return PluginStatus.Draining;
    case PluginPhase.Unmounting:
      return PluginStatus.Unloading;
    case PluginPhase.Mounted:
      if (fiberState === undefined) {
        return PluginStatus.Lost;
      }
      return fiberFailed ? PluginStatus.Failed : fiberStatus(fiberState);
    default:
      return assertNever(record, "plugin record");
  }
}

// --- the kernel itself ---

/** `running` until `dispose()` is called; `disposing` while it waits for the operations in flight and tears down; then `disposed`. */
export const KernelPhase = { Running: "running", Disposing: "disposing", Disposed: "disposed" } as const;
export type KernelPhase = (typeof KernelPhase)[keyof typeof KernelPhase];

export const KernelEventKind = { Dispose: "dispose", Disposed: "disposed" } as const;
export type KernelEventKind = (typeof KernelEventKind)[keyof typeof KernelEventKind];

export function kernelStep(phase: KernelPhase, event: KernelEventKind): KernelPhase {
  switch (event) {
    case KernelEventKind.Dispose:
      return phase === KernelPhase.Running ? KernelPhase.Disposing : phase;
    case KernelEventKind.Disposed:
      return KernelPhase.Disposed;
    default:
      return assertNever(event, "kernel event");
  }
}

/** A public method of a kernel (or reloader) that has been disposed. */
export class KernelDisposedError extends Error {
  constructor(what: string) {
    super(`the kernel is disposed: ${what} refused`);
    this.name = "KernelDisposedError";
  }
}

// --- watching (one phase for the kernel and one for the reloader; the root symbol only publishes it) ---

/** `idle` is not watching, `watching` follows files, `stopped` is terminal (disposed): it never watches again. */
export const WatchPhase = { Idle: "idle", Watching: "watching", Stopped: "stopped" } as const;
export type WatchPhase = (typeof WatchPhase)[keyof typeof WatchPhase];

export const WatchEventKind = { Watch: "watch", Unwatch: "unwatch", Stop: "stop" } as const;
export type WatchEventKind = (typeof WatchEventKind)[keyof typeof WatchEventKind];

export function watchStep(phase: WatchPhase, event: WatchEventKind): WatchPhase {
  switch (event) {
    case WatchEventKind.Watch:
      return phase === WatchPhase.Stopped ? phase : WatchPhase.Watching;
    case WatchEventKind.Unwatch:
      return phase === WatchPhase.Stopped ? phase : WatchPhase.Idle;
    case WatchEventKind.Stop:
      return WatchPhase.Stopped;
    default:
      return assertNever(event, "watch event");
  }
}

// --- one operation at a time per plugin id ---

/**
 * Runs the work of one key in the order it was asked, one at a time; different keys run side by side. A work that throws does
 * not stop the ones behind it.
 */
export class KeyedQueue {
  private readonly tails = new Map<string, Promise<unknown>>();

  run<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const result = previous.then(work);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.tails.set(key, tail);
    void tail.then(() => {
      if (this.tails.get(key) === tail) {
        this.tails.delete(key);
      }
    });
    return result;
  }

  /** Resolves when everything asked so far (and what that asks in turn) has ended. */
  async idle(): Promise<void> {
    while (this.tails.size > 0) {
      await Promise.all([...this.tails.values()]);
    }
  }
}
