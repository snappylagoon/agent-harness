# Timers

A timer wakes a session at a time. It is stored, so it survives a restart. Each firing starts one turn through the same trusted wake path as the `agent_wake` reaction ([PLUGIN_DATA.md](PLUGIN_DATA.md)), with the same variables: `session_id`, `template`, the exact `tools` and the `access` level. The plan and its reasons: [specs/2026-12-23-agent-timers-plan.md](specs/2026-12-23-agent-timers-plan.md).

## The record

| Field | Meaning |
|---|---|
| `sessionId` | the session that is woken |
| `name` | a label for the person |
| `schedule` | `{ kind: "at", at }`, `{ kind: "every", every_seconds, starts_at? }` (60 s or more) or `{ kind: "cron", expression, timezone? }` (5 fields; lists, ranges, steps and `*`; an IANA zone, the host zone by default) |
| `template` | the message of each woken turn |
| `tools`, `access` | the exact tool list of the woken turn and its access level (`read`, `write`, `delete`) |
| `state` | `active`, `paused`, `done`, `canceled`, `failed` |
| `nextDueAt`, `lastFiredAt`, `fireCount`, `failures`, `error` | where the timer is |

The message of a firing is `template`, a blank line, and one line of JSON: `{"timer_id", "due_at", "fired_at", "fire_count"}`. It never carries data; the agent reads what it needs with its tools.

**No permission prompts.** Creating the timer is the approval. `createTimer` answers with `approval: { tools, access }`, which is what the woken turn gets: it never asks, and a tool outside the list is not offered. The tools and access of a timer do not change; a different set is a new timer.

## Behaviour

- **One firing per due time.** The wake carries the idempotency key `timer:<id>:<due_at>`, so a restart or a second host does not start it twice. The wake goes first and the write after it moves the timer on only if no one else did (`timers.move`, compare and set on `state` and `next_due_at`).
- **Missed times.** A recurring timer that was missed fires once and then moves to the next match after now. An `at` timer more than `graceSeconds` (3600) late is closed `done` with `error: "missed"` and does not fire.
- **A refused wake** (session gone, closed, or the owner may not run in it) keeps the time and tries again at the next tick. `maxFailures` (3) in a row fail the timer; a wake that works clears the count.
- **Pause and resume.** A paused timer does not fire. Resume computes the next time from now: a paused timer does not catch up.
- **Limits.** 20 timers per session that are `active` or `paused` (`limit_reached`); `every` below 60 s is refused by the schema; the person must be allowed to run in the session (`SessionAction.Run`), at create and at each firing.

## Where it is

| Part | File |
|---|---|
| record, schedules, `nextDue`, cron, the state reducer `stepTimer` | `packages/core/src/timers/` |
| the `agent_timers` table | `packages/storage/src/orm/mikro/EntitiesTimers.ts`, `repositories/Timers.ts` (`ITimerRepository` in `packages/sessions/src/repositories/Timers.ts`) |
| service: `createTimer`, `listTimers`, `getTimer`, `pauseTimer`, `resumeTimer`, `cancelTimer`, `fireDueTimers` | `packages/sessions/src/services/Timers.ts` |
| host loop `HostLoop.Timers` and the host methods | `packages/host/src/Host.ts`, `packages/host/src/methods/Timers.ts` |

The loop is off unless `loops.timers` is given (like `loops.turns`): `{ everySeconds?: 15, perTick?: 50, graceSeconds?, maxFailures? }`. The API program turns it on.

Host methods: `createTimer`, `listTimers` (of one session), `getTimer`, `pauseTimer`, `resumeTimer`, `cancelTimer`.

Also built: the protocol methods and REST routes (`timers.create`, `list`, `get`, `pause`, `resume`, `cancel`; see [PROTOCOL_CATALOGUE](specs/PROTOCOL_CATALOGUE.md) 4.11a) and the CLI (`agha timer create|ls|show|pause|resume|cancel`).

## The `timer` agent tool

The plugin `tools-timers` (`packages/plugin-tools/src/Timers.ts`, module `@agent-harness/plugin-tools/Timers`, tool code in `packages/sessions/src/TimerTools.ts`) gives the agent one tool, `timer`, with `op` `create`, `list` or `cancel`. It works on the timers of the chat the call runs in. Mount it with a plugins row (`{ id: "timers", module: "@agent-harness/plugin-tools/Timers" }`); it reads the `storage` seam. The tool is a write tool, so the person approves each call, and that approval is the one for the tools and the access of every firing (`create` answers with `approved`).

Not enforced: that the `tools` of a timer are a subset of the tools of the caller. A tool does not see the turn's tool list, so the person's approval of the call is the gate.

## Events

The repository publishes `timer.created` (on `add`) and `timer.updated` (on every state or progress change, a firing too: `fire_count` goes up) in the transactional path. Payload: `timer_id`, `session_id`, `status` (the state), `fire_count`. See [EVENT_BUS.md](EVENT_BUS.md). The app has no timers screen yet, so it lists them in `NO_UI_EFFECT` (`features/events/invalidation`).
