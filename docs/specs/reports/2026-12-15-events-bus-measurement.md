# Events bus measurement (I13, section 10 of the pub/sub gaps plan)

Status: measured 2026-12-15 against commit `bed1315` (integration branch `feature/events-pubsub` after step s9; I10 to I12 were not merged when this ran, so the notification section replicates the emission shape instead of running the service). The numbers are indicative: one laptop, embedded PostgreSQL, one process playing every user. Plan: [2026-12-14-events-pubsub-gaps-plan.md](../2026-12-14-events-pubsub-gaps-plan.md), section 10.

## How it was run

```
bun run bus:measure --backend=libsql      # work/busmeasure/libsql.log, result in work/busmeasure/result.json
bun run bus:measure --backend=postgres    # embedded PostgreSQL started by the tests' provisioner
bun run bus:measure --quick               # small counts (4 users, steps to 50 events/s), for a smoke run
```

`scripts/BusMeasure.ts` uses the real `StoredBus`, `emitEvent` (through `sessions.save`, which appends `session.updated` in the repository's transaction) and the storage factory, on a temporary data directory (a libSQL file, or a database of the embedded server). No network, no credential, never the application data folder. It prints a line per step with elapsed seconds, appends to `work/busmeasure/run.log`, holds a lock, and prints `STALE: <step>` and exits 3 when a section exceeds its 100 s budget or the log does not grow for 2 minutes. When the embedded server does not start within `--pg-start-ms` the backend prints `SKIPPED: postgres` with the reason. Pure helpers (percentile, step line, arguments, verdicts) are in `scripts/busmeasure/Pure.ts`, tested by `tests/scripts/BusMeasure.test.ts`.

Machine: Windows 11, 22 logical processors, bun 1.4.5, libSQL file store (readers poll the head every 50 ms), PostgreSQL embedded in the repository's test setup (`fsync=off`, LISTEN/NOTIFY wake-up, poll as a 1 s safety net), pool of 4 (libSQL) or 12 (PostgreSQL) connections. Nothing stale; both full runs finished (74 s and 90 s). The quick run passed on libSQL and PostgreSQL started and measured too.

## What each section measures

1. **Latency**: 20 subscribers, 60 `session.updated` events 100 ms apart; the time from just before the save to the subscriber receiving the event (so it includes the commit).
2. **Amplification**: 20 users x 5 events/s = 100 events/s for 10 s, 20 subscribers; every subscriber re-reads the session the event names (`sessions.get`, the `changeOf` read of `packages/host/src/methods/Changes.ts`, also the per-subscriber `canSee` read), at once or joined by the app's 200 ms debounce (one re-read per session per window and subscriber; the constant mirrors `busTiming.debounceMs`, the app hook itself is not run). 5 sessions are written in turn.
3. **Throughput**: one log, `bus.publish` at a target rate for 5 s per step, one consumer; lag is send to delivery.
4. **Scaling**: 10 events at 10 events/s, each re-read by 50 and by 200 subscribers; fan-out is the slowest subscriber's lag per event (events paired by arrival order, an approximation).
5. **Notifications**: `notification.created` emitted once per recipient as in `packages/notifications/src/Service.ts`, read by 20 subscribers, of which only the recipient's would pass `mayReceive`.

## Measured values

| Measure | libSQL (poll) | PostgreSQL (NOTIFY) |
|---|---|---|
| 1. Commit-to-delivery, 20 subscribers, 1200 deliveries: p50 / p95 / max (ms) | 23.5 / 37.4 / 58.4 | 36.8 / 67.4 / 115.7 |
| 2. Re-reads per event per subscriber, no debounce | 1.000 (20000 reads) | 1.000 (20000 reads) |
| 2. Same with 200 ms debounce | 0.136 (2710 reads) | 0.222 (4446 reads) |
| 2. Bytes per event per subscriber (session row as JSON), no debounce / debounce | 500 / 68 | 500 / 111 |
| 2. Re-read time p95, no debounce / debounce (ms) | 151.5 / 2.7 | 304.1 / 73.7 |
| 2. Lag from commit to end of re-read p95, no debounce / debounce (ms) | 249 / 413 | 824 / 394 |
| 3. Sustained delivered events/s at target 50 / 100 / 200 / 350 / 500 | 50.1 / 100.1 / 200 / 348.1 / 375.8 | 50 / 99.9 / 199.5 / 349.1 / 498 |
| 3. Consumer lag p95 at those steps (ms) | 6.3 / 6.0 / 7.1 / 53.2 / 94.0 | 7.5 / 7.5 / 6.9 / 8.8 / 8.7 |
| 4. 50 subscribers: re-read p95 / fan-out p95 (ms) | 79.6 / 159.2 | 99.0 / 300.8 |
| 4. 200 subscribers: re-read p95 / fan-out p95 (ms) | 718.6 / 992.9 | 801.5 / 1994.1 |
| 5. Events per `notification.created` with 1 / 3 / 10 / 20 recipients | 1 / 3 / 10 / 20 | 1 / 3 / 10 / 20 |
| 5. Log bytes per notification (event data) at those recipient counts | 110 / 330 / 1110 / 2230 | same |
| 5. Subscriber evaluations per notification (20 subscribers) / deliveries | 20 / 1, 60 / 3, 200 / 10, 400 / 20 | same |

The libSQL 500 events/s step sent only 375.8/s: the single writer queue was the limit there (the target was not reached), not the consumer.

## Verdict per section 10 criterion

| Criterion | Threshold (plan) | Result | Verdict |
|---|---|---|---|
| Commit-to-render latency, PostgreSQL with NOTIFY, 20 users | p95 over 250 ms and the cause is the refetch | p95 67 ms to the second subscriber (the render itself is not measured) | not reached |
| Refetch amplification, 20 users x 5 events/s | database CPU or API p95 degrades after debounce tuning | without debounce every event costs 20 re-reads (2000 reads/s) and the re-read p95 reaches 304 ms (PostgreSQL) and 152 ms (libSQL); with the existing 200 ms debounce 78 percent to 86 percent of the reads go away and the p95 is 74 ms and 2.7 ms | Reconsider only without debounce (the harness's proxy trips on PostgreSQL); with the debounce that ships: not reached. Database CPU was not sampled. |
| Event throughput of one log | over 500 events/s sustained with lag over 1 s, or write contention | PostgreSQL delivered 498/s with lag p95 8.7 ms; libSQL topped out near 376/s with lag p95 94 ms | not reached |
| Offline-first edits | a product requirement exists | not a measurement | not measured (no requirement recorded) |
| Client count | a few hundred subscriptions where per-subscriber `canSee` reads dominate | 200 subscribers: fan-out p95 993 ms (libSQL) and 1994 ms (PostgreSQL); the cost is the per-subscriber read, one per subscriber per event, and the harness shares one pool of 12 or 4 connections | Reconsider on PostgreSQL at 200 subscribers in this harness (over 1 s); see caveats |

## Caveats

- Everything runs in one process on one laptop: publishers, up to 200 subscribers and the reads compete for one pool and one CPU, and the embedded PostgreSQL has `fsync=off`. A team host with a larger pool, a separate database and the real `canSee` cache would do better; a pooled production database over a network would add a round trip per read. The scaling and no-debounce rows therefore show where reads queue, not what a deployed host would show.
- The re-read is `sessions.get` by id, one statement per call (the count of queries is the count of calls, the SQL was not traced). The real `changeOf` and `canViewSession` may read more (a project membership), so the amplification here is a floor.
- The render in the browser (React Query refetch, paint) is not measured: latency 1 is publish-to-delivery on the bus.
- Notifications replicate the emission shape; the service, its rules and preferences were not run. Event data per notification is ids only (about 110 bytes), so growth is linear in recipients, as the plan's risk row says.
- A run of one minute per section gives few samples at the tail (60 events for latency, 10 for fan-out); p95 of 10 samples is the maximum.
- Database CPU and `pg_stat` write contention were not sampled; the criteria that name them are judged on latency and throughput only.

## Reading it

On the improved bus the log and the wake-up are not the limit: PostgreSQL delivered 500 events/s with single-digit millisecond lag and NOTIFY wake-up in tens of milliseconds. The pressure point is the per-subscriber read after the event, which is why the debounce matters (it cut re-reads to 14 percent to 22 percent). The SpacetimeDB projection stays not reconsidered; the number worth watching is the per-subscriber read at several hundred subscribers, and the next measurement should run on a team host rather than a laptop.
