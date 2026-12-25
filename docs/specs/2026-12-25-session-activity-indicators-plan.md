# Session and project activity indicators: plan

Status: Plan, agreed 2026-12-25 (step a2 built: `sessions.activity` and the process events, described in `docs/AGENT_SESSIONS.md`; a1 and a3 are not part of this change).

## Goal

1. Selecting a session expands its sub-agents.
2. A person can tell at a glance which sessions are running a turn, and which only have background work.
3. A project shows that work is going on in any of its sessions, on every screen that lists or selects projects.

## Activity

The host derives one activity per session from what is actually running, never from how long it has been quiet.

| Activity | When | Spinner |
|---|---|---|
| `turn` | The session's own latest turn on its active timeline is pending, running or awaiting a tool | Blue (the sub-agent tone, `text-sky-700 dark:text-sky-300`) |
| `background` | Not `turn`, and the session has a running background job or process, or any descendant session has activity `turn` or `background` | Gray |
| none | Otherwise | No spinner |

- A turn that awaits approval or input is not `turn`: the amber needs-you marker stays as it is. It may still be `background`.
- The 10 minute stale rule of the attention tiers does not apply to activity. Attention tiers and Smart sort do not change.
- Done-unseen stays a green dot and shows only when the session has no activity.
- A sub-agent row follows the same rule.
- A project spins gray when any of its sessions, top level or sub-agent, has activity.

## Sources

| Work | Source | Event |
|---|---|---|
| Turn | turns | `turn.*` |
| Background job, sub-agent | session jobs in state `running` | `job.*`, `delegate.*` |
| Process started with the process tools | `ProcessRegistry` (in memory, per host) | new `process.started`, `process.exited` |

Not covered: a command detached from a shell (`nohup ... &`, `Start-Process`). Nothing records it. Follow-up: have agents start long jobs with the process tools (needs a benchmark report, evidence gate).

## Wire

`sessions.activity` (REST `GET .../sessions/activity`, scope as `sessions.attention`, idempotent) returns only the sessions that have activity and that the caller may view:

`{ items: [{ session_id, project_id | null, activity: "turn" | "background" }] }`

The activity values have one home (an `as const` enum object in the protocol or core package). The read is driven by what is running (turns, jobs, processes), not by a scan of all sessions or chats. Ancestors of a working session are included with `background`. Project spinners are derived in the app from `project_id`: no second method.

## Events

The app reads `sessions.activity` under one query key and refreshes it through the bus invalidation tables (`features/events/invalidation`) on: `turn.started`, `turn.waiting`, `turn.ended`, `turn.failed`, `turn.cancelled`, `job.started`, `job.finished`, `job.failed`, `delegate.started`, `delegate.finished`, `process.started`, `process.exited`, `approval.asked`, `approval.settled`, `session.question_asked`, `session.approval_asked`, `session.deleted`, `session.project_changed`, `project.deleted`. New events are published through the existing bus path. No polling.

## Steps

| Step | Layer | Change |
|---|---|---|
| a1 | App | Selecting a session (also a press on the open one) clears the earlier collapse choice and expands its sub-agents; it can be collapsed again afterwards. |
| a2 | Host, protocol, agent | Activity values, `sessions.activity`, process start and exit events, tests. |
| a3 | App | Colours in the session list, session picker, sub-agent strip and expanded rows; project spinner in the project selector (button and menu), Projects sidebar list, Projects page, Settings > Projects, Settings > Labels project select; invalidation; demo backend; tests; `docs/APP.md`. |

a1 and a2 are independent. a3 needs both.

## To check while building

- How a `ProcessRegistry` entry maps to a session id (`conversationId` is the session id without dashes), and which host objects hold registries. Processes die with the host, so nothing is restored after a restart.
- Candidate instances run as processes and count through the registry. Automation runs count only if they run as turns or jobs.
- A job marked lost must publish an event.
