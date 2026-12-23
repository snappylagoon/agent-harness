# Agent timers: plan

Status: Built on `feature/agent-timers` (t0 to t6; how it works: [TIMERS.md](../TIMERS.md)). Differences from this plan: the events are `timer.created` and `timer.updated` only (a firing is an update; there is no delete); the agent tool does not check that its tools are a subset of the caller's.

## Context

agha cannot wake an agent at a time. What exists:

- The `agent_wake` reaction ([PLUGIN_DATA.md](../PLUGIN_DATA.md)): a binding of `session_id`, `template`, an exact `tools` list and an `access` level. It starts a turn in that session when a plugin record changes. The clock plays no part.
- A host loop runner (`HostLoop`, `runner.start({ name, everySeconds, tick })` in `Host.ts`) that already runs the recovery, files and turns loops.
- A trusted wake path: `startTurnTrusted` with the metadata key `TRUSTED_WAKE_METADATA` (`wakeMetadata` in `PluginReactionActions.ts`).

The tools of the coding assistant that wrote this spec have a timer (`CronCreate`: a cron expression, a prompt, recurring or one-shot, session-only). agha needs the same, but stored, so a timer survives a restart, and run with the variables of `agent_wake`, not a free prompt.

## Decision

A timer is a stored record. A host loop finds the timers that are due and starts one turn for each, through the same trusted wake path as `agent_wake`. The variables are the ones of `agent_wake`:

| Variable | Meaning |
|---|---|
| `session_id` | the session that is woken |
| `template` | the message of the turn; the host adds one line, the reference of the firing (below) |
| `tools` | the exact tool list of the woken turn; a tool outside it is not offered |
| `access` | `read`, `write` or `delete` (`PluginReactionAccess`) |

Added by the timer: a `schedule` (when), a `name`, an owner (`created_by`), and a state.

**Schedule** (one of three; `kind` is the discriminant):

| `kind` | Fields | Meaning |
|---|---|---|
| `at` | `at` (ISO time) | fires once |
| `every` | `every_seconds`, `starts_at?` | fires every N seconds, at least 60 |
| `cron` | `expression` (5 fields), `timezone?` | fires on each match; `timezone` is an IANA name, the host zone by default |

The message of a firing is `template` plus one line of JSON, the reference: `{"timer_id", "due_at", "fired_at", "fire_count"}`. It never holds data. Like `agent_wake`, the agent reads what it needs with its tools.

**No permission prompts.** As for `agent_wake`, creating the timer is the approval: the answer of `createTimer` shows the exact `tools` and `access`, and the woken turn never asks. The tools and access of a timer cannot change: a different set is a new timer.

## State machine

States: `active`, `paused`, `done`, `canceled`, `failed`. `done` and `canceled` and `failed` are terminal.

| From | Event | To | Effect |
|---|---|---|---|
| (none) | `create` | `active` | `next_due_at` is computed from the schedule and the clock |
| `active` | `due` (the loop, `next_due_at <= now`) | `active` | one wake is started; `fire_count` +1; `next_due_at` moves to the next match after `now` |
| `active` | `due` for `at` | `done` | one wake is started |
| `active` | `pause` | `paused` | `next_due_at` is kept, not read |
| `paused` | `resume` | `active` | `next_due_at` is computed again from `now` (a paused timer does not catch up) |
| `active`, `paused` | `cancel` | `canceled` | |
| `active` | `wake_refused` N times in a row | `failed` | the session is gone or closed, or the owner may no longer run in it; `error` holds the cause |
| any terminal | any | same | the event is stale: ignored |

Invariants: a timer fires at most once for one `due_at` (the idempotency key is `timer:<id>:<due_at>`, so a restart or a second host cannot start it twice); `next_due_at` is null only in a terminal state or for a paused timer that never had one; `fire_count` only grows.

**Missed firings.** If the host was off, a recurring timer fires once for the missed time and then moves to the next match after `now`. It does not fire once per missed match. An `at` timer that is overdue by more than `timers.graceSeconds` (default 3600) ends `done` with `error: "missed"` and does not fire.

**Failure.** A wake that fails with a transient error is retried at the next tick, up to `timers.maxAttempts` (default 5) for the same `due_at`, then that firing is dropped and the timer goes on (recurring) or fails (`at`). A refusal that cannot change (session not found, session closed) counts toward `failed`.

## Limits

- At most 10 wakes a minute for one timer (`REACTION_WAKES_PER_MINUTE`); an `every` below 60 s is refused.
- At most `timers.maxPerSession` (default 20) timers that are `active` or `paused` for a session.
- A timer cannot wake a session its owner may not run in (`SessionAction.Run`), checked at create and at each firing.
- A woken turn has the mode `autonomous` and the grant of the binding, as for `agent_wake`. Deny rules hold.
- A timer whose own turn creates a timer is allowed, but counts toward the per-session limit, so a loop cannot grow.

## Where it lives

- **Record and pure schedule logic**: `packages/core/src/timers/` (`Timer` record, `TimerSchedule`, `nextDue(schedule, after, zone)`, the cron parser, the state reducer). No I/O.
- **Storage**: entity `AgentTimer`, table `agent_timers` (`id`, `tenant`, `session_id`, `name`, `schedule` json, `template`, `tools` json, `access`, `state`, `next_due_at`, `last_fired_at`, `fire_count`, `failures`, `error`, `created_by`, `created_at`, `updated_at`), index on `(state, next_due_at)`; repository `timers` on the unit of work; no `SCHEMA_VERSION` change (a new table is created at open).
- **Service**: `packages/sessions/src/services/Timers.ts` (`createTimer`, `listTimers`, `getTimer`, `pauseTimer`, `resumeTimer`, `cancelTimer`, `fireDueTimers`).
- **Loop**: `HostLoop.Timers`, every `loops.timers.everySeconds` (default 15), started by `Host.start` when `loops.timers` is given (the API program gives it). `fireDueTimers` reads the due rows, starts each wake through `startTurnTrusted` with `wakeMetadata` and the key above with no unit open, then writes the new state with a compare-and-set on `state` and `next_due_at`; a refused wake keeps the time and is retried at the next tick.
- **Events** (built as `timer.created` and `timer.updated`; `timer.fired` and `timer.deleted` were folded in): in the transactional bus path (`EventType`), so the app can refresh its list.
- **Host methods** and the protocol: `timers.create`, `timers.list`, `timers.get`, `timers.pause`, `timers.resume`, `timers.cancel` (REST under `/api/v1/timers`, scope `timers:write` and `timers:read`).
- **Agent tool**: `timer` (actions `create`, `list`, `cancel`) so an agent can set its own timer; the `tools` it grants must be a subset of the tools the calling agent has; `session_id` defaults to the caller's session; creating one asks the person (a write tool).
- **CLI**: `agha timer create|list|pause|resume|cancel`.
- **App**: out of scope for the first build; the list is read through the same methods.

## Steps

| Step | Slice | Test |
|---|---|---|
| t0 (built) | this spec, in the index | `bun run docs:check` |
| t1 (built) | core: `Timer` record, schedule, `nextDue` (at, every, cron with a zone), state reducer | table tests: schedule next-due rows, every transition row, stale events |
| t2 (built) | storage: entity, repository, schema version, unit of work | repository round trip; claim of due rows is exclusive |
| t3 (built) | service: create, list, get, pause, resume, cancel, `fireDueTimers`, limits, idempotency | service tests with the manual clock: one firing per `due_at`, missed firings, retry, `failed` |
| t4 (built) | host: `HostLoop.Timers`, the trusted wake, config `timers.*`, events | host test: a due timer starts one turn with the tool list and access of the timer |
| t5 | protocol, REST, CLI, the `timer` agent tool | contract and route tests |
| t6 (page and index built; changelog not) | docs page `docs/TIMERS.md`, index rows, changelog | `bun run docs:check` |

## Out of scope

Calendar UI, per-timer time zones for `every`, timers that start a new session each firing (a later step can add `session: new` with an agent), and a missed-firing policy other than "fire once".

## Open questions

- Should `tools` be allowed to be empty (a wake that only reads the session)? The plan accepts it, as `agent_wake` does.
- Should the agent tool exist at all in the first build? The plan keeps it in t5 behind the approval of a write tool.
