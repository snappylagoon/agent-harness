import { newEventId } from "./EventId";
import type {
  Bus,
  ConsumerHandle,
  ConsumerHandler,
  ConsumerOptions,
  DeadLetter,
  GapRange,
} from "./Bus";
import type { BusEvent } from "./Envelope";
import { abortableSleep } from "./Sleep";
import type { TopicFilter } from "./Topic";

/** Where a durable consumer keeps its offset and its dead letters. E1 supplies a table-backed one. */
export interface ConsumerStore {
  /** The last handled seq, or null for a consumer never seen. */
  loadOffset(name: string): Promise<number | null>;
  /** Resolves false when the consumer's lease went to another owner: the offset was not saved and delivery must stop. */
  saveOffset(name: string, seq: number): Promise<void | boolean>;
  /** A store with a lease (E1's table store) offers these three: the consumer delivers only while it holds the lease. */
  acquire?(name: string): Promise<boolean>;
  /** False when the lease is lost. */
  renew?(name: string): Promise<boolean>;
  release?(name: string): Promise<void>;
  appendDeadLetter(letter: DeadLetter): Promise<void>;
  listDeadLetters(consumer?: string): Promise<DeadLetter[]>;
}

export class MemoryConsumerStore implements ConsumerStore {
  private readonly offsets = new Map<string, number>();
  private readonly letters: DeadLetter[] = [];

  async loadOffset(name: string): Promise<number | null> {
    return this.offsets.get(name) ?? null;
  }

  async saveOffset(name: string, seq: number): Promise<void> {
    this.offsets.set(name, seq);
  }

  async appendDeadLetter(letter: DeadLetter): Promise<void> {
    this.letters.push(letter);
  }

  async listDeadLetters(consumer?: string): Promise<DeadLetter[]> {
    return this.letters.filter((letter) => consumer === undefined || letter.consumer === consumer);
  }
}

const DEFAULT_RETRY_DELAYS_MS = [50, 250, 1000, 5000];
const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_PAGE_SIZE = 100;
const DEFAULT_RENEW_MS = 10_000;

/**
 * Runs a durable consumer: reads pages of the filter from the stored offset, calls the handler once per event in seq
 * order and saves the offset after it returns. A failing handler is retried with backoff up to `maxAttempts`, then the
 * event is written as a dead letter and the consumer moves on. Delivery is at least once (a crash between the handler
 * and the save repeats that event). A page that ends before the head advances the offset to the head, so events the
 * filter skips are not scanned again. A cursor older than the floor continues from the floor and reports the range.
 * The returned promise resolves once the starting offset is known, so events published after it are never missed.
 */
export async function runConsumer(
  bus: Bus,
  store: ConsumerStore,
  name: string,
  filter: TopicFilter,
  handler: ConsumerHandler,
  options: ConsumerOptions = {},
): Promise<ConsumerHandle> {
  const delays = options.retryDelaysMs && options.retryDelaysMs.length > 0 ? options.retryDelaysMs : DEFAULT_RETRY_DELAYS_MS;
  const maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
  const sleep = options.sleep ?? abortableSleep;
  const now = options.now ?? Date.now;
  const pageSize = Math.max(1, options.pageSize ?? DEFAULT_PAGE_SIZE);
  const abort = new AbortController();
  const { signal } = abort;
  const gaps: GapRange[] = [];
  const waiters: { target: number; resolve: () => void }[] = [];

  const leased = store.acquire !== undefined;
  const renewMs = Math.max(1, options.renewMs ?? DEFAULT_RENEW_MS);
  let held = !leased;
  // wakes the wait for the next event when the lease is lost
  let interrupt: (() => void) | null = null;

  const stored = await store.loadOffset(name);
  let offset = stored ?? (options.startAt === "start" ? 0 : await bus.head());
  if (stored === null) {
    await store.saveOffset(name, offset);
  }

  const loseLease = (): void => {
    held = false;
    interrupt?.();
  };

  // Returns false when the lease was lost: the offset was not saved.
  const advance = async (seq: number): Promise<boolean> => {
    offset = seq;
    if ((await store.saveOffset(name, seq)) === false) {
      loseLease();
      return false;
    }
    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      const waiter = waiters[i];
      if (waiter && waiter.target <= seq) {
        waiter.resolve();
        waiters.splice(i, 1);
      }
    }
    return true;
  };

  // Returns false when stopped before the event was settled, or the lease was lost on the way.
  const deliver = async (event: BusEvent): Promise<boolean> => {
    let lastError = "";
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        await handler(event);
        return true;
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
      }
      if (attempt < maxAttempts) {
        await sleep((delays[Math.min(attempt - 1, delays.length - 1)] ?? 0), signal);
        if (signal.aborted || !held) {
          return false;
        }
      }
    }
    if (!held) {
      return false;
    }
    await store.appendDeadLetter({
      id: newEventId(),
      consumer: name,
      seq: event.seq,
      error: lastError,
      attempts: maxAttempts,
      failedAt: new Date(now()).toISOString(),
    });
    return true;
  };

  // Resolves at the next matching event after the offset (or at once when one is already there), on stop, or when the lease is lost.
  const waitForMore = async (): Promise<void> => {
    if (signal.aborted) {
      return;
    }
    const wait = new AbortController();
    const onStop = (): void => wait.abort();
    signal.addEventListener("abort", onStop, { once: true });
    interrupt = onStop;
    const iterator = bus.subscribe(filter, { after: offset, signal: wait.signal })[Symbol.asyncIterator]();
    try {
      await iterator.next();
    } finally {
      interrupt = null;
      signal.removeEventListener("abort", onStop);
      await iterator.return?.();
    }
  };

  // Retries the lease every `renewMs` until it is won (the holder died or let go), then continues from the stored offset.
  const acquireLease = async (): Promise<void> => {
    while (!signal.aborted) {
      try {
        if (await store.acquire?.(name)) {
          held = true;
          offset = (await store.loadOffset(name)) ?? offset;
          return;
        }
      } catch {
        // the store is unreachable: try again
      }
      await sleep(renewMs, signal);
    }
  };

  let renewing = false;
  const renewTimer = leased
    ? setInterval(() => {
        if (!held || renewing) {
          return;
        }
        renewing = true;
        store.renew?.(name).then(
          (ok) => {
            renewing = false;
            if (!ok) {
              loseLease();
            }
          },
          () => {
            renewing = false;
          },
        );
      }, renewMs)
    : null;

  const run = async (): Promise<void> => {
    while (!signal.aborted) {
      try {
        if (!held) {
          await acquireLease();
          continue;
        }
        const page = await bus.read(filter, offset, pageSize);
        if (offset < page.floor - 1) {
          const range = { from: offset + 1, to: page.floor - 1 };
          gaps.push(range);
          options.onGap?.(range);
          if (!(await advance(page.floor - 1))) {
            continue;
          }
        }
        let stopped = false;
        for (const event of page.events) {
          if (signal.aborted) {
            return;
          }
          if (!held || !(await deliver(event)) || !(await advance(event.seq))) {
            stopped = true;
            break;
          }
        }
        if (stopped) {
          continue;
        }
        if (page.events.length < pageSize) {
          if (offset < page.head && !(await advance(page.head))) {
            continue;
          }
          await waitForMore();
        }
      } catch {
        if (signal.aborted) {
          return;
        }
        await sleep(delays[0] ?? 0, signal);
      }
    }
  };

  const loop = run();

  return {
    name,
    gaps,
    async settled(): Promise<void> {
      const head = await bus.head();
      if (offset >= head || signal.aborted) {
        return;
      }
      await new Promise<void>((resolve) => waiters.push({ target: head, resolve }));
    },
    async stop(): Promise<void> {
      abort.abort();
      if (renewTimer !== null) {
        clearInterval(renewTimer);
      }
      for (const waiter of waiters.splice(0)) {
        waiter.resolve();
      }
      await loop;
      if (leased && held) {
        held = false;
        await store.release?.(name).catch(() => undefined);
      }
    },
  };
}
