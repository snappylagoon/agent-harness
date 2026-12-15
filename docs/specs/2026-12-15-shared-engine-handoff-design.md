Status: Design record (nothing built). Shared engine identity, per-engine repo paths, session placement and handoff for a team host; no code, no tables and no EventType constants exist yet.

Plan: [Events and pub/sub gaps: matrix and plan](2026-12-14-events-pubsub-gaps-plan.md) (item I12, gap G10, section 7). Evaluation: [SpacetimeDB evaluation](2026-12-14-spacetimedb-evaluation.md) (items 26 and 57: `engine_id` and per-engine repo paths).

# Shared engine and handoff: design record

## 1. Problem

A shared database replicates rows, not files. When person B steers a session that person A started, the turn still runs where the session's folder and credentials are: on A's engine. Nothing in the rows says which engine that is, where the project's repo lives on it, or how to move the session to B's engine. I6 and I7 decided who may view and steer by project role; this record decides where a turn runs and how that moves.

## 2. Decisions taken as given

- libSQL/SQLite stays the desktop store. The PostgreSQL-only parts below apply to the team host only.
- No SpacetimeDB and no direct client writes.
- No new columns on existing tables. Placement is a new table, not a column on `sessions`.
- No payload-carrying events: events carry ids and small state only.
- Events use `@agent-harness/event-bus` (`EventType`, `emitEvent`); there is no second event framework.
- Wire names are snake_case; database tables and columns are snake_case; TypeScript fields are camelCase (AGENTS.md naming rule).
- Presence is never stored and never in the event log.

## 3. Engine identity

An engine is one process (or one host) that runs turns and owns a local filesystem and its own credentials.

`engines(engine_id, tenant, name, last_seen_at)`

- `engine_id`: primary key, generated once (`newId`) the first time an engine starts and kept in that engine's local config. Never derived from a person.
- `tenant`: the host tenant; an engine belongs to exactly one.
- `name`: a human label (for example "ana-laptop"); not unique-checked beyond (`tenant`, `name`) for display.
- `last_seen_at`: refreshed by the engine's heartbeat (same cadence as the turn heartbeat, `SessionEnv.cancelPollSeconds`).

Lifecycle: absent -> registered (engine starts, upserts its row) -> live (heartbeat within the stale window) -> stale (no heartbeat for the stale window, default 3 times the heartbeat period) -> live again on the next heartbeat. Stale is derived from `last_seen_at`, not stored. A stale engine is never a handoff target and its pending handoffs expire.

A desktop install has no `engines` row and does not need one: it is the only engine (see 5).

## 4. Engine repo paths

`engine_repo_paths(engine_id, project_repo_id, path)`, key (`engine_id`, `project_repo_id`).

Each engine maps a project repo to its own local path: A's checkout may be `C:/work/api` and B's `/home/b/api`. Rows are written by the engine that owns the path; no one writes another engine's paths.

Resolution rule for a turn: the working folder is `engine_repo_paths.path` for (the running engine, the session's project repo). If the session has no project repo, nothing is resolved and the session keeps its own folder as today.

When the target engine has no path for the repo: the handoff request is refused at creation (`no_repo_path`, snake_case wire value) when the target is known to lack it, and an `accepted` handoff fails (state `failed`, placement unchanged) when the path is missing or the folder cannot be synced. The engine never guesses a path and never reuses another engine's path.

## 5. Session placement

`session_engines(session_id, engine_id)`, key `session_id`. No column on `sessions`.

- A session without a row runs on the local engine, which on a desktop is the only one and on a team host is the engine that started it. The first turn of a session on a team host writes the row.
- Who may change it: only the handoff transaction that completes (see 6). No direct write, no `sessions.update` param.
- A turn is claimed only by the engine named in the row (or by the local engine when there is no row).

## 6. Handoff

`session_handoffs(id, session_id, from_engine, to_engine, requested_by, state, created_at, expires_at)`

Who may request: a person who may steer the session. That is the existing run decision, `SessionAction.Run` through `canRunIn` and the project role in `packages/sessions/src/Access.ts` (a viewer may not, a member or owner may). The check is advisory in the Q7 sense: it prevents honest mistakes and is not an adversarial boundary between engines; the target engine also decides whether to accept. As for turn actors in I7, `requested_by` is the authenticated caller decided by the host, never a param, and is kept for audit (the cancel path records its actor the same way in `packages/sessions/src/services/SessionCancel.ts` through `turn_actions`, `packages/sessions/src/records/TurnAction.ts`).

### State table

| State | Event | Next |
|---|---|---|
| `requested` | accept by target engine | `accepted` |
| `requested` | reject, cancel by requester, expiry | `rejected`, `cancelled`, `expired` |
| `accepted` | folder synced and first turn claimed | `completed` |
| `accepted` | failure or timeout | `failed` (placement unchanged) |

`completed`, `rejected`, `cancelled`, `expired` and `failed` are terminal. The state is one named `as const` enum (`SessionHandoffState`) and the transitions live in one pure function with an exhaustive switch (AGENTS.md state-machine rule).

### Invariants

1. At most one open handoff (`requested` or `accepted`) per session: a partial unique index on `session_id` where state is open.
2. The `session_engines` row changes only in the transaction that moves the handoff to `completed`.
3. Terminal states are final: no event moves a terminal handoff.
4. A stale or duplicate event (a second accept, an accept after expiry, a late failure after completion) is ignored: the transition function returns "unchanged" and no event is emitted.
5. A retry creates a new `session_handoffs` row; an old row is never reopened.
6. `from_engine` must equal the current placement at request time; if placement moved meanwhile, the request is refused.
7. `expires_at` bounds `requested` (and `accepted` through the failure timeout); expiry is applied by a sweep and by any read that finds a past `expires_at`.

### Exhaustive transitions

| From | Event | Guard | To | Emits | Placement |
|---|---|---|---|---|---|
| (none) | request | caller may steer; no open handoff; `to_engine` live; target has a repo path | `requested` | `session.handoff_requested` | unchanged |
| `requested` | accept | by `to_engine`, not expired | `accepted` | `session.handoff_accepted` | unchanged |
| `requested` | reject | by `to_engine` | `rejected` | `session.handoff_failed` (state `rejected`) | unchanged |
| `requested` | cancel | by requester or session admin | `cancelled` | `session.handoff_failed` (state `cancelled`) | unchanged |
| `requested` | expire | `expires_at` passed | `expired` | `session.handoff_failed` (state `expired`) | unchanged |
| `accepted` | complete | folder synced and first turn claimed by `to_engine` | `completed` | `session.handoff_completed` | set to `to_engine` in the same transaction |
| `accepted` | fail | sync error, target gone stale, or timeout | `failed` | `session.handoff_failed` (state `failed`) | unchanged |
| `accepted` | cancel by requester | not allowed once accepted | unchanged | none | unchanged |
| `accepted` | accept, reject | duplicate or stale | unchanged | none | unchanged |
| terminal | any | stale or duplicate | unchanged | none | unchanged |
| any | retry | new request after a terminal row | new `requested` row | `session.handoff_requested` | unchanged |

A turn running on `from_engine` when the request arrives is not interrupted: the handoff is accepted only between turns (the session has no running turn), otherwise the request waits in `requested` until it expires or the turn ends. Cancelling that turn is the existing cancel path.

## 7. Events

`session.handoff_requested`, `session.handoff_accepted`, `session.handoff_completed`, `session.handoff_failed`. Data: `session_id`, `handoff_id`, `from_engine`, `to_engine`, `state`. Ids and small state only; never the folder, paths or credentials.

`rejected`, `cancelled` and `expired` are reached through the same `state` field; they emit `session.handoff_failed` with that `state`, so a subscriber has four event types and reads `state` for the reason. Events are emitted through the transactional bus path (`emitEvent` in the same unit as the state write), so no subscriber sees a rolled-back handoff. The subject is the session (tenant and, for a bound session, project members receive it as for other session events).

The `EventType` constants are added with the implementation, not now (the plan reserves `handoff.*`; I0 did not add it).

## 8. Credentials rule

A turn always runs with the credentials of the engine that runs it, never the steering person's. A handoff never copies secrets, tokens or credentials between engines; the target engine uses its own provider keys and its own folder access. The requester's identity (`requested_by`) is recorded only for audit. If the target engine lacks a credential the session needs, the first turn fails there like any turn and the person fixes the engine's configuration; the handoff does not carry it.

## 9. turns.follow with several engines (G10)

`followTurn` (`packages/sessions/src/services/SessionFeed.ts`, host method `follow` in `packages/host/src/methods/Turns.ts`) reads the in-process feed when the process runs the turn, otherwise the trace, polling it until the turn ends. With several engines, a follower connected to a process that does not run the turn uses the trace flush plus poll against the shared database: correct, in order, and each event once, but a flush behind. Per-engine in-process delivery is not assumed. After a handoff a follower reconnects with its `afterSeq` cursor and reads the new engine's trace; `feed.gap` marks what neither source has. No change to transport, no broker, no cross-engine push. The slower path is accepted and measured (I13), not fixed.

## 10. Presence with several engines

Presence (`packages/notifications/src/Presence.ts`, `presence.watch`) is an in-process hub: single process, not stored, not in the event log. With several engines, viewers connected to another engine are not seen by a watcher. Accepted until needed. The optional path is PostgreSQL NOTIFY of I2 carrying small presence payloads (client id, session id, typing flag) between engines without storing them and without writing to the event log; a per-person and per-engine entry still expires by the 45 s rule. Not built.

## 11. Security, tenancy, open questions

Security and tenancy:
- Every table above carries or joins to `tenant`; every read and event passes the tenant check (`eventInHostTenant`).
- An engine only writes its own `engines` and `engine_repo_paths` rows, and may accept or reject only handoffs addressed to it; the host decides it from the authenticated engine identity, not from a param.
- Engine authentication reuses the host's existing token scopes (the notifications:write scope for presence, per Q6); a distinct engine credential is an open question.
- Paths are local to an engine and are not shown to people outside the project; they are not sent in events.
- Approval claims and the handoff request check are advisory (Q7).

Open questions:
1. How an engine proves its identity to the team host (token per engine, or per person plus device).
2. Folder sync mechanism: git push/pull of a branch, or a bundle; "folder synced" needs one defined, tested mechanism.
3. Stale window and `expires_at` defaults.
4. Whether a person may move a session to an engine they do not own (target accept covers consent today).
5. Whether sub-agent sessions follow their lead's placement automatically.

What is not built: the three tables, the `SessionHandoffState` enum and transition function, the host methods (`handoffs.request`, `handoffs.accept`, `handoffs.reject`, `handoffs.cancel`), the four `EventType` constants, engine registration and heartbeat, repo path resolution, claim-by-placement in the turn runner, any app UI, cross-engine presence.

## 12. Implementation order and acceptance tests

Order: (1) `engines` and heartbeat; (2) `engine_repo_paths` and resolution; (3) `session_engines` and claim-by-placement with default placement; (4) `session_handoffs`, the pure transition function and its table tests; (5) host methods with the Access check; (6) events and the EventType constants (with the coverage guard); (7) folder sync; (8) app surface; (9) docs consolidation.

Acceptance tests (table-driven, one behaviour each):
- `every state x event pair of the transition table gives the listed next state and event`.
- `a terminal handoff ignores every later event`.
- `a second open handoff for one session is refused`.
- `the placement row changes only when the handoff completes`.
- `a failed handoff leaves the placement unchanged and a retry makes a new row`.
- `a viewer cannot request a handoff; a member can`.
- `a target without a repo path refuses the request`.
- `an expired request is closed by the sweep and emits session.handoff_failed with state expired`.
- `a handoff event carries ids and state only`.
- `a follower with afterSeq reads the new engine's trace after completion`.
- `a turn on the target engine uses the target's credentials`.
