import type { BusEvent, BusGap, NewEvent } from "./Envelope";
import type { TopicFilter } from "./Topic";

/**
 * Opaque handle of a unit of work (a database transaction). Defined here so the package has no dependency on storage.
 * A bus that can tie an append to a commit looks for `afterCommit(fn)` (see `afterCommitOf`); E1's StoredBus appends
 * in the same transaction instead.
 */
export type UnitOfWork = object;

export type AfterCommitHook = { afterCommit(fn: () => void): void };

export function afterCommitOf(within: UnitOfWork | undefined): AfterCommitHook["afterCommit"] | undefined {
  if (within && typeof (within as Partial<AfterCommitHook>).afterCommit === "function") {
    return (within as AfterCommitHook).afterCommit.bind(within);
  }
  return undefined;
}

export type SubscribeOptions = {
  /** Replay events with seq > after, then go live. Omitted: live only, from the current head. */
  after?: number;
  /** Aborting ends the iterator cleanly. */
  signal?: AbortSignal;
};

export type ReadResult = {
  events: BusEvent[];
  /** The lowest seq a reader can still get. A cursor `after < floor - 1` has lost events (a gap). */
  floor: number;
  /** The highest seq stored (0 when nothing was ever published). */
  head: number;
};

export interface Bus {
  /** Inside a unit of work the event is appended in the same transaction. */
  publish(event: NewEvent, within?: UnitOfWork): Promise<void>;
  /** Yields a `BusGap` first when `after` is older than the floor, then matching events in seq order, then live ones. */
  subscribe(filter: TopicFilter, options?: SubscribeOptions): AsyncIterable<BusEvent | BusGap>;
  /** A page of matching events with seq > after, at most `limit`, in seq order. Never fails on a gap: it starts at the floor. */
  read(filter: TopicFilter, after: number, limit: number): Promise<ReadResult>;
  head(): Promise<number>;
}

export type DeadLetter = {
  id: string;
  consumer: string;
  seq: number;
  error: string;
  attempts: number;
  failedAt: string;
};

export type GapRange = {
  /** First seq lost. */
  from: number;
  /** Last seq lost. */
  to: number;
};

export type ConsumerHandler = (event: BusEvent) => Promise<void> | void;

export type ConsumerOptions = {
  /** Wait before attempt n+1, indexed by n-1; the last entry repeats. Default [50, 250, 1000, 5000]. */
  retryDelaysMs?: number[];
  /** Attempts before the event is parked as a dead letter. Default 5. */
  maxAttempts?: number;
  /** Injectable for tests. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
  /** Events read per page. Default 100. */
  pageSize?: number;
  /** Where a consumer with no stored offset starts: the new events only ("head", default) or the whole log ("start"). */
  startAt?: "head" | "start";
  /** Called when the consumer's offset is older than the floor; it continues from the floor. */
  onGap?: (range: GapRange) => void;
  /** A store with a lease: how long a lease lasts (the store reads it; default 30 s) and how often the holder renews it and a waiting consumer retries (default 10 s). */
  leaseMs?: number;
  renewMs?: number;
};

export type ConsumerHandle = {
  readonly name: string;
  /** Ranges lost to retention while this consumer was away or slow. */
  readonly gaps: readonly GapRange[];
  /** Resolves when the stored offset has reached the head as it was when called. */
  settled(): Promise<void>;
  stop(): Promise<void>;
};

/** What `consumer(name, filter, handler, options)` of a bus returns and takes. */
export type ConsumerFactory = (
  name: string,
  filter: TopicFilter,
  handler: ConsumerHandler,
  options?: ConsumerOptions,
) => Promise<ConsumerHandle>;
