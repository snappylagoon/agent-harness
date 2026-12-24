# The turn-boundary freeze

The chat window froze for a few seconds at the start and at the end of a turn. The plan to fix it is in [the freeze plan](specs/2026-12-18-turn-boundary-freeze-plan.md). Short cause: the host held the project lease while slow git work ran, and the app made the main area `inert` and sent many requests at each turn boundary. This page tells you how to measure the freeze. It does not fix it.

## Read `lease_held` in `host.log`

The file is `<data>/logs/host.log` (see [LOGGING.md](LOGGING.md)). It has one JSON line for each event.

- `lease_wait`: a unit waited for the lease. The field `ms` is the wait.
- `lease_held`: a unit held the lease. The field `ms` is the time held.
- Both lines carry `unit`: the label of the unit (the turn or call that ran). Use it to find who held the lease. They also carry `holder` (the label of the unit that holds the lease), `sqlMs` (time inside SQL statements) and `awaitMs` (time awaiting other work while the lease is held): a large `awaitMs` with a small `sqlMs` means the unit held the lease while it waited for something that is not the database.

A healthy `lease_held` is a few hundred milliseconds or less. A value near 15000 ms means a lease timeout: one unit held the lease for the full wait limit, and the other units waited. Find the `unit` of that line, then read the lines near it in time. A turn that dies of a lease timeout ends with the retryable runtime cause `database_busy` (not `connection_lost`, which is for a connection that really went away): the database was busy, nothing of the turn was kept, and it can be asked again.

```sh
grep '"kind":"lease_held"' "$APPDATA/com.agentharness.desktop/logs/host.log" | grep -E '"ms":[0-9]{4,}'
```

## Run the freeze probe

The probe is in `apps/agent-harness-app/src/lib/FreezeProbe.ts`. It does nothing until you start it. It records long tasks, `inert` on and off, and the `fetch` requests. It does not record any content. Use the devtools console of the dev app.

```js
window.__freezeProbe.start()
window.__freezeProbe.mark("send")      // just before you send a message
window.__freezeProbe.mark("turn_end")  // when the answer ends
const report = window.__freezeProbe.stop()
window.__freezeProbe.verdict()         // [] is ok
```

The report has `durationMs`, `longTasks`, `maxLongTaskMs`, `inertIntervals` (`{startMs, endMs}`), `inertTotalMs`, `requests`, `requestsByMark` and `marks`. A mark opens a window that lasts until the next mark or `stop()`.

`verdict()` returns the broken rules:

| Rule | Meaning |
|---|---|
| `inert_on` | The main area was inert after the `send` mark. |
| `long_task` | A long task lasted more than 200 ms. |
| `turn_end_requests` | More than 10 requests in the `turn_end` window. |

## Checks in a real window

1. Inert: run the probe, send a message. `inertIntervals` must be empty. Without the probe, use this in the console, then send a message. A line `INERT ON` is a failure.

   ```js
   new MutationObserver((rs) => { for (const r of rs) if (r.attributeName === 'inert') console.log(performance.now().toFixed(0), r.target.hasAttribute('inert') ? 'INERT ON' : 'inert off') })
     .observe(document.body, { subtree: true, attributes: true, attributeFilter: ['inert'] })
   ```

2. Lease: after a send, `host.log` must have no `lease_held` near 15000 ms at the turn start.
3. Short and long session: run the probe in a short session and in a long one. The freeze (`maxLongTaskMs`, `requests`) must not grow with the number of turns.
