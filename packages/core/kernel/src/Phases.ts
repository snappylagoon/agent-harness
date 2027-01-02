import { assertNever } from "@agent-harness/protocol/Never";

import type { IPluginRow } from "./Config";



export const PluginPhase = {
  Mounting: "mounting",
  Mounted: "mounted",
  Swapping: "swapping",
  Failed: "failed",
  Disabled: "disabled",
  Lost: "lost",
  Draining: "draining",
  Unmounting: "unmounting",
} as const;
export type PluginPhase = (typeof PluginPhase)[keyof typeof PluginPhase];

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
  Mounted: "mounted",
  MountFailed: "mount_failed",
  SwapStarted: "swap_started",
  SwapSettled: "swap_settled",
  SwapLost: "swap_lost",
  Updated: "updated",
  DrainStarted: "drain_started",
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

export function pluginStart(row: IPluginRow, via: PluginVia): PluginRecord {
  return { phase: row.enabled ? PluginPhase.Mounting : PluginPhase.Disabled, row, via };
}

export function pluginFailedAtStart(row: IPluginRow, via: PluginVia, error: string): PluginRecord {
  return { phase: PluginPhase.Failed, row, via, error };
}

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


export const PluginStatus = {
  Active: "active",
  Pending: "pending",
  Loading: "loading",
  Failed: "failed",
  Disabled: "disabled",
  Draining: "draining",
  Unloading: "unloading",
  Swapping: "swapping",
  Lost: "lost",
} as const;
export type PluginStatus = (typeof PluginStatus)[keyof typeof PluginStatus];

export const CordisFiberState = { Pending: 0, Loading: 1, Active: 2, Failed: 3, Disposed: 4, Unloading: 5 } as const;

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

export class KernelDisposedError extends Error {
  constructor(what: string) {
    super(`the kernel is disposed: ${what} refused`);
    this.name = "KernelDisposedError";
  }
}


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

  async idle(): Promise<void> {
    while (this.tails.size > 0) {
      await Promise.all([...this.tails.values()]);
    }
  }
}
