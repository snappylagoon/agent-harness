/**
 * The event log's storage port (types only): the `events`, `event_consumers` and `event_dead_letters` tables
 * (docs/specs/EVENT_BUS_PLAN.md, section 3.3). `StoredBus` (package `event-bus` users, E1) builds the bus on it.
 */

import type { BusEvent } from "@agent-harness/event-bus";

/** An event before the log gives it a `seq`. */
export type EventAppend = Omit<BusEvent, "seq">;

/** A durable consumer's row: its offset and who may run it now. */
export type EventConsumerRecord = {
  name: string;
  lastSeq: number;
  owner: string | null;
  leaseUntil: Date | null;
  updatedAt: Date;
};

/** An event a consumer gave up on after its attempts. */
export type EventDeadLetterRecord = {
  id: string;
  consumer: string;
  seq: number;
  error: string;
  attempts: number;
  failedAt: string;
};

export interface IEventLog {
  /** Appends in the unit's transaction; returns the stored event with its `seq`. */
  append(event: EventAppend): Promise<BusEvent>;
  /** Exact retained event identity, without scanning or exposing another session's event history. */
  get(id: string): Promise<BusEvent | null>;
  /** Events with seq > `after`, in seq order, at most `limit`; `types` (exact types) is an optional SQL prefilter. */
  read(after: number, limit: number, types?: readonly string[]): Promise<BusEvent[]>;
  /** The highest seq ever given (0 when none); never goes backwards, even when every row was trimmed. */
  head(): Promise<number>;
  /** The lowest seq still held, or `head + 1` when the log is empty (as MemoryBus). */
  floor(): Promise<number>;
  /** Each trim returns how many rows it removed. */
  trimBefore(seq: number): Promise<number>;
  /** `batch` caps the rows one call removes (the oldest first), so a caller can trim in short transactions; none: all of them. */
  trimByAge(cutoff: Date, batch?: number): Promise<number>;
  trimToCount(max: number, batch?: number): Promise<number>;

  loadConsumer(name: string): Promise<EventConsumerRecord | null>;
  /** Creates the row when missing (a concurrent creation is fine) and returns what is stored. */
  createConsumer(name: string, lastSeq: number): Promise<EventConsumerRecord>;
  /** One compare-and-set on the store clock: wins when the lease is free, mine, or expired. */
  tryAcquireLease(name: string, owner: string, leaseMs: number): Promise<boolean>;
  /** Extends the lease only while `owner` still holds it. */
  renewLease(name: string, owner: string, leaseMs: number): Promise<boolean>;
  releaseLease(name: string, owner: string): Promise<boolean>;
  /** One update with `where owner = :owner`: false when the lease went to another. */
  advanceOffset(name: string, owner: string, seq: number): Promise<boolean>;

  addDeadLetter(letter: EventDeadLetterRecord): Promise<void>;
  listDeadLetters(consumer?: string): Promise<EventDeadLetterRecord[]>;
}
