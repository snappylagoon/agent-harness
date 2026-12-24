/** Names of the owner counters on the `memory` host-log line. Each owner registers a cheap getter. */
export const CounterName = {
  FeedChannels: "feedChannels",
  FeedBufferedLines: "feedBufferedLines",
  TraceBufferedBytes: "traceBufferedBytes",
  TraceOpenWriters: "traceOpenWriters",
  GitQueueDepth: "gitQueueDepth",
  ForgeQueueDepth: "forgeQueueDepth",
  BusSubscribers: "busSubscribers",
  HostEventsBuffered: "hostEventsBuffered",
  LeaseAcquisitions: "leaseAcquisitions",
  BusBuffered: "busBuffered",
  ForgeCacheHits: "forgeCacheHits",
  ForgeCacheMisses: "forgeCacheMisses",
} as const;
export type CounterName = (typeof CounterName)[keyof typeof CounterName];

const getters = new Map<string, Set<() => number>>();

/** Registers a getter under a name. Several getters under one name are summed. Returns the unregister function. */
export function registerCounter(name: string, getter: () => number): () => void {
  let set = getters.get(name);
  if (set === undefined) {
    set = new Set();
    getters.set(name, set);
  }
  set.add(getter);
  return () => {
    const current = getters.get(name);
    current?.delete(getter);
    if (current?.size === 0) getters.delete(name);
  };
}

/** Reads every counter. Never throws: a getter that throws or returns a non-finite number is skipped. */
export function readCounters(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [name, set] of getters) {
    let sum = 0;
    let seen = false;
    for (const getter of set) {
      try {
        const value = getter();
        if (Number.isFinite(value)) {
          sum += value;
          seen = true;
        }
      } catch {
      }
    }
    if (seen) out[name] = sum;
  }
  return out;
}

export function resetCountersForTests(): void {
  getters.clear();
}
