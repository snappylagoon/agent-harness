
import type { BusEvent } from "@agent-harness/event-bus";

export type EventAppend = Omit<BusEvent, "seq">;

export type EventConsumerRecord = {
  name: string;
  lastSeq: number;
  owner: string | null;
  leaseUntil: Date | null;
  updatedAt: Date;
};

export type EventDeadLetterRecord = {
  id: string;
  consumer: string;
  seq: number;
  error: string;
  attempts: number;
  failedAt: string;
};

export interface IEventLog {
  append(event: EventAppend): Promise<BusEvent>;
  get(id: string): Promise<BusEvent | null>;
  read(after: number, limit: number, types?: readonly string[]): Promise<BusEvent[]>;
  head(): Promise<number>;
  floor(): Promise<number>;
  trimBefore(seq: number): Promise<number>;
  trimByAge(cutoff: Date, batch?: number): Promise<number>;
  trimToCount(max: number, batch?: number): Promise<number>;

  loadConsumer(name: string): Promise<EventConsumerRecord | null>;
  createConsumer(name: string, lastSeq: number): Promise<EventConsumerRecord>;
  tryAcquireLease(name: string, owner: string, leaseMs: number): Promise<boolean>;
  renewLease(name: string, owner: string, leaseMs: number): Promise<boolean>;
  releaseLease(name: string, owner: string): Promise<boolean>;
  advanceOffset(name: string, owner: string, seq: number): Promise<boolean>;

  addDeadLetter(letter: EventDeadLetterRecord): Promise<void>;
  listDeadLetters(consumer?: string): Promise<EventDeadLetterRecord[]>;
}
