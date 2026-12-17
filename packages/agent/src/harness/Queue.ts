import { HostLogKind, HostLogLevel, hostLog } from "@agent-harness/core/HostLog";

/** Items an `AsyncQueue` may hold, unread, before it says so in the host log. A reader that is this far behind is stuck. */
export const ASYNC_QUEUE_HIGH_WATER = 10_000;

/**
 * An async queue: `put` never waits, `get` waits for an item. What `asyncio.Queue` was to the host's inbox.
 *
 * It is not unbounded: past `highWater` unread items, `put` logs one warning (host log, kind `memory`) and then, per
 * `overflow`, either keeps the item (`warn`: the items are control messages, such as an approval answer, that must not be lost)
 * or drops the oldest one (`drop_oldest`: a stream of events a stuck reader cannot use anyway). One warning per time the queue
 * rises past the mark: it is armed again when the queue falls back to half of it.
 *
 * | State    | Event                    | Next |
 * |----------|--------------------------|------|
 * | `normal` | put, size > highWater    | `warned` (one log line; `drop_oldest` also drops one) |
 * | `warned` | put                      | `warned` (`drop_oldest`: drops the oldest) |
 * | `warned` | get, size <= highWater/2 | `normal` |
 */
export const AsyncQueueOverflow = { Warn: "warn", DropOldest: "drop_oldest" } as const;
export type AsyncQueueOverflow = (typeof AsyncQueueOverflow)[keyof typeof AsyncQueueOverflow];

export type AsyncQueueOptions = {
  readonly name?: string;
  readonly highWater?: number;
  readonly overflow?: AsyncQueueOverflow;
};

export class AsyncQueue<T> {
  private readonly items: T[] = [];

  private readonly waiting: ((item: T) => void)[] = [];

  private warned = false;

  private dropped = 0;

  private readonly name: string;

  private readonly highWater: number;

  private readonly overflow: AsyncQueueOverflow;

  constructor(options: AsyncQueueOptions = {}) {
    this.name = options.name ?? "queue";
    this.highWater = options.highWater ?? ASYNC_QUEUE_HIGH_WATER;
    this.overflow = options.overflow ?? AsyncQueueOverflow.Warn;
  }

  put(item: T): void {
    const waiter = this.waiting.shift();
    if (waiter !== undefined) {
      waiter(item);
      return;
    }
    this.items.push(item);
    if (this.items.length > this.highWater) {
      if (!this.warned) {
        this.warned = true;
        hostLog(HostLogLevel.Warn, HostLogKind.Memory, { what: "queue_high_water", queue: this.name, size: this.items.length, highWater: this.highWater, overflow: this.overflow });
      }
      if (this.overflow === AsyncQueueOverflow.DropOldest) {
        this.items.shift();
        this.dropped += 1;
      }
    }
  }

  async get(): Promise<T> {
    const item = this.items.shift();
    if (item !== undefined) {
      if (this.warned && this.items.length <= this.highWater / 2) {
        this.warned = false;
      }
      return item;
    }
    return await new Promise<T>((resolve) => {
      this.waiting.push(resolve);
    });
  }

  get size(): number {
    return this.items.length;
  }

  /** How many items `drop_oldest` has let go. */
  get droppedCount(): number {
    return this.dropped;
  }
}
