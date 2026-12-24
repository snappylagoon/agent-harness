import { newId } from "@agent-harness/core";
import { CounterName, registerCounter } from "@agent-harness/core/Counters";
import { HostLogKind, HostLogLevel, hostLog } from "@agent-harness/core/HostLog";
import { linkedSignal } from "@agent-harness/core/LinkedSignal";
import type { LinkedSignal } from "@agent-harness/core/LinkedSignal";

import {
  afterCommitOf,
  type Bus,
  type BusEvent,
  type BusGap,
  type ConsumerHandle,
  type ConsumerHandler,
  type ConsumerOptions,
  type ConsumerStore,
  completeEvent,
  EventType,
  type DeadLetter,
  matchesAny,
  type NewEvent,
  type ReadResult,
  runConsumer,
  type SubscribeOptions,
  type TopicFilter,
  type UnitOfWork,
} from "@agent-harness/event-bus";
import type { EventAppend, IEventLog } from "./EventLog";
import { onEventsCommitted } from "./EventWake";
import type { IStorage, ReadUnitMode } from "./Storage";
import type { MikroSessionUnitOfWork } from "./orm/mikro/UnitOfWork";

export type EventUnit = {
  readonly eventLog: IEventLog;
  readonly pending?: boolean;
  withEventLog?<T>(work: (log: IEventLog) => Promise<T>, signal?: AbortSignal): Promise<T>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
};

export type StoredBusOptions = {
  maxAgeMs?: number;
  maxEvents?: number;
  pollMs?: number;
  wake?: (onWake: () => void, onState?: (listening: boolean) => void) => Promise<() => void>;
  trimEveryMs?: number;
  trimBatch?: number;
  schedule?: (fn: () => void, ms: number) => () => void;
  now?: () => number;
  holeWaitMs?: number;
  leaseMs?: number;
  renewMs?: number;
  owner?: string;
  /** Write-behind delay for a publish without a unit. 0 flushes every publish. Default 200. */
  flushMs?: number;
  /** A batch of this many buffered events flushes at once. Default 256. */
  flushEvents?: number;
};

const DEFAULT_MAX_AGE_MS = 7 * 24 * 3_600_000;
const DEFAULT_MAX_EVENTS = 100_000;
const DEFAULT_POLL_MS = 1000;
const LISTENING_POLL_MS = 15_000;
const DEFAULT_TRIM_EVERY_MS = 3_600_000;
const TRIM_BATCH = 500;
const DEFAULT_LEASE_MS = 30_000;
const DEFAULT_RENEW_MS = 10_000;
const DEFAULT_FLUSH_MS = 200;
const DEFAULT_FLUSH_EVENTS = 256;
const PAGE = 200;

/** Event types that flush the write-behind buffer at once: the publisher resolves after the batch is committed. */
export const URGENT_BUS_EVENTS: ReadonlySet<string> = new Set<string>([
  EventType.TurnEnded,
  EventType.TurnFailed,
  EventType.TurnCancelled,
  EventType.TurnWaiting,
  EventType.SessionQuestionAsked,
  EventType.SessionApprovalAsked,
  EventType.ApprovalAsked,
  EventType.ApprovalSettled,
  EventType.SelfEditApprovalRequested,
  EventType.SelfEditApprovalAnswered,
]);
export const HOLE_WAIT_MS = 3000;
const HOLE_RETRY_MS = 100;

type LogMode = ReadUnitMode | "write";

type LogRun = <T>(body: (log: IEventLog) => Promise<T>, mode?: LogMode, signal?: AbortSignal) => Promise<T>;

export class StoredBus implements Bus {
  private readonly options: StoredBusOptions;
  private readonly owner: string;
  private readonly now: () => number;
  private readonly pollMs: number;
  private pollEveryMs: number;
  private readonly holeWaitMs: number;
  private readonly changed = new Set<() => void>();
  private readonly consumers = new Set<ConsumerHandle>();
  private version = 0;
  private subscribers = 0;
  private readonly stopCounter: () => void;
  private lastHead: number | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private polling = false;
  private cancelTrim: (() => void) | null = null;
  private stopWake: (() => void) | null = null;
  private stopListen: (() => void) | null = null;
  private closed = false;
  private trimmedBelow = 0;
  private readonly closing = new AbortController();
  private readonly flushMs: number;
  private readonly flushEvents: number;
  private readonly buffer: EventAppend[] = [];
  private flushing: Promise<void> = Promise.resolve();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private flushFailed = false;
  private readonly stopBuffered: () => void;

  private constructor(
    private readonly openUnit: (mode: LogMode) => Promise<EventUnit>,
    options: StoredBusOptions,
  ) {
    this.options = options;
    this.owner = options.owner ?? newId();
    this.now = options.now ?? Date.now;
    this.pollMs = Math.max(1, options.pollMs ?? DEFAULT_POLL_MS);
    this.pollEveryMs = this.pollMs;
    this.holeWaitMs = Math.max(0, options.holeWaitMs ?? HOLE_WAIT_MS);
    this.stopCounter = registerCounter(CounterName.BusSubscribers, () => this.subscribers);
    this.flushMs = Math.max(0, options.flushMs ?? DEFAULT_FLUSH_MS);
    this.flushEvents = Math.max(1, options.flushEvents ?? DEFAULT_FLUSH_EVENTS);
    this.stopBuffered = registerCounter(CounterName.BusBuffered, () => this.buffer.length);
  }

  static async open(openUnit: (mode: LogMode) => Promise<EventUnit>, options: StoredBusOptions = {}): Promise<StoredBus> {
    const bus = new StoredBus(openUnit, options);
    bus.stopWake = onEventsCommitted(() => bus.wake());
    if (options.wake !== undefined) {
      try {
        bus.stopListen = await options.wake(
          () => bus.wake(),
          (listening) => bus.setPollEvery(listening ? Math.max(bus.pollMs, LISTENING_POLL_MS) : bus.pollMs),
        );
      } catch (error) {
        console.warn(`event wake-up listener unavailable, polling every ${bus.pollMs} ms: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    await bus.trim();
    const every = options.trimEveryMs ?? DEFAULT_TRIM_EVERY_MS;
    const schedule =
      options.schedule ??
      ((fn: () => void, ms: number): (() => void) => {
        const timer = setInterval(fn, ms);
        return () => clearInterval(timer);
      });
    bus.cancelTrim = schedule(() => {
      void bus.trim().catch(() => undefined);
    }, every);
    return bus;
  }

  private readonly run: LogRun = async (body, mode = "snapshot", signal) => {
    // A given signal is already linked to `closing` by its caller (see `subscribe`): no composite per read.
    const stop = mode === "write" ? signal : signal ?? this.closing.signal;
    stop?.throwIfAborted();
    // Read-your-writes: a read waits for the buffered events to commit. A failed flush keeps its batch and does not fail the read.
    if (mode !== "write" && this.buffer.length > 0) await this.flush().catch(() => undefined);
    const unit = await this.openUnit(mode);
    if (unit.withEventLog !== undefined) return await unit.withEventLog(body, stop);
    if (unit.pending === true) throw new Error("committed event-log access requires the transaction owner");
    try {
      const result = await body(unit.eventLog);
      await unit.commit();
      return result;
    } catch (error) {
      await unit.rollback().catch(() => undefined);
      throw error;
    }
  };

  async publish(event: NewEvent, within?: UnitOfWork): Promise<void> {
    if (event.type === EventType.UiWorkspaceNavigationRequested) throw new Error("workspace navigation requests are app-local commands");
    const { seq: _seq, ...stored } = completeEvent(event, 0, this.now());
    const append: EventAppend = stored;
    const afterCommit = afterCommitOf(within);
    const log = (within as Partial<EventUnit> | undefined)?.eventLog;
    if (afterCommit && log) {
      await log.append(append);
      afterCommit(() => this.wake());
      return;
    }
    this.buffer.push(append);
    if (this.flushFailed || this.flushMs === 0 || this.buffer.length >= this.flushEvents || URGENT_BUS_EVENTS.has(event.type)) {
      await this.flush();
      return;
    }
    this.armFlush();
  }

  /** Number of events buffered and not yet committed. */
  get buffered(): number { return this.buffer.length; }

  /** Commits every buffered event in one write unit, in arrival order, then wakes the readers. Rethrows a failed commit; the batch stays buffered. */
  flush(): Promise<void> {
    const done = this.flushing.then(async () => await this.drain());
    this.flushing = done.catch(() => undefined);
    return done;
  }

  private armFlush(): void {
    if (this.flushTimer !== null) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush().catch(() => undefined);
    }, this.flushMs);
    (this.flushTimer as { unref?: () => void }).unref?.();
  }

  private async drain(): Promise<void> {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.buffer.length === 0) return;
    const batch = this.buffer.slice();
    try {
      await this.run(async (log) => {
        for (const next of batch) await log.append(next);
      }, "write");
    } catch (error) {
      // The batch stays buffered (it was rolled back, so a retry appends it once). A timer retries once; the next publish or flush rethrows.
      const retry = !this.flushFailed;
      this.flushFailed = true;
      hostLog(HostLogLevel.Warn, HostLogKind.Notice, { op: "bus.flush", events: batch.length, error: error instanceof Error ? error.message : String(error) });
      if (retry && !this.closed) this.armFlush();
      throw error;
    }
    this.buffer.splice(0, batch.length);
    this.flushFailed = false;
    this.wake();
  }

  async head(): Promise<number> {
    return await this.run(async (log) => await log.head(), "autocommit");
  }

  async read(filter: TopicFilter, after: number, limit: number): Promise<ReadResult> {
    const { held: _held, ...result } = await this.readPage(filter, after, limit);
    return result;
  }

  private async readPage(
    filter: TopicFilter,
    after: number,
    limit: number,
    signal?: AbortSignal,
  ): Promise<ReadResult & { held: boolean }> {
    return await this.run(async (log) => {
      const realHead = await log.head();
      let floor = Math.min(await log.floor(), realHead + 1);
      const events: BusEvent[] = [];
      let head = realHead;
      let held = false;
      let cursor = Math.max(after, floor - 1);
      let previous = floor <= this.trimmedBelow ? cursor : Math.min(cursor, after);
      scan: while (filter.length > 0 && events.length < limit && cursor < realHead) {
        const rows = await log.read(cursor, PAGE);
        for (const row of rows) {
          if (row.seq > previous + 1 && this.now() - Date.parse(row.time) < this.holeWaitMs) {
            head = previous;
            held = true;
            floor = Math.min(floor, previous + 1);
            break scan;
          }
          previous = row.seq;
          if (matchesAny(filter, row.type)) {
            events.push(row);
            if (events.length >= limit) {
              break scan;
            }
          }
        }
        const last = rows[rows.length - 1];
        if (last === undefined || rows.length < PAGE) {
          break;
        }
        cursor = last.seq;
      }
      return { events, floor, head, held };
    }, "snapshot", signal);
  }

  subscribe(filter: TopicFilter, options: SubscribeOptions = {}): AsyncIterable<BusEvent | BusGap> {
    const link = options.signal === undefined ? undefined : linkedSignal(options.signal, this.closing.signal);
    const start = options.after === undefined ? this.run(log => log.head(), "autocommit", link?.signal) : Promise.resolve(options.after);
    start.catch(() => undefined);
    return this.iterate(filter, start, link);
  }

  consumer(
    name: string,
    filter: TopicFilter,
    handler: ConsumerHandler,
    options: ConsumerOptions = {},
  ): Promise<ConsumerHandle> {
    const leaseMs = options.leaseMs ?? this.options.leaseMs ?? DEFAULT_LEASE_MS;
    const renewMs = options.renewMs ?? this.options.renewMs ?? DEFAULT_RENEW_MS;
    const store = new StoredConsumerStore(this.run, this.owner, leaseMs);
    return this.track(runConsumer(this, store, name, filter, handler, { ...options, leaseMs, renewMs }));
  }

  async trimTo(floor: number): Promise<void> {
    await this.flush().catch(() => undefined);
    await this.run(async (log) => await log.trimBefore(floor), "write");
    this.trimmedBelow = Math.max(this.trimmedBelow, floor);
  }

  async trim(): Promise<void> {
    await this.flush().catch(() => undefined);
    const maxAgeMs = this.options.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
    const maxEvents = this.options.maxEvents ?? DEFAULT_MAX_EVENTS;
    const batch = this.options.trimBatch ?? TRIM_BATCH;
    const byAge = async (log: IEventLog): Promise<number> => await log.trimByAge(new Date(this.now() - maxAgeMs), batch);
    const byCount = async (log: IEventLog): Promise<number> => await log.trimToCount(maxEvents, batch);
    for (const step of [byAge, byCount]) {
      while (!this.closed) {
        const removed = await this.run(async (log) => {
          const count = await step(log);
          if (count > 0) {
            this.trimmedBelow = Math.max(this.trimmedBelow, await log.floor());
          }
          return count;
        }, "write");
        if (removed < batch) break;
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    }
  }

  async close(): Promise<void> {
    await this.flush().catch((error) => {
      console.warn(`event bus closed with ${this.buffer.length} unflushed events: ${error instanceof Error ? error.message : String(error)}`);
    });
    this.closed = true;
    this.stopCounter();
    this.stopBuffered();
    this.closing.abort();
    this.cancelTrim?.();
    this.cancelTrim = null;
    this.stopWake?.();
    this.stopWake = null;
    this.stopListen?.();
    this.stopListen = null;
    this.stopPoll();
    this.wake();
    await Promise.all([...this.consumers].map(async (handle) => await handle.stop()));
  }

  private async track(pending: Promise<ConsumerHandle>): Promise<ConsumerHandle> {
    const handle = await pending;
    this.consumers.add(handle);
    const stop = handle.stop.bind(handle);
    return {
      name: handle.name,
      gaps: handle.gaps,
      settled: () => handle.settled(),
      stop: async () => {
        this.consumers.delete(handle);
        await stop();
      },
    };
  }

  private wake(): void {
    this.version += 1;
    for (const fn of [...this.changed]) {
      fn();
    }
  }

  private waitChange(seen: number, signal?: AbortSignal, timeoutMs?: number): Promise<void> {
    return new Promise<void>((resolve) => {
      if (this.version !== seen || this.closed || signal?.aborted) {
        resolve();
        return;
      }
      const timer = timeoutMs === undefined ? null : setTimeout(() => done(), timeoutMs);
      const done = (): void => {
        if (timer !== null) clearTimeout(timer);
        this.changed.delete(done);
        signal?.removeEventListener("abort", done);
        resolve();
      };
      this.changed.add(done);
      signal?.addEventListener("abort", done, { once: true });
    });
  }

  private startPoll(): void {
    this.subscribers += 1;
    if (this.pollTimer !== null || this.closed) {
      return;
    }
    this.pollTimer = this.pollInterval();
  }

  private setPollEvery(ms: number): void {
    this.pollEveryMs = ms;
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = this.pollInterval();
    }
  }

  private pollInterval(): ReturnType<typeof setInterval> {
    return setInterval(() => {
      if (this.polling) {
        return;
      }
      this.polling = true;
      this.head().then(
        (head) => {
          this.polling = false;
          if (this.lastHead === null || head !== this.lastHead) {
            this.wake();
          }
          this.lastHead = head;
        },
        () => {
          this.polling = false;
        },
      );
    }, this.pollEveryMs);
  }

  private endPoll(): void {
    this.subscribers -= 1;
    if (this.subscribers <= 0) {
      this.stopPoll();
    }
  }

  private stopPoll(): void {
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.lastHead = null;
  }

  private async *iterate(
    filter: TopicFilter,
    start: Promise<number>,
    link?: LinkedSignal,
  ): AsyncGenerator<BusEvent | BusGap, void, undefined> {
    const signal = link?.signal;
    this.startPoll();
    try {
      let cursor = await start;
      while (!signal?.aborted && !this.closed) {
        const seen = this.version;
        const page = await this.readPage(filter, cursor, PAGE, signal);
        if (signal?.aborted || this.closed) return;
        if (cursor < page.floor - 1) {
          yield { kind: "gap", floor: page.floor, head: page.head };
          cursor = page.head;
          continue;
        }
        for (const next of page.events) {
          cursor = next.seq;
          yield next;
        }
        if (page.events.length >= PAGE) {
          continue;
        }
        cursor = Math.max(cursor, page.head);
        await this.waitChange(seen, signal, page.held ? HOLE_RETRY_MS : undefined);
      }
    } catch (error) {
      if (!signal?.aborted && !this.closed) throw error;
    } finally {
      link?.dispose();
      this.endPoll();
    }
  }
}

class StoredConsumerStore implements ConsumerStore {
  private readonly known = new Set<string>();

  constructor(
    private readonly run: LogRun,
    private readonly owner: string,
    private readonly leaseMs: number,
  ) {}

  async loadOffset(name: string): Promise<number | null> {
    const row = await this.run(async (log) => await log.loadConsumer(name));
    if (row === null) {
      return null;
    }
    this.known.add(name);
    return row.lastSeq;
  }

  async saveOffset(name: string, seq: number): Promise<boolean> {
    if (!this.known.has(name)) {
      await this.run(async (log) => await log.createConsumer(name, seq), "write");
      this.known.add(name);
      return true;
    }
    return await this.run(async (log) => await log.advanceOffset(name, this.owner, seq), "write");
  }

  async acquire(name: string): Promise<boolean> {
    return await this.run(async (log) => await log.tryAcquireLease(name, this.owner, this.leaseMs), "write");
  }

  async renew(name: string): Promise<boolean> {
    return await this.run(async (log) => await log.renewLease(name, this.owner, this.leaseMs), "write");
  }

  async release(name: string): Promise<void> {
    await this.run(async (log) => await log.releaseLease(name, this.owner), "write");
  }

  async appendDeadLetter(letter: DeadLetter): Promise<void> {
    await this.run(async (log) => await log.addDeadLetter(letter), "write");
  }

  async listDeadLetters(consumer?: string): Promise<DeadLetter[]> {
    return await this.run(async (log) => await log.listDeadLetters(consumer));
  }
}

export async function createStoredBus(storage: IStorage, options: StoredBusOptions = {}): Promise<StoredBus> {
  const wake = options.wake ?? (storage.eventWake === undefined ? undefined : storage.eventWake.bind(storage));
  return await StoredBus.open(async (mode) => {
    const read = mode === "write" ? undefined : storage.readOnlyUnit?.("bus", mode);
    return await (read ?? storage.unitOfWork("bus")) as unknown as MikroSessionUnitOfWork;
  }, wake === undefined ? options : { ...options, wake });
}
