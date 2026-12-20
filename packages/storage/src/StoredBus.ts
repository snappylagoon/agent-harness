import { newId } from "@agent-harness/core";
/**
 * `StoredBus`: the event bus over the event log tables (`IEventLog`, docs/EVENT_BUS.md). It is dialect neutral: it knows
 * the log port and a way to open a unit, nothing of the ORM.
 *
 * - `publish(event, within)` appends in the transaction of `within` (it never commits it) and wakes the local readers
 *   after that transaction commits; without `within` it appends on a unit of its own, commits, and wakes at once.
 * - Readers hold only a cursor. They are woken by in-process publishes and by one shared `head()` poll (`pollMs`) that
 *   notices another process publishing to the same store.
 * - Retention (age and count) is applied at start and every hour.
 * - A durable consumer keeps its offset in `event_consumers` under a lease, so one process of several runs it.
 */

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

/** A unit that has the event log: what `StoredBus` needs of a database unit. `MikroSessionUnitOfWork` is one. */
export type EventUnit = {
  readonly eventLog: IEventLog;
  /** True while statements of the unit are not yet committed (a shared unit may hold the work of another flow). */
  readonly pending?: boolean;
  /** Atomic committed-log operation, serialized with caller-owned transactions. */
  withEventLog?<T>(work: (log: IEventLog) => Promise<T>, signal?: AbortSignal): Promise<T>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
};

export type StoredBusOptions = {
  /** Keep events this long (ms). Default 7 days. */
  maxAgeMs?: number;
  /** Keep at most this many events. Default 100000. */
  maxEvents?: number;
  /** How often a reader checks the head for a publish of another process (ms). Default 1000. */
  pollMs?: number;
  /**
   * A wake-up source of other processes' appends (`IStorage.eventWake`: PostgreSQL LISTEN/NOTIFY). While it listens the head
   * poll is only a safety net, every `max(pollMs, 15 s)`; when it cannot start the poll stays at `pollMs`.
   */
  wake?: (onWake: () => void, onState?: (listening: boolean) => void) => Promise<() => void>;
  /** How often the retention runs (ms). Default one hour. */
  trimEveryMs?: number;
  /** The most rows one retention transaction deletes (default 500). */
  trimBatch?: number;
  /** Injectable timer for the retention: returns the function that cancels it. */
  schedule?: (fn: () => void, ms: number) => () => void;
  now?: () => number;
  /**
   * How long a gap in the seq numbers holds a reader back (ms). A lower seq can commit after a higher one (PostgreSQL);
   * once the event after the gap is older than this, the gap is a rolled-back seq and readers pass it. Default 3000.
   */
  holeWaitMs?: number;
  /** Consumer lease (ms) and renewal period; defaults 30 s and 10 s. A consumer's own options win. */
  leaseMs?: number;
  renewMs?: number;
  /** This bus's lease owner id. Default a random id. */
  owner?: string;
};

const DEFAULT_MAX_AGE_MS = 7 * 24 * 3_600_000;
const DEFAULT_MAX_EVENTS = 100_000;
const DEFAULT_POLL_MS = 1000;
/** The head poll while a wake-up listener is healthy. */
const LISTENING_POLL_MS = 15_000;
const DEFAULT_TRIM_EVERY_MS = 3_600_000;
/** The most rows one retention transaction deletes. */
const TRIM_BATCH = 500;
const DEFAULT_LEASE_MS = 30_000;
const DEFAULT_RENEW_MS = 10_000;
const PAGE = 200;
/** A seq gap younger than this may still be filled by a transaction that commits late. */
export const HOLE_WAIT_MS = 3000;
/** A reader held back by a gap reads again after this long when nothing wakes it. */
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
  private lastHead: number | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private polling = false;
  private cancelTrim: (() => void) | null = null;
  private stopWake: (() => void) | null = null;
  private stopListen: (() => void) | null = null;
  private closed = false;
  /** The highest floor this bus made by a trim (`trim`, `trimTo`): a floor at or below it is a trim, not a commit still to come. */
  private trimmedBelow = 0;
  private readonly closing = new AbortController();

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
  }

  /** Opens the bus: applies the retention once and schedules it every `trimEveryMs`. */
  static async open(openUnit: (mode: LogMode) => Promise<EventUnit>, options: StoredBusOptions = {}): Promise<StoredBus> {
    const bus = new StoredBus(openUnit, options);
    // a repository commit of events (any unit of this process) wakes the readers without waiting for the head poll
    bus.stopWake = onEventsCommitted(() => bus.wake());
    if (options.wake !== undefined) {
      try {
        // a wake re-reads like any other (the hole wait of the readers is untouched)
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

  /** One committed operation; the transaction owner prevents shared-unit reads from seeing staged rows. */
  private readonly run: LogRun = async (body, mode = "snapshot", signal) => {
    const stop = mode === "write" ? signal : signal === undefined ? this.closing.signal : AbortSignal.any([signal, this.closing.signal]);
    stop?.throwIfAborted();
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
    await this.run(async (own) => await own.append(append), "write");
    this.wake();
  }

  async head(): Promise<number> {
    return await this.run(async (log) => await log.head(), "autocommit");
  }

  async read(filter: TopicFilter, after: number, limit: number): Promise<ReadResult> {
    const { held: _held, ...result } = await this.readPage(filter, after, limit);
    return result;
  }

  /**
   * A page of the filter. `held` is true when a seq gap younger than `holeWaitMs` stopped the read: the events returned
   * and `head` stop before the gap, so no cursor passes a seq that may still commit.
   */
  private async readPage(
    filter: TopicFilter,
    after: number,
    limit: number,
    signal?: AbortSignal,
  ): Promise<ReadResult & { held: boolean }> {
    return await this.run(async (log) => {
      // head first: a row appended while reading is then never covered by the head returned
      const realHead = await log.head();
      // never above the head read first: an empty log derives its floor from the sequence, which an insert in flight has already moved
      let floor = Math.min(await log.floor(), realHead + 1);
      const events: BusEvent[] = [];
      let head = realHead;
      let held = false;
      let cursor = Math.max(after, floor - 1);
      // The floor is the lowest row there is: the seqs below it are a trim or a commit still to come. Only a trim of this bus is
      // known, so otherwise the first row is checked against `after` like any other (a young one holds the read).
      let previous = floor <= this.trimmedBelow ? cursor : Math.min(cursor, after);
      scan: while (filter.length > 0 && events.length < limit && cursor < realHead) {
        const rows = await log.read(cursor, PAGE);
        for (const row of rows) {
          if (row.seq > previous + 1 && this.now() - Date.parse(row.time) < this.holeWaitMs) {
            head = previous;
            held = true;
            floor = Math.min(floor, previous + 1); // a held read reports no gap: nothing below the hole is known to be lost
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
    // The start is fixed now, not at the first next(), so "live only" means from this call.
    const start = options.after === undefined ? this.run(log => log.head(), "autocommit", options.signal) : Promise.resolve(options.after);
    start.catch(() => undefined);
    return this.iterate(filter, start, options.signal);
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

  /** Test hook of the contract harness: drops every event with seq below `floor`, so the floor becomes `floor`. */
  async trimTo(floor: number): Promise<void> {
    await this.run(async (log) => await log.trimBefore(floor), "write");
    this.trimmedBelow = Math.max(this.trimmedBelow, floor);
  }

  /**
   * Applies the retention (age, then count) in short transactions of at most `TRIM_BATCH` rows, each its own unit with the
   * event loop and the connection given back in between: a large backlog never holds the lease for one long delete.
   */
  async trim(): Promise<void> {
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

  /** Stops the poller, the retention timer and the consumers (their leases are released); open iterators end. */
  async close(): Promise<void> {
    this.closed = true;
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

  /** Changes the head poll period (a healthy listener slows it down, a lost one restores it). */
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
    signal?: AbortSignal,
  ): AsyncGenerator<BusEvent | BusGap, void, undefined> {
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
      this.endPoll();
    }
  }
}

/** The consumer offsets and dead letters in the log's tables, under the lease of one owner. */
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
      // the first save of a new consumer creates its row (a concurrent creation keeps the stored offset)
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

/** A `StoredBus` over a storage's event log (each operation takes the storage's unit of work). */
export async function createStoredBus(storage: IStorage, options: StoredBusOptions = {}): Promise<StoredBus> {
  const wake = options.wake ?? (storage.eventWake === undefined ? undefined : storage.eventWake.bind(storage));
  return await StoredBus.open(async (mode) => {
    const read = mode === "write" ? undefined : storage.readOnlyUnit?.("bus", mode);
    return await (read ?? storage.unitOfWork("bus")) as unknown as MikroSessionUnitOfWork;
  }, wake === undefined ? options : { ...options, wake });
}
