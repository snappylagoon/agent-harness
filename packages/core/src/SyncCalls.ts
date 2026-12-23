/**
 * Registry of the synchronous (event-loop blocking) calls that are running now or ran slowly just now.
 * A loop_lag log line reads it to say which sync call blocked the loop. Cheap: one slot for the call
 * that is running and a small ring for the slow ones that finished.
 */
export const SYNC_CALL_SLOW_MS = 100;
const RING_SIZE = 8;

export type SyncCallRecord = { readonly label: string; readonly ms: number; readonly endedAt: number };
export type RunningSyncCall = { readonly label: string; readonly runningMs: number };

let depth = 0;
let runningLabel: string | undefined;
let runningSince = 0;
const ring: (SyncCallRecord | undefined)[] = new Array<SyncCallRecord | undefined>(RING_SIZE).fill(undefined);
let ringNext = 0;

export function syncCall<T>(label: string, run: () => T): T {
  const outer = depth === 0 ? undefined : runningLabel;
  const started = performance.now();
  if (depth === 0) {
    runningLabel = label;
    runningSince = started;
  }
  depth += 1;
  try {
    return run();
  } finally {
    depth -= 1;
    const ended = performance.now();
    if (depth === 0) runningLabel = undefined;
    else runningLabel = outer;
    const ms = ended - started;
    if (ms >= SYNC_CALL_SLOW_MS) {
      ring[ringNext] = { label, ms: Math.round(ms), endedAt: ended };
      ringNext = (ringNext + 1) % RING_SIZE;
    }
  }
}

export function runningSyncCall(): RunningSyncCall | undefined {
  return runningLabel === undefined ? undefined : { label: runningLabel, runningMs: Math.round(performance.now() - runningSince) };
}

/** Slow sync calls that ended within the last `windowMs`, oldest first. */
export function recentSlowSyncCalls(windowMs: number): SyncCallRecord[] {
  const since = performance.now() - windowMs;
  const out: SyncCallRecord[] = [];
  for (let i = 0; i < RING_SIZE; i += 1) {
    const row = ring[(ringNext + i) % RING_SIZE];
    if (row !== undefined && row.endedAt >= since) out.push(row);
  }
  return out;
}

export function resetSyncCallsForTests(): void {
  depth = 0;
  runningLabel = undefined;
  ring.fill(undefined);
  ringNext = 0;
}
