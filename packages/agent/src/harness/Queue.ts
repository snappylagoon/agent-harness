import { HostLogKind, HostLogLevel, hostLog } from "@agent-harness/core/HostLog";

export const ASYNC_QUEUE_HIGH_WATER = 10_000;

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

  get droppedCount(): number {
    return this.dropped;
  }
}
