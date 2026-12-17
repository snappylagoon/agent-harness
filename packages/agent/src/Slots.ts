/**
 * Slots: a counted limit on work that runs at once, where the extra work waits its turn (first in, first out).
 *
 * One slot has this life. A request starts `pending` when the limit is full, or `held` at once when it is not.
 *
 * | From      | Event                         | To         |
 * |-----------|-------------------------------|------------|
 * | (new)     | acquire, and a place is free  | `held`     |
 * | (new)     | acquire, and the limit is full| `pending`  |
 * | `pending` | a holder releases             | `held`     |
 * | `pending` | the signal aborts             | `canceled` (it never held a place; `acquire` returns null) |
 * | `held`    | release                       | `released` |
 * | `released`| release again                 | no change (a stale release gives no second place back) |
 *
 * Two users: the sub-agents of one chat (`delegateSlotsOf`, the limit is `limits.maxRunningDelegates`) and the model
 * streams of the whole host (`modelStreamSlots`).
 */

import { HostLogKind, HostLogLevel, hostLog } from "@agent-harness/core/HostLog";

/** The delegates a chat runs at once when no limit is set. */
export const DEFAULT_MAX_RUNNING_DELEGATES = 3;
/** The model streams the host holds open at once. */
export const DEFAULT_MAX_MODEL_STREAMS = 4;
/** The delegates that may wait, past the running ones, before a new call is refused. */
export const MAX_PENDING_DELEGATES = 20;

export const AiSlotState = { Pending: "pending", Held: "held", Released: "released", Canceled: "canceled" } as const;
export type AiSlotState = (typeof AiSlotState)[keyof typeof AiSlotState];

/** A place that is held. `release` gives it back once; more calls do nothing. */
export type AiSlot = {
  readonly waitedMs: number;
  release(): void;
};

type Waiter = {
  readonly limit: number;
  readonly since: number;
  readonly grant: (slot: AiSlot) => void;
};

export class AiSlots {
  private held = 0;
  private readonly queue: Waiter[] = [];

  constructor(
    readonly name: string,
    private readonly onIdle: () => void = () => undefined,
  ) {}

  get running(): number {
    return this.held;
  }

  get waiting(): number {
    return this.queue.length;
  }

  /**
   * A place under `limit`. Resolves at once when one is free, else when a holder releases, in order. Resolves `null` when
   * `signal` aborts first: the caller holds nothing then.
   */
  acquire(limit: number, signal?: AbortSignal): Promise<AiSlot | null> {
    if (signal?.aborted === true) {
      return Promise.resolve(null);
    }
    const since = Date.now();
    if (this.queue.length === 0 && this.held < limit) {
      return Promise.resolve(this.take(since));
    }
    return new Promise<AiSlot | null>((resolve) => {
      const waiter: Waiter = {
        limit,
        since,
        grant: (slot) => {
          signal?.removeEventListener("abort", abort);
          resolve(slot);
        },
      };
      const abort = (): void => {
        const at = this.queue.indexOf(waiter);
        if (at >= 0) {
          this.queue.splice(at, 1);
          resolve(null);
          this.pump();
        }
      };
      signal?.addEventListener("abort", abort, { once: true });
      this.queue.push(waiter);
    });
  }

  private take(since: number): AiSlot {
    this.held += 1;
    let state: AiSlotState = AiSlotState.Held;
    return {
      waitedMs: Date.now() - since,
      release: () => {
        if (state !== AiSlotState.Held) {
          return;
        }
        state = AiSlotState.Released;
        this.held -= 1;
        this.pump();
      },
    };
  }

  /** Give places to the waiters at the head while the head's limit allows; a head the limit blocks holds the rest back (fair order). */
  private pump(): void {
    for (;;) {
      const head = this.queue[0];
      if (head === undefined || this.held >= head.limit) {
        break;
      }
      this.queue.shift();
      head.grant(this.take(head.since));
    }
    if (this.held === 0 && this.queue.length === 0) {
      this.onIdle();
    }
  }
}

const chats = new Map<string, AiSlots>();

/** The delegate slots of one chat: made on first use, dropped when idle. */
export function delegateSlotsOf(chatId: string): AiSlots {
  let slots = chats.get(chatId);
  if (slots === undefined) {
    const made: AiSlots = new AiSlots(`delegates:${chatId}`, () => {
      if (chats.get(chatId) === made) {
        chats.delete(chatId);
      }
    });
    slots = made;
    chats.set(chatId, made);
  }
  return slots;
}

let streamLimit = DEFAULT_MAX_MODEL_STREAMS;
export const modelStreamSlots = new AiSlots("model_streams");

/** The host sets this once at start; below 1 means the default. */
export function setMaxModelStreams(limit: number | undefined): void {
  streamLimit = limit !== undefined && Number.isInteger(limit) && limit >= 1 ? limit : DEFAULT_MAX_MODEL_STREAMS;
}

export function maxModelStreams(): number {
  return streamLimit;
}

/** A line of the host log (kind `job_start`) that says a delegate waited for its place, with the counts. Never throws. */
export function logDelegateWait(fields: { readonly chat: string; readonly delegate: string; readonly waitedMs: number; readonly running: number; readonly waiting: number; readonly limit: number }): void {
  hostLog(fields.waitedMs > 0 ? HostLogLevel.Warn : HostLogLevel.Info, HostLogKind.JobStart, { what: "delegate_slot", ...fields });
}

/** A line (kind `job_end`) when a delegate gives its place back. */
export function logDelegateDone(fields: { readonly chat: string; readonly delegate: string; readonly running: number; readonly waiting: number }): void {
  hostLog(HostLogLevel.Info, HostLogKind.JobEnd, { what: "delegate_slot", ...fields });
}

/** A line when a model stream waited more than a moment for its place. */
export function logStreamWait(waitedMs: number, running: number, waiting: number): void {
  if (waitedMs >= 100) {
    hostLog(HostLogLevel.Warn, HostLogKind.JobStart, { what: "model_stream_slot", waitedMs, running, waiting, limit: streamLimit });
  }
}
