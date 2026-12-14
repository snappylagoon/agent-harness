# Sub-agent lifetime and archive

Status: Built (backend sweeper, restore on message, app filter and "Archived" group). Not built: a session-ladder setting (the ttl is a host option), the sidebar's nested rows show no archived group, and the lead's instructions do not mention the lifetime (evidence-gated, see Pending).

Requirement: a finished sub-agent leaves its orchestrator's Sub-agents list and the sidebar's nested rows after about 2 minutes; its conversation is archived against that orchestrator.

## States, events, invariants

The how-it-works text and the transition table are in [JOBS_AND_SUBAGENT_SESSIONS.md](../JOBS_AND_SUBAGENT_SESSIONS.md#5-lifetime-and-archive-of-finished-sub-agents); the code is `packages/sessions/src/records/SubAgentLife.ts` (`SubAgentLife` union, `subAgentLifeOf` from persisted facts, `subAgentLifeStep` table) and `tests/sessions/SubAgentLife.test.ts` (the table, row by row).

Invariants: the life is derived from stored facts (session state, latest turn state and `ended_at`, pending asks), so no in-memory timer is authoritative; the archive move is one conditional update, so it happens once; an archived session keeps `parent_session_id`, so it is only listed under its own lead.

## Decisions

| Question | Decision |
|---|---|
| Where is the archive | The session `closed` state plus `parent_session_id`; no new column (a `closed` sub-agent was already "archived" in the app) |
| Failed / canceled | Same lifetime as completed |
| Person opens it during the ttl | No change (a caller-free sweeper; reading is cheap from the archive) |
| Lead or person messages it | A new turn makes it active; its ttl restarts when that turn ends; an archived one is restored first |
| Restore | `sessions.update` state `active` |
| Sweeper | The host `recovery` loop (one owner), granularity one tick (60 s) |
| Notification | `session.updated` from the session move (transactional bus); the app invalidates `delegates` and `tree` on it |
| Ttl setting | `loops.recovery.subAgentTtlSeconds`, default 120, 0 = off |

## Pending

- Evidence-gated: telling the orchestrator that finished sub-agents are archived after about 2 minutes (system prompt or `send_message` description) needs a benchmark report first.
- A manual archive of a sub-agent and the automatic one are the same state; a lead's message restores either.
