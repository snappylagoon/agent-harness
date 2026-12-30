Status: Retrospective offline benchmark completed on 2026-12-30. Recommendation pending review.

# Passing the current unit to hooks

## Baseline and question

Commit `87cd9f3fa` added the following line to root `AGENTS.md` on 2026-12-25.
Its parent `250413cf0` matches the registered `repository_agent_instructions`
baseline by SHA-256. This line is the entire instruction diff through the
measured checkout `fac9dc967`.

> A hook that runs inside a unit receives that unit and never opens its own. A second unit opened while the flow holds the database lease waits for itself.

Does the added line resolve a design choice that affects whether a hook can
finish? This report follows the design regression approach of the December 13
state, event and slice benchmark. It was written **after** the instruction
changed and cannot establish that the original change had advance evidence.

## Design comparison

I scored a case as covered only if the root instructions explicitly select
the unit to use. The baseline addresses transactional publication and shared
ownership but leaves the lease choice open. The cases below use the same
connection lease for both proposed units.

| Design case and source | Baseline | With the added line |
| --- | --- | --- |
| Issue close checks review policy while the service holds a transaction. See `packages/sessions/src/services/Issues.ts` and `plugins/tools/src/Issues.ts`. | Unspecified | Pass the service unit to `reviewRequired` and on to `reviewRequiredFor`. |
| Plugin hook lookup needs the session environment during a write. See `packages/host/src/Host.ts`. | Unspecified | Reuse the held unit through `withCurrentEnv`. Opening another environment through `runEnv` would hit its own early rejection. |
| A later lookup begins after the owner commits and releases the lease. | Unspecified | Outside the rule. A fresh unit remains possible. |

Explicit choices for active hooks increased from 0/2 to 2/2 under this
manual rubric. Neither text directs the post-commit control. These are
selected examples of instruction coverage. The baseline never required
opening a second unit.

## Measured lease behavior

One run per case on Windows with Bun 1.4.5. The script uses the real
`MikroUnit` and `ConnectionTransactions` in
`packages/storage/src/orm/mikro/Unit.ts`, including async flow tracking,
the lock, timers and settlement. Only the manager is a stub. The first
statement has returned but the transaction still holds its lease. The
hook then awaits another statement, either on that unit or a new one.
The release control commits first.

| Case | Outcome | Grants | Manager begins | Hook bodies run | Peak sampled waiters | Hook ms, rounded |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Reuse | Completed | 1 | 1 | 1 | 0 | 0 |
| New unit while held, normal mode | NestedLeaseError | 1 | 1 | 0 | 1 | 2003 |
| New unit while held, strict mode | NestedLeaseError | 1 | 1 | 0 | 0 | 0 |
| New unit after commit | Completed | 2 | 2 | 1 | 0 | 0 |

All assertions passed. Both errors identified the expected holder and
waiter. Every case ended with no holder or waiters. The loop took 2.032 s
excluding imports. No step went stale. The normal rejection followed the
default 2,000 ms nested grace period. It was an expected outcome inside
the benchmark. The outer command limit was 20 s and the loop deadline 8 s.

## Reproduction

Run in Git Bash at the nested repository root with the dependencies already
present at the measured revision. The final columns give hook milliseconds
and cumulative seconds. Timing varies and a 10 ms sampler can miss short waits.

```bash
git diff 250413cf0 fac9dc967 -- AGENTS.md
bun --no-env-file - <<'JS'
import assert from "node:assert/strict"
import { ConnectionTransactions, MikroUnit, NestedLeaseError } from "./packages/storage/src/orm/mikro/Unit.ts"
const start = performance.now()
const deadline = setTimeout(() => {
  console.error("STALE: lease benchmark")
  process.exit(1)
}, 8000)
for (const mode of ["reuse", "nested", "strict", "after"]) {
  const lease = new ConnectionTransactions({ strict: mode === "strict" })
  let begins = 0, calls = 0, peak = 0
  function unit(label) {
    const u = new MikroUnit({
      async begin() { begins++ }, async commit() {}, clear() {}
    }, undefined, "sqlite", null, null, lease)
    u.label = label
    return u
  }
  const owner = unit("owner")
  await owner.use(async () => {})
  assert(owner.holdsLease())
  if (mode === "after") await owner.commit()
  const hook = mode === "reuse" ? owner : unit("hook")
  const t = performance.now()
  const sample = setInterval(() => { peak = Math.max(peak, lease.waiters) }, 10)
  let result = "ok"
  try {
    await hook.use(async () => { calls++ })
  } catch (e) {
    assert(e instanceof NestedLeaseError)
    assert.equal(e.holder, "owner")
    assert.equal(e.waiter, "hook")
    result = e.name
  } finally {
    clearInterval(sample)
  }
  const ms = Math.round(performance.now() - t)
  const blocked = mode === "nested" || mode === "strict"
  assert.equal(result, blocked ? "NestedLeaseError" : "ok")
  assert.equal(calls, blocked ? 0 : 1)
  assert.equal(lease.acquisitions, mode === "after" ? 2 : 1)
  assert.equal(begins, lease.acquisitions)
  assert.equal(peak, mode === "nested" ? 1 : 0)
  if (hook.open) await hook.commit()
  if (owner.open) await owner.commit()
  await Bun.sleep(0)
  assert.equal(lease.current, null)
  assert.equal(lease.waiters, 0)
  console.log(mode, result, lease.acquisitions, begins, calls, peak, ms,
    "elapsed_s", ((performance.now() - start) / 1000).toFixed(3))
}
clearTimeout(deadline)
JS
```

## Recommendation and limits

Keep the instruction for hooks inside an active unit. The owner cannot
commit while it awaits a hook that needs the same lease. Passing the unit
lets the hook finish without another grant. Strict mode detects the cycle
before queuing. A separate connection has a different lease and the
post-commit case has no active holder. The result also assumes sequential
unit operations. It does not establish that recursively awaiting `use`
inside its own serialized callback is safe.

The exercise compared implementation choices on one revision. It used no
live model, database, SQL, network or test suite. It did not execute the
issue service or host, measure model compliance, or estimate production
latency. The evidence supports the design rule only. Review the original
evidence timing separately before updating the registry.
