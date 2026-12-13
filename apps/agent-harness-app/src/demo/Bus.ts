import { MemoryBus, isBusGap } from "@agent-harness/event-bus";
import type { BusEvent, BusGap, Retention, TopicFilter } from "@agent-harness/event-bus";
import { AgentError, CLIENT_ERROR_CODES, WireErrorCode } from "@agent-harness/client-sdk";
import { fail } from "@agent-harness/client-sdk/testing";
import type { RawNotification } from "@agent-harness/client-sdk";

// The demo's event bus: one `MemoryBus` per demo backend, the same log the host keeps (docs/EVENT_BUS.md). The demo publishes the catalogue
// events from its mutation points, and `events.subscribe`, `events.read` and every watch are views over this log with the real `seq` as the
// cursor, `after` and the gap marker. The faults act on delivery only (the log stays true), so an app's resume and refetch paths can be tested.

/** What a test injects. Each predicate sees the event about to be delivered to a subscriber. */
export type DemoFaultSet = {
  drop?: (event: BusEvent) => boolean;
  /** Milliseconds to wait before the event is delivered. */
  delay?: (event: BusEvent) => number;
  duplicate?: (event: BusEvent) => boolean;
  /**
   * Reorder within a subject, a demo-level fault (the bus has no such fault): the first event for which this is true is held, and delivered
   * after the next event of the same subject. An event held when the stream ends is never delivered.
   */
  reorder?: (event: BusEvent) => boolean;
};

export type DemoFaultHandle = {
  /** Replace the injected faults. */
  set(faults: DemoFaultSet): void;
  clear(): void;
  /** Ends every open `events.subscribe`, `sessions.watch`, `approvals.watch`, `jobs.watch` and `ui.watch` stream with a transport error. */
  dropConnections(): void;
  /** The next `turns.follow` fails with a transport error after it delivered this many lines (once). */
  failFollowAfter(lines: number): void;
};

export type DemoBus = {
  readonly bus: MemoryBus;
  readonly faults: DemoFaultHandle;
  /** Publish an event of the host: ids and small state only. */
  publish(type: string, subject: string | null, data: Record<string, unknown>): void;
  /**
   * A subscription as notifications: the cursor of each is the event's `seq`, `after` is a seq as a string, a gap marker comes first when
   * `after` is older than the log keeps. `map` turns an event into what the watch sends (null skips it).
   */
  watch(filter: TopicFilter, after: string | undefined, signal: AbortSignal | undefined, map: (event: BusEvent) => Record<string, unknown> | null): AsyncIterable<RawNotification>;
  /** For `turns.follow`: the number of lines to deliver before failing, once, or null. */
  takeFollowFailure(): number | null;
};

/** The transport error a dropped connection ends a stream with. */
export const dropped = (): AgentError => new AgentError({ code: CLIENT_ERROR_CODES.network, message: "the demo connection was dropped" });

/** Holds one event per subject until the next event of the same subject has gone out. */
async function* reordered(source: AsyncIterable<BusEvent | BusGap>, reorder: () => DemoFaultSet["reorder"]): AsyncGenerator<BusEvent | BusGap> {
  const held = new Map<string | null, BusEvent>();
  for await (const item of source) {
    if (isBusGap(item)) {
      yield item;
      continue;
    }
    const event = item;
    const waiting = held.get(event.subject);
    if (waiting !== undefined) {
      held.delete(event.subject);
      yield event;
      yield waiting;
      continue;
    }
    if (reorder()?.(event) === true) {
      held.set(event.subject, event);
      continue;
    }
    yield event;
  }
}

export function createDemoBus(now: () => number, retention: Retention | undefined): DemoBus {
  let set: DemoFaultSet = {};
  let followFailure: number | null = null;
  const connections = new Set<AbortController>();
  const dropping = new WeakSet<AbortController>();
  const bus = new MemoryBus({ now, ...(retention === undefined ? {} : { retention }) });
  const apply = (): void => {
    bus.faults = {
      ...(set.drop === undefined ? {} : { drop: set.drop }),
      ...(set.delay === undefined ? {} : { delay: set.delay }),
      ...(set.duplicate === undefined ? {} : { duplicate: set.duplicate }),
    };
  };
  return {
    bus,
    faults: {
      set: (faults) => {
        set = faults;
        apply();
      },
      clear: () => {
        set = {};
        followFailure = null;
        apply();
      },
      dropConnections: () => {
        for (const connection of [...connections]) {
          dropping.add(connection);
          connection.abort();
        }
      },
      failFollowAfter: (lines) => {
        followFailure = lines;
      },
    },
    publish: (type, subject, data) => {
      void bus.publish({ type, source: "host", subject, data });
    },
    takeFollowFailure: () => {
      const lines = followFailure;
      followFailure = null;
      return lines;
    },
    watch: (filter, after, signal, map) => {
      // a bad cursor fails the first read, so the client sees it as an error of the stream
      const bad = after !== undefined && !/^\d+$/.test(after);
      // the start is fixed now, so "live only" means from this call, not from the first read
      const connection = new AbortController();
      connections.add(connection);
      const stop = (): void => connection.abort();
      signal?.addEventListener("abort", stop, { once: true });
      const source = bus.subscribe(filter, { ...(after === undefined || bad ? {} : { after: Number(after) }), signal: connection.signal });
      return (async function* watch() {
        try {
          if (bad) {
            throw fail(WireErrorCode.InvalidCursor, "the cursor is not one this stream gave");
          }
          for await (const item of reordered(source, () => set.reorder)) {
            if (isBusGap(item)) {
              yield { cursor: String(item.head), event: { kind: "gap", floor: item.floor, head: item.head } };
              continue;
            }
            const event = item;
            const mapped = map(event);
            if (mapped !== null) {
              yield { cursor: String(event.seq), event: mapped };
            }
          }
          if (dropping.has(connection) && signal?.aborted !== true) {
            throw dropped();
          }
        } finally {
          signal?.removeEventListener("abort", stop);
          connections.delete(connection);
          connection.abort();
        }
      })();
    },
  };
}
