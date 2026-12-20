import { MemoryBus, isBusGap } from "@agent-harness/event-bus";
import type { BusEvent, BusGap, Retention, TopicFilter } from "@agent-harness/event-bus";
import { AgentError, CLIENT_ERROR_CODES, WireErrorCode } from "@agent-harness/client-sdk";
import { fail } from "@agent-harness/client-sdk/testing";
import type { RawNotification } from "@agent-harness/client-sdk";


export type DemoFaultSet = {
  drop?: (event: BusEvent) => boolean;
  delay?: (event: BusEvent) => number;
  duplicate?: (event: BusEvent) => boolean;
  reorder?: (event: BusEvent) => boolean;
};

export type DemoFaultHandle = {
  set(faults: DemoFaultSet): void;
  clear(): void;
  dropConnections(): void;
  failFollowAfter(lines: number): void;
};

export type DemoBus = {
  readonly bus: MemoryBus;
  readonly faults: DemoFaultHandle;
  publish(type: string, subject: string | null, data: Record<string, unknown>): void;
  watch(filter: TopicFilter, after: string | undefined, signal: AbortSignal | undefined, map: (event: BusEvent) => Record<string, unknown> | null): AsyncIterable<RawNotification>;
  takeFollowFailure(): number | null;
};

export const dropped = (): AgentError => new AgentError({ code: CLIENT_ERROR_CODES.network, message: "the demo connection was dropped" });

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
      const bad = after !== undefined && !/^\d+$/.test(after);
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
