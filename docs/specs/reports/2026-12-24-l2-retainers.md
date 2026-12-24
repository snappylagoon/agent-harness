# l2 retainers: the turn feed and the trace writer are capped

Status: Built for the sessions part (step l2, subtask l2-sessions, 2026-12-24). The host part (bounded `hostEvents` buffer, per-call `AbortSignal.any`, release on session close) is the l2-host subtask and is not described here. Not measured on a soak: only the counter test below ran.

Plan: [host scale and stress plan](../2026-12-23-host-scale-and-stress-plan.md), step l2. Baseline: [host scale baseline](2026-12-23-host-scale-baseline.md), the memory counters of soak1.

## What changed

- `MemoryTurnFeed` (`packages/sessions/src/Feed.ts`): a line keeps the published event by reference (no `jsonCopy` per event). Defaults: `maxEvents` 2000 per channel (was 10000; the oldest line drops and `trimmed` is set), `keepFinished` 32 (was 256), new `maxChannels` 256 and `maxTotalLines` 20000. Over a cap the feed evicts finished channels first, then the oldest unfinished channel that has no reader. A turn that crashes and never calls `end()` is therefore evicted.
- `TraceWriter` (`packages/sessions/src/Trace.ts`): each buffered line carries the seq of its event, so dropping and flushing never `JSON.parse` a line. The flush timer stops when the buffer is empty; after 300 s (`idleSeconds`) without a write the writer leaves the open-writer set (`traceOpenWriters`) and a later write puts it back. No edit to `TurnExecute.ts` or `TurnEvents.ts` was needed.

## Counters before and after

| Counter | Before: soak1 (29 min) | After: 10x load test |
|---|---|---|
| `feedChannels` | 28, 56, 79, 92 (never released) | 32 at 1x, 2x and 10x of finished turns; 200 for 3200 turns that never end (cap 256) |
| `feedBufferedLines` | 1804, 5575, 7327, 8346 | 3200 at 1x, 2x and 10x of finished turns; 20000 for unfinished turns (cap 20000) |

The load test used the default caps and 100 events per turn: 320, 640 and 3200 finished turns (the 1x run already passes `keepFinished`), and 3200 turns without `end()`. The numbers are the values of `readCounters()` after each run. The 2x and 10x values equal the 1x value: the counters are flat under load.

## Evidence

The heap slope of the soaks was not calibrated: soak1 gave -119.6 MB/h and soak2 gave +136.6 MB/h, with opposite signs. So the heap slope is not evidence for this step. The evidence is the flat counter test at 10x load (`tests/sessions/Feed.test.ts`, "the memory feed stays bounded") and the writer tests in `tests/sessions/TraceWriter.test.ts` (no `JSON.parse` in 10000 writes with forced drops, timers cleared, `traceOpenWriters` back to its start value).
