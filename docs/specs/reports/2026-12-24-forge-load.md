# Forge load: 20 watched pull requests on a fake gh

Status: Built and measured once (step f9, 2026-12-24) on the in-process forge stack with a fake gh. Not measured: a real host with real gh children, and a long soak. The final stage may repeat the run.

Plan: [forge PRs and issues plan](../2026-12-24-forge-pr-and-issues-plan.md), section 7. Method: [STRESS.md](../../STRESS.md), "Forge load check".

## Method

`scripts/stress/ForgeLoad.ts` builds the real `ForgeWatcher` and the real forge admission (`scheduleForge`, class forge) in one process. The gh child is a fake that sleeps 1.5 s and returns a new value on each read. A real gh is never spawned. Two runs of 60 s: N=0 (baseline) and N=20 watches. Loop lag is the drift of a 100 ms interval.

Command: `bun run stress:forge` (log: one line per 10 s, then one result line per run).

## Results (one run, seen output)

| Run | loop_lag_max_ms | loop_lag_p99_ms | queue_depth_max | child_peak | children | events |
|---|---|---|---|---|---|---|
| N=0 | 87.8 | 5.7 | 0 | 0 | 0 | 0 |
| N=20 | 7.2 | 4.1 | 0 | 3 | 80 | 58 |

Last line: `forge load: lag delta max -80.6 ms (budget 1000 ms), ok`.

## Reading

- Loop lag: the N=20 run is far below the budget `loop_lag_max_ms` (1000). It is also below the baseline; the 87.8 ms of the baseline is a one-time start-up drift, so it is noise, not a gain. No lag is added by the watches.
- Children: the peak is 3, which is the watcher limit (`FORGE_WATCH.maxConcurrent`). It is below the forge budget of 4. The forge queue never held a request.
- Events: the first read of a watch does not publish. After it, each read (the fake changes on each read) publishes `forge.pr_changed`: 58 events in 60 s. A real pull request changes much less often.
- Limits of the check: no host, no event bus delivery and no real gh output parsing are in the loop. The cost of parsing a real gh answer is not measured here.

## Acceptance

No loop lag above the budget `loop_lag_max_ms` (1000 ms), child peak at most 4, no `STALE: forge load` line. All three held in this run.
