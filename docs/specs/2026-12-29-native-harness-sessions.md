Status: Implemented 2026-12-29. How it works: [HARNESSES.md](../HARNESSES.md), [COMPACTION.md](../COMPACTION.md#external-harnesses) and [STORAGE.md](../STORAGE.md).

# One native session per Agent Harness session and harness

An external harness currently starts a new native session/thread for ordinary requests. The CLI adapters can accept native resume IDs, and the ACP client can load a session when the peer advertises support, but the host only supplies a resume ID for restart continuations. Native IDs are recorded only as incidental runtime or harness-report data, not looked up for the next ordinary request. Some CLI state is also written under a temporary scratch directory and deleted after each turn.

## Decisions

- Store the native-session association in our database, keyed by tenant + Agent Harness session + timeline + harness. Keep a row per harness so users can switch away and back without overwriting the other harness's native identity.
- Keep vendor-owned native session files in an app-private, per-session/timeline/harness filesystem directory where the harness requires it. Do not put vendor state blobs in our database or the workspace. Derive the path from the app-configured root; do not persist machine paths in the mapping row. Delete managed files with the Agent Harness session.
- Preserve the current `compaction.context.options.replay_history` default (`false`). Same-harness resume sends no old context unless that option enables it. A harness change is different: it must send compacted context the target harness has not yet received, regardless of that default.
- Returning to a previous harness resumes its association and sends only context after its `covered_through_message_id`, with compacted handoff when necessary.
- A changed native ID or cwd replaces the old association and resets coverage. Timeline branch identities are isolated.

## Current flow

```text
TurnExecute
  -> IAgentSource.agentFor(session, config, runtime, restart-only resume)
       -> registryAgentSource selects effective harness
            -> registryAgent -> harnessRouter.harnessFor({ cwd, model, resume? })
                 -> fresh CliHarness / AcpHarness per turn
                      -> Claude: ephemeral scratch CLAUDE_CONFIG_DIR; no ordinary session id
                      -> Pi: --no-session; scratch PI_CODING_AGENT_DIR
                      -> Codex: thread/start unless restart resume is explicit
                      -> ACP: session/new unless restart resume is explicit
  -> native session id may appear in per-turn usage, runtime, or harness_run record
     -> runtimeSessionId is only a per-turn field; only restart continuation reads it
```

## State machine

| Target harness association | Prior turn harness | Native resume usable? | Action |
|---|---|---|---|
| absent | no prior turn | n/a | Start native session. No earlier transcript exists to hand off. |
| absent | prior turn, no usable restart ID | n/a | Start native session and warm from the local transcript; the mapping may be absent after upgrade or lost state. |
| present, same timeline/cwd | same | yes | Resume. Do not replay history already held by this native session, even when the optional setting is on. |
| present, same timeline/cwd | different | yes | Resume target; compact and send only transcript after its coverage marker. |
| present, different cwd | any | no | Start a new native session, reset coverage and hand off the local transcript; native CLI sessions are cwd-bound. |
| present but native state missing / resume unsupported | any | no | Start new native session; reset coverage and re-warm from local transcript, never assume the old native context exists. |
| returned native ID changed | any | new ID | Upsert association, reset coverage to null, then advance only after the new request is accepted/completed. |
| timeline changed | any | n/a | Select that timeline's independent association; never resume a sibling branch's history. |

Failure/cancellation: keep the old mapping unless a new native ID was reported. Advance `covered_through_message_id` only with evidence that the request was delivered to the corresponding native session; do not let a stale turn overwrite a newer ID or coverage marker. Persistence of native IDs must not depend on a cost/context usage update being emitted.

## Database association

`harness_sessions` stores `(tenant, session_id, timeline_id, harness_id)` as its key, plus `native_session_id`, `cwd`, `covered_through_message_id`, `created_at`, `updated_at`. `find`, identity-aware `upsert`, and compare-and-set `updateCoverage` live on `ISessionUnitOfWork.harnessSessions`. Changing native ID or cwd resets coverage. Session deletion removes all mapping rows; timeline deletion cascades its rows. No local filesystem path is stored in this table.

## Implementation slices

1. Database record, port, entity, repository, UOW and cleanup; SQLite/libSQL tests.
2. Harness adapter support for durable private state directories, native ID capture and resume for Claude Code, Codex, Pi, and ACP sessions which support `session/load`; preserve unsupported-peer behavior explicitly.
3. Host agent builder passes session/timeline identity, state root, resume ID/cwd and replay range into the routed harness. It reads the association before launch and records an exact native ID independently of context-meter updates.
4. Warm-context replay supports a message watermark: new target on a harness switch receives local history; a previously used target receives only its delta. Run `compactStep` on that handoff and persist any compaction records as today. For external native resume with no delta, don't run a replay compaction.
5. Update association/coverage transactionally at delivery boundaries; reject stale coverage updates and reset when the native ID changes.
6. Tests cover consecutive same-harness resume, switch and switch-back delta, missing/stale resume, cwd changes, branch isolation, failed/canceled turn, ID replacement, and storage deletion; docs describe persistent vendor state and ACP capability limits.

## Risks and constraints

- Harness-session repository conformance was exercised on libSQL and SQLite, not PostgreSQL.
- A harness that cannot resume/load a native session cannot provide one native history across separate per-turn processes. ACP capabilities are peer-reported and Antigravity resume still needs live verification; either keep that ACP client alive across turns or state the peer limit rather than claiming resume works.
- CLI state files contain the vendor's native conversation state. Store them under private application data, not a project workspace; remove them when deleting our session.
- Coverage IDs are opaque. Comparisons use a previously loaded turn/message order, never lexical ID ordering.
- The database mapping is the source of truth for which target harness session belongs to a timeline. `SessionTurn.runtimeSessionId` and usage measurements remain observations, not the lookup mechanism.
