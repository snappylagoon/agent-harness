import { afterCommitOf } from "./Bus";
import type {
  Bus,
  ConsumerHandle,
  ConsumerHandler,
  ConsumerOptions,
  ReadResult,
  SubscribeOptions,
  UnitOfWork,
} from "./Bus";
import { type ConsumerStore, MemoryConsumerStore, runConsumer } from "./Consumer";
import { type BusEvent, type BusGap, completeEvent, type NewEvent } from "./Envelope";
import { abortableSleep, type Sleep } from "./Sleep";
import { matchesAny, type TopicFilter } from "./Topic";

export type Retention = {
  /** Keep at most this many events. */
  maxEvents?: number;
  /** Drop events older than this many ms (by the event time). */
  maxAgeMs?: number;
};

/**
 * Fault injection for tests of apps and SDKs. It acts on the delivery to subscribers only, never on the log:
 * `read()` always sees the true log. A dropped event leaves a hole the client must detect through its cursor
 * (the next event's seq is not cursor + 1) and repair by reading from the cursor.
 */
export type Faults = {
  drop?: (event: BusEvent) => boolean;
  /** Milliseconds to wait before the event is delivered. */
  delay?: (event: BusEvent) => number;
  duplicate?: (event: BusEvent) => boolean;
};

export type MemoryBusOptions = {
  retention?: Retention;
  now?: () => number;
  faults?: Faults;
  /** Shared across "restarts" of the consumers of this bus; a new in-memory store by default. */
  consumerStore?: ConsumerStore;
  sleep?: Sleep;
};

/**
 * The in-memory bus (tests and the demo backend). The log is an array with seq 1, 2, 3, ...
 * `floor` is the lowest seq a reader can still get: the first held seq, or `head + 1` when nothing is held
 * (a never-used bus has floor 1). A cursor `after < floor - 1` has lost events and gets a gap.
 * A subscriber holds only a cursor and is woken on publish: it reads the log at its own pace, so nothing queues per
 * subscriber, and one that falls behind the floor gets a gap instead of the lost events.
 */
export class MemoryBus implements Bus {
  faults: Faults;
  readonly consumerStore: ConsumerStore;
  private readonly log: BusEvent[] = [];
  private lastSeq = 0;
  private readonly retention: Retention;
  private readonly now: () => number;
  private readonly sleep: Sleep;
  private readonly wakeups = new Set<() => void>();

  constructor(options: MemoryBusOptions = {}) {
    this.retention = options.retention ?? {};
    this.now = options.now ?? Date.now;
    this.faults = options.faults ?? {};
    this.consumerStore = options.consumerStore ?? new MemoryConsumerStore();
    this.sleep = options.sleep ?? abortableSleep;
  }

  async publish(event: NewEvent, within?: UnitOfWork): Promise<void> {
    const afterCommit = afterCommitOf(within);
    if (afterCommit) {
      afterCommit(() => this.append(event));
      return;
    }
    this.append(event);
  }

  async head(): Promise<number> {
    return this.lastSeq;
  }

  floor(): number {
    const first = this.log[0];
    return first ? first.seq : this.lastSeq + 1;
  }

  async read(filter: TopicFilter, after: number, limit: number): Promise<ReadResult> {
    const events: BusEvent[] = [];
    for (let i = this.indexAfter(after); i < this.log.length && events.length < limit; i += 1) {
      const candidate = this.log[i];
      if (candidate && matchesAny(filter, candidate.type)) {
        events.push(candidate);
      }
    }
    return { events, floor: this.floor(), head: this.lastSeq };
  }

  subscribe(filter: TopicFilter, options: SubscribeOptions = {}): AsyncIterable<BusEvent | BusGap> {
    // The start is fixed now, not at the first next(), so "live only" means from this call.
    return this.iterate(filter, options.after ?? this.lastSeq, options.signal);
  }

  consumer(
    name: string,
    filter: TopicFilter,
    handler: ConsumerHandler,
    options?: ConsumerOptions,
  ): Promise<ConsumerHandle> {
    return runConsumer(this, this.consumerStore, name, filter, handler, options);
  }

  /** Applies the retention and raises the floor. Runs on every publish too. */
  trim(): void {
    const { maxEvents, maxAgeMs } = this.retention;
    let drop = 0;
    if (maxEvents !== undefined && this.log.length > maxEvents) {
      drop = this.log.length - maxEvents;
    }
    if (maxAgeMs !== undefined) {
      const cutoff = this.now() - maxAgeMs;
      while (drop < this.log.length && Date.parse(this.log[drop]?.time ?? "") < cutoff) {
        drop += 1;
      }
    }
    if (drop > 0) {
      this.log.splice(0, drop);
    }
  }

  /** Drops every event with seq below `floor` (a test hook that forces a gap). */
  trimTo(floor: number): void {
    let drop = 0;
    while (drop < this.log.length && (this.log[drop]?.seq ?? floor) < floor) {
      drop += 1;
    }
    this.log.splice(0, drop);
  }

  private append(event: NewEvent): void {
    this.lastSeq += 1;
    this.log.push(completeEvent(event, this.lastSeq, this.now()));
    this.trim();
    for (const wake of [...this.wakeups]) {
      wake();
    }
  }

  // Index in the log of the first event with seq > after.
  private indexAfter(after: number): number {
    const first = this.log[0];
    if (!first) {
      return 0;
    }
    return Math.min(Math.max(after + 1 - first.seq, 0), this.log.length);
  }

  private waitForPublish(signal?: AbortSignal): Promise<void> {
    return new Promise<void>((resolve) => {
      if (signal?.aborted) {
        resolve();
        return;
      }
      const done = (): void => {
        this.wakeups.delete(done);
        signal?.removeEventListener("abort", done);
        resolve();
      };
      this.wakeups.add(done);
      signal?.addEventListener("abort", done, { once: true });
    });
  }

  private async *iterate(
    filter: TopicFilter,
    start: number,
    signal?: AbortSignal,
  ): AsyncGenerator<BusEvent | BusGap, void, undefined> {
    let cursor = start;
    while (!signal?.aborted) {
      if (cursor < this.floor() - 1) {
        // the head is taken before the yield: an event published while the reader is away is after the gap, not inside it
        const head = this.lastSeq;
        yield { kind: "gap", floor: this.floor(), head };
        cursor = head;
        continue;
      }
      let next: BusEvent | undefined;
      for (let i = this.indexAfter(cursor); i < this.log.length; i += 1) {
        const candidate = this.log[i];
        if (candidate && matchesAny(filter, candidate.type)) {
          next = candidate;
          break;
        }
      }
      if (!next) {
        cursor = this.lastSeq;
        await this.waitForPublish(signal);
        continue;
      }
      cursor = next.seq;
      if (this.faults.drop?.(next)) {
        continue;
      }
      const delayMs = this.faults.delay?.(next) ?? 0;
      if (delayMs > 0) {
        await this.sleep(delayMs, signal);
        if (signal?.aborted) {
          return;
        }
      }
      yield next;
      if (this.faults.duplicate?.(next)) {
        yield next;
      }
    }
  }
}
