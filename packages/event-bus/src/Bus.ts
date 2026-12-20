import type { BusEvent, BusGap, NewEvent } from "./Envelope";
import type { TopicFilter } from "./Topic";

export type UnitOfWork = object;

export type AfterCommitHook = { afterCommit(fn: () => void): void };

export function afterCommitOf(within: UnitOfWork | undefined): AfterCommitHook["afterCommit"] | undefined {
  if (within && typeof (within as Partial<AfterCommitHook>).afterCommit === "function") {
    return (within as AfterCommitHook).afterCommit.bind(within);
  }
  return undefined;
}

export type SubscribeOptions = {
  after?: number;
  signal?: AbortSignal;
};

export type ReadResult = {
  events: BusEvent[];
  floor: number;
  head: number;
};

export interface Bus {
  publish(event: NewEvent, within?: UnitOfWork): Promise<void>;
  subscribe(filter: TopicFilter, options?: SubscribeOptions): AsyncIterable<BusEvent | BusGap>;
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
  from: number;
  to: number;
};

export type ConsumerHandler = (event: BusEvent) => Promise<void> | void;

export type ConsumerOptions = {
  retryDelaysMs?: number[];
  maxAttempts?: number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
  pageSize?: number;
  startAt?: "head" | "start";
  onGap?: (range: GapRange) => void;
  leaseMs?: number;
  renewMs?: number;
};

export type ConsumerHandle = {
  readonly name: string;
  readonly gaps: readonly GapRange[];
  settled(): Promise<void>;
  stop(): Promise<void>;
};

export type ConsumerFactory = (
  name: string,
  filter: TopicFilter,
  handler: ConsumerHandler,
  options?: ConsumerOptions,
) => Promise<ConsumerHandle>;
