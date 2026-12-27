
import { HostLogKind, HostLogLevel, hostLog } from "@agent-harness/core/HostLog";
import { DEFAULT_MAX_LIVE_SUBAGENTS_PER_TREE, maxLiveSubagentsPerTree, maxConcurrentStarts, setMaxConcurrentStarts, setMaxLiveSubagentsPerTree } from "./LaunchLimits";

export const DEFAULT_MAX_RUNNING_SUBAGENTS = DEFAULT_MAX_LIVE_SUBAGENTS_PER_TREE;
export const DEFAULT_MAX_MODEL_STREAMS = 16;
export const MAX_PENDING_SUBAGENTS = 20;

export const AiSlotState = { Pending: "pending", Held: "held", Released: "released", Canceled: "canceled" } as const;
export type AiSlotState = (typeof AiSlotState)[keyof typeof AiSlotState];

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
    readonly limitSource: "acquire_argument" | "max_model_streams" = "acquire_argument",
    private readonly capacity?: () => number,
  ) {}

  get running(): number {
    return this.held;
  }

  get waiting(): number {
    return this.queue.length;
  }

  acquire(limit: number, signal?: AbortSignal): Promise<AiSlot | null> {
    if (signal?.aborted === true) {
      this.logAdmission(AiSlotState.Canceled, 0, limit, false);
      return Promise.resolve(null);
    }
    const since = performance.now();
    if (this.queue.length === 0 && this.held < (this.capacity?.() ?? limit)) {
      return Promise.resolve(this.take(since, limit, false));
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
          this.logAdmission(AiSlotState.Canceled, this.waitedSince(since), limit, true);
          resolve(null);
          this.pump();
        }
      };
      signal?.addEventListener("abort", abort, { once: true });
      this.queue.push(waiter);
    });
  }

  private waitedSince(since: number): number {
    return Math.max(0, performance.now() - since);
  }

  private logAdmission(state: typeof AiSlotState.Held | typeof AiSlotState.Canceled, waitedMs: number, limit: number, queued: boolean): void {
    hostLog(HostLogLevel.Info, state === AiSlotState.Held ? HostLogKind.JobStart : HostLogKind.JobEnd, {
      what: "ai_slot", pool: this.name, state, queued, waitedMs, limit, limitSource: this.limitSource,
      running: this.running, waiting: this.waiting,
    });
  }

  private take(since: number, limit: number, queued: boolean): AiSlot {
    this.held += 1;
    const waitedMs = queued ? this.waitedSince(since) : 0;
    this.logAdmission(AiSlotState.Held, waitedMs, limit, queued);
    let state: AiSlotState = AiSlotState.Held;
    return {
      waitedMs,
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

  pump(): void {
    for (;;) {
      const head = this.queue[0];
      if (head === undefined || this.held >= (this.capacity?.() ?? head.limit)) {
        break;
      }
      this.queue.shift();
      head.grant(this.take(head.since, this.capacity?.() ?? head.limit, true));
    }
    if (this.held === 0 && this.queue.length === 0) {
      this.onIdle();
    }
  }
}

const chats = new Map<string, AiSlots>();

export function subagentSlotsOf(chatId: string): AiSlots {
  let slots = chats.get(chatId);
  if (slots === undefined) {
    const made: AiSlots = new AiSlots(`subagents:${chatId}`, () => {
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
let fixedStreams = false;
export const hasFixedModelStreams = () => fixedStreams;
export const modelStreamSlots = new AiSlots("model_streams", undefined, "max_model_streams");

export function setMaxModelStreams(limit: number | undefined): void {
  fixedStreams = limit !== undefined && Number.isInteger(limit) && limit >= 1;
  streamLimit = fixedStreams ? limit! : DEFAULT_MAX_MODEL_STREAMS;
}

export function maxModelStreams(): number {
  return streamLimit;
}

let subagentLimit: number | undefined;

export function setDefaultRunningSubagents(limit: number | undefined): void {
  subagentLimit = limit !== undefined && Number.isInteger(limit) && limit >= 1 ? limit : undefined;
}

export function defaultRunningSubagents(): number {
  return subagentLimit ?? maxLiveSubagentsPerTree();
}

/** One call for a stress-test plugin; pass undefined values (or call with none) to restore the defaults. */
export function raiseHostLimits(
  limits: { readonly modelStreams?: number; readonly runningSubagents?: number; readonly runningDelegates?: number; readonly maxLiveSubagentsPerTree?: number; readonly maxConcurrentStarts?: number } = {},
): void {
  setMaxModelStreams(limits.modelStreams);
  setDefaultRunningSubagents(limits.runningSubagents ?? limits.runningDelegates);
  setMaxLiveSubagentsPerTree(limits.maxLiveSubagentsPerTree);
  setMaxConcurrentStarts(limits.maxConcurrentStarts);
}

export function logSubagentWait(fields: { readonly chat: string; readonly subagent: string; readonly waitedMs: number; readonly running: number; readonly waiting: number; readonly limit: number }): void {
  hostLog(fields.waitedMs > 0 ? HostLogLevel.Warn : HostLogLevel.Info, HostLogKind.JobStart, { what: "subagent_slot", ...fields });
}

export function logSubagentDone(fields: { readonly chat: string; readonly subagent: string; readonly running: number; readonly waiting: number }): void {
  hostLog(HostLogLevel.Info, HostLogKind.JobEnd, { what: "subagent_slot", ...fields });
}

export function logStreamWait(waitedMs: number, running: number, waiting: number): void {
  if (waitedMs >= 100) {
    hostLog(HostLogLevel.Warn, HostLogKind.JobStart, { what: "model_stream_slot", waitedMs, running, waiting, limit: streamLimit });
  }
}

/** Launch semaphore: FIFO, abort-aware. Returns null when the signal aborts while waiting. */
export const startSlots = new AiSlots("starts");

export function acquireStart(signal?: AbortSignal): Promise<AiSlot | null> {
  return startSlots.acquire(maxConcurrentStarts(), signal);
}

export function logStartWait(fields: { readonly session: string; readonly waitedMs: number; readonly running: number; readonly waiting: number }): void {
  if (fields.waitedMs > 0) {
    hostLog(HostLogLevel.Warn, HostLogKind.JobStart, { what: "launch_slot", ...fields, limit: maxConcurrentStarts() });
  }
}

/** Compatibility names share the same pool and limit; they never create a second semaphore. */
export const DEFAULT_MAX_RUNNING_DELEGATES = DEFAULT_MAX_RUNNING_SUBAGENTS;
export const MAX_PENDING_DELEGATES = MAX_PENDING_SUBAGENTS;
export const delegateSlotsOf = subagentSlotsOf;
export const defaultRunningDelegates = defaultRunningSubagents;
export const maxRunningSubagents = defaultRunningSubagents;
export const setDefaultRunningDelegates = setDefaultRunningSubagents;
export function logDelegateWait(fields: Omit<Parameters<typeof logSubagentWait>[0], "subagent"> & { readonly delegate: string }): void {
  const { delegate, ...rest } = fields;
  logSubagentWait({ ...rest, subagent: delegate });
}
export function logDelegateDone(fields: Omit<Parameters<typeof logSubagentDone>[0], "subagent"> & { readonly delegate: string }): void {
  const { delegate, ...rest } = fields;
  logSubagentDone({ ...rest, subagent: delegate });
}
