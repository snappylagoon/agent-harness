/** DB-free projection consumer. C's fixed private transport owns native role and deployment authentication. */
import { isDeepStrictEqual } from "node:util";
import { withTimeout } from "@agent-harness/core/Async";
import { SELF_EDIT_DISCOVERY_PAGE_SIZE, selfEditDiscoveryPageSchema, selfEditDiscoveryEventSchema } from "@agent-harness/core";
import type { SelfEditDiscoveryHint, SelfEditDiscoveryPage } from "@agent-harness/core";
import { isBusGap } from "@agent-harness/event-bus";

export const SelfEditDriverDiscoveryState = { Scanning: "scanning", Live: "live", Failed: "failed", Closed: "closed" } as const;
export type SelfEditDriverDiscoveryState = (typeof SelfEditDriverDiscoveryState)[keyof typeof SelfEditDriverDiscoveryState];
const Failure = { Unavailable: "driver_discovery_unavailable", Bounds: "driver_discovery_bound", Cursor: "driver_discovery_cursor_invalid",
  Hint: "driver_discovery_hint_conflict", Ended: "driver_discovery_stream_ended", Close: "driver_discovery_close_unconfirmed" } as const;
class Refused extends Error {}
type State = { kind: typeof SelfEditDriverDiscoveryState.Scanning; rescanHead: number | null }
  | { kind: typeof SelfEditDriverDiscoveryState.Live } | { kind: typeof SelfEditDriverDiscoveryState.Failed; error: Error }
  | { kind: typeof SelfEditDriverDiscoveryState.Closed };
export interface SelfEditDriverDiscoveryPorts {
  /** Fixed registered scope only: no caller, tenant, deployment or session selector. Last raw row determines nextJobId. */
  scan(input: { afterJobId: string | null; limit: number; signal: AbortSignal }): Promise<unknown>;
  /** Existing StoredBus projection/replay/gap transport; abort must close the subscription. */
  subscribe(input: { after: number; signal: AbortSignal }): AsyncIterable<unknown>;
  /** Queue an invalidation only. The Driver must reread canonical Runtime state and acquire its real fence before effects. */
  changed(hint: SelfEditDiscoveryHint): void;
  failed(error: Error): void;
  signal?: AbortSignal;
}
export interface SelfEditDriverDiscovery {
  readonly state: SelfEditDriverDiscoveryState;
  readonly cursor: number;
  close(): Promise<void>;
}
/**
 * scanning + pages/replay -> live; live + gap -> scanning; any refusal -> failed; abort/close -> closed.
 * No callback escapes an incomplete startup/rescan. Revision hints are bounded deduplication, not a second job registry.
 */
export async function discoverSelfEditJobs(ports: SelfEditDriverDiscoveryPorts): Promise<SelfEditDriverDiscovery> {
  const stop = new AbortController(), latest = new Map<string, SelfEditDiscoveryHint>(), pending = new Set<string>();
  let state: State = { kind: SelfEditDriverDiscoveryState.Scanning, rescanHead: null }, cursor = 0, rescans = 0;
  let observed = Promise.resolve();
  const current = (): State => state;
  const active = () => !stop.signal.aborted && current().kind !== SelfEditDriverDiscoveryState.Failed && current().kind !== SelfEditDriverDiscoveryState.Closed;
  const closeState = () => { state = { kind: SelfEditDriverDiscoveryState.Closed }; stop.abort(); latest.clear(); pending.clear(); };
  const failure = (error: unknown) => {
    if (!active()) return;
    const screened = error instanceof Refused ? error : new Refused(Failure.Unavailable);
    state = { kind: SelfEditDriverDiscoveryState.Failed, error: screened }; stop.abort(); pending.clear();
    try { ports.failed(screened); } catch { /* The failed state and aborted transport remain authoritative. */ }
  };
  const abort = () => closeState();
  ports.signal?.addEventListener("abort", abort, { once: true });
  if (ports.signal?.aborted) closeState();
  const flush = () => {
    if (current().kind !== SelfEditDriverDiscoveryState.Live) return;
    for (const jobId of [...pending]) {
      if (!active()) break;
      pending.delete(jobId); ports.changed(structuredClone(latest.get(jobId)!));
    }
  };
  const hint = (value: SelfEditDiscoveryHint) => {
    if (!active()) return;
    const previous = latest.get(value.jobId);
    if (previous?.sessionId !== undefined && previous.sessionId !== value.sessionId) throw new Refused(Failure.Hint);
    if (previous && value.revision < previous.revision) return;
    if (previous && value.revision === previous.revision) {
      if (!isDeepStrictEqual(previous, value)) throw new Refused(Failure.Hint);
      return;
    }
    if (previous && value.attempt < previous.attempt) throw new Refused(Failure.Hint);
    if (!previous && latest.size >= 4096) throw new Refused(Failure.Bounds);
    latest.set(value.jobId, structuredClone(value)); pending.add(value.jobId); flush();
  };
  const scanPage = async (afterJobId: string | null): Promise<SelfEditDiscoveryPage> => {
    if (!active()) throw new Refused(Failure.Unavailable);
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(10000)]);
    return selfEditDiscoveryPageSchema.parse(await withTimeout(10, () => ports.scan({ afterJobId, limit: SELF_EDIT_DISCOVERY_PAGE_SIZE, signal }), () => new Refused(Failure.Unavailable)));
  };
  const scan = async (first?: SelfEditDiscoveryPage) => {
    const cursors = new Set<string>(); let after: string | null = null, scanCursor = first?.cursor ?? cursor, page = first ?? await scanPage(null);
    for (let pages = 0; pages < 100; pages++) {
      if (!active()) throw new Refused(Failure.Unavailable);
      if (page.cursor < scanCursor) throw new Refused(Failure.Cursor);
      scanCursor = page.cursor;
      for (const value of page.jobs) hint(value);
      if (page.complete) return;
      if (!page.nextJobId || cursors.has(page.nextJobId)) throw new Refused(Failure.Cursor);
      if (pages === 99) throw new Refused(Failure.Bounds);
      after = page.nextJobId; cursors.add(after); page = await scanPage(after);
    }
    throw new Refused(Failure.Bounds);
  };
  const finishScan = async (first?: SelfEditDiscoveryPage) => {
    await scan(first);
    for (;;) {
      const now = current();
      if (now.kind !== SelfEditDriverDiscoveryState.Scanning) throw now.kind === SelfEditDriverDiscoveryState.Failed ? now.error : new Refused(Failure.Unavailable);
      if (now.rescanHead === null) break;
      if (++rescans > 4) throw new Refused(Failure.Bounds);
      state = { kind: SelfEditDriverDiscoveryState.Scanning, rescanHead: null }; await scan();
    }
    state = { kind: SelfEditDriverDiscoveryState.Live }; flush();
  };
  try {
    const first = await scanPage(null); cursor = first.cursor;
    observed = (async () => {
      for await (const event of ports.subscribe({ after: cursor, signal: stop.signal })) {
        if (!active()) break;
        if (isBusGap(event)) {
          if (!Number.isSafeInteger(event.head) || !Number.isSafeInteger(event.floor) || event.floor < 1 || event.head < event.floor - 1) throw new Refused(Failure.Cursor);
          if (event.head <= cursor) continue;
          cursor = Math.max(cursor, event.head);
          const now = current();
          if (now.kind === SelfEditDriverDiscoveryState.Scanning) { state = { ...now, rescanHead: cursor }; continue; }
          if (++rescans > 4) throw new Refused(Failure.Bounds);
          state = { kind: SelfEditDriverDiscoveryState.Scanning, rescanHead: null }; await finishScan(); continue;
        }
        const value = selfEditDiscoveryEventSchema.parse(event);
        if (value.cursor <= cursor) continue;
        cursor = value.cursor; hint(value.job);
      }
      if (active()) throw new Refused(Failure.Ended);
    })().catch(failure);
    await finishScan(first);
  } catch (error) {
    failure(error); stop.abort();
    await withTimeout(5, () => observed, () => new Refused(Failure.Close));
    ports.signal?.removeEventListener("abort", abort);
    const ending = current();
    throw ending.kind === SelfEditDriverDiscoveryState.Failed ? ending.error : new Refused(Failure.Unavailable);
  }
  return {
    get state() { return current().kind; }, get cursor() { return cursor; },
    async close() {
      closeState(); ports.signal?.removeEventListener("abort", abort);
      try { await withTimeout(5, () => observed, () => new Refused(Failure.Close)); }
      catch { state = { kind: SelfEditDriverDiscoveryState.Failed, error: new Refused(Failure.Close) }; throw new Refused(Failure.Close); }
    },
  };
}
