# State-machine review: summary of the six area reports

Status: investigation, read-only (3 Dec 2026, main `5ff82bc`). No source, test or config was changed. Every finding comes from reading the code and from regex counting scripts, **none was reproduced**: each bug-risk item below should first get a failing test before it is fixed. The refactor program at the end is a proposal and waits for approval.

The question (from the user): does the code follow state-machine patterns, so that rogue booleans are avoided and states are enums handled by exhaustive `switch`? Six agents reviewed one area each. The detail, with file and line references, counts and diagrams, is in the six reports:

| Area | Report |
|---|---|
| App: composer, chat, sidebar, queue, pickers, sub-agent menu | [STATE_MACHINE_REVIEW_APP_COMPOSER_CHAT.md](STATE_MACHINE_REVIEW_APP_COMPOSER_CHAT.md) |
| App: everything else (settings, memory, boot, sidecar manager, feed, uploads) | [STATE_MACHINE_REVIEW_APP_SCREENS.md](STATE_MACHINE_REVIEW_APP_SCREENS.md) |
| Sessions engine (turn, session, request, queue lease, jobs, approvals, ingest) | [STATE_MACHINE_REVIEW_SESSIONS_ENGINE.md](STATE_MACHINE_REVIEW_SESSIONS_ENGINE.md) |
| Agent loop, harnesses, tool calls, reasoning adapters, streams | [STATE_MACHINE_REVIEW_AGENT_LOOP.md](STATE_MACHINE_REVIEW_AGENT_LOOP.md) |
| Host, API server, protocol, SDK, CLI | [STATE_MACHINE_REVIEW_HOST_API_PROTOCOL.md](STATE_MACHINE_REVIEW_HOST_API_PROTOCOL.md) |
| Kernel, storage, plugins, file ingest, bindings | [STATE_MACHINE_REVIEW_KERNEL_STORAGE_PLUGINS.md](STATE_MACHINE_REVIEW_KERNEL_STORAGE_PLUGINS.md) |

## The overall picture

- **The vocabulary is good, the transitions are not.** The code already has many `as const` enums (27 in the sessions engine alone) and very few lifecycle booleans (4 booleans in all sessions records, none for lifecycle). Where a machine was built on purpose, it is excellent: the composer phases, the queue item, the picker, the sub-agent states, the command resolver, the tool-call machine (`AiToolCallState` with `whyNot`), `FileIngestState`, the queue lease switch in `QueueDrain`.
- **What is missing is the transition function and the exhaustive switch.** Turn, session and request states are assigned in 24 places with no guard; state enums are compared with `===` 62 times in the sessions package alone; hand-written lists of "waiting" and "terminal" states exist about nine times and disagree.
- **Exhaustive switches are practised unevenly:**

| Area | `switch` ending in `assertNever` |
|---|---|
| App composer and chat | 35 of 39 |
| App other screens | 0 of 3 |
| Sessions engine | 7 of 14 |
| Agent loop, harnesses, core | 0 of 28 |
| Host, API, protocol, SDK, CLI | 8 of 16 |
| Kernel, storage, plugins | 7 of 12 |

- **`assertNever` exists twice** with the same body (`packages/core/src/Never.ts`, `apps/agent-harness-app/src/lib/Never.ts`). The SDK and the app cannot import core. Three reports agree on the fix: export one from the protocol package (which the SDK and the app both reach), re-export it from core, and delete the copy.

## Bug-risk findings (each needs a failing test first)

**Sessions engine**
1. Full-row `save` for turns, sessions and requests (14, 13 and 15 call sites) can overwrite a state another writer just committed; the heartbeat is the clearest case. The good pattern already exists in `claim`, `resolve`, `markCancel` and others: one conditional `UPDATE`.
2. `recoverStaleTurns` commits inside its loop, which drops the `FOR UPDATE SKIP LOCKED` it took, so later turns are closed unlocked and unchecked.
3. Job delivery: a crash between `claimDelivery` and `recordDelivery` leaves `deliveredAt` set and `delivery` empty forever; the job is never retried.
4. "Waiting" is hand-listed about nine times; storage's `waiting()` uses a different set, so an `awaiting_tool` turn never shows in that report. `sessionTurnStateTerminal` is a `!==` chain, so a new non-terminal state would count as terminal.
5. No `CHECK` constraint on any state column, no unique index for one open turn per session.

**Agent loop**
6. Two booleans `AiEnding {failed, canceled}`: the harness path sets only `failed`, the graph path sets both, so a canceled turn driven by Pi, Claude Code or Codex ends without the "Request canceled" message.
7. A `cancel()` that returned true can be lost when the turn suspends (`suspended()` never announces or settles the cancel; `resume` builds a fresh cancellation).
8. Four result records encode one turn ending as an outcome plus nullable fields; only one checks the invariant.

**Host, API, SDK**
9. SDK subscription backoff: the attempt counter resets when the subscribe request is answered, so a server that accepts and then drops every connection is retried forever at 250 ms.
10. Server WebSocket: two frames during the `auth.hello` await can both run; the subscription limit is checked before an await and registered after it; tokens are never revalidated.
11. Host `started` and `disposed` booleans: no Disposing state, a second `dispose()` returns early, work after dispose is not refused.
12. `ChangeSource.read` advances its mark before reads that can throw, so one failed poll can lose session changes; a port conflict at server start leaks the started host.
13. Wire drift: `host.events` loop names differ from what the host reports; two closed reasons are declared but never sent; 40 `new ApiError("literal")` sites.

**Kernel, plugins**
14. Plugin status is never stored, only derived from five stores; a plugin whose rollback failed can show "loading" forever.
15. Mount, unmount, replace and reload are not serialised per plugin id: an unmount during an in-flight start leaves an orphan plugin the status view cannot see; two `replace` calls double-start.
16. `McpRuntime` keeps a `depth` counter that can go negative after a failed open during a close; `Lifetimes.open()` called twice leaks a stack.
17. The stream assembler, the file ingest and the four "keep the last good version" directory plugins are nullable-field machines, each built differently.

**App**
18. A sidecar crash after a successful start is invisible: the manager goes to `failed` but the boot screen listens only while `starting`.
19. `SidecarManager.start()` guards on `child`, which is set after an await, so two concurrent starts both spawn; `stop()` during `starting` leaves a running child.
20. The composer can get stuck in `Commanding` when a command run rejects (no try/finally); the confirm promise never resolves on unmount.
21. The queue edit flow stashes the draft captured before an await (text typed meanwhile is lost) and a double click leaks a second lease.
22. Multi-step submits are not idempotent: a retry on the landing page after a later failure creates a second session; the session settings save is two calls with a stale version on retry.
23. Wire enums are widened to `string` in the app: a `skipped` file shows "still being read" forever; `TurnView.live` is computed two ways.

## Guards worth adding (measured false-positive rates)

| Rule | Where it was measured | Verdict |
|---|---|---|
| Two or more lifecycle-named booleans in one type (`started`, `closed`, `disposed`, `watching`...) | agent 0 of 4, host 0 of 10, kernel about 12% | good ratchet |
| A type with a `status`/`outcome`/`state` member and two or more nullable members | agent 1 of 8 false | good ratchet |
| `loading` plus `failed` in one type | app 0 false of 1 | good ratchet |
| `switch` over a closed union without a never-default, limited to `.kind`/`.ctl`/`.reason` subjects or the loop/void functions | host 0 false when limited, agent 0 of 5 | good, with the subject limit |
| Three or more nullable `useState` in one component | app 2 hits today | ratchet |
| Duplicate `assertNever` | trivial | add to the helper-duplication guard |
| A plain count of boolean fields (three or more) | 33 to 90% false positives | advisory only, do not gate |

## Proposed refactor program (waits for your approval)

Each wave is one agent in its own worktree, with the repo's usual gates; waves that touch the protocol do not overlap.

| Wave | Content | Findings | Size |
|---|---|---|---|
| 0 | Small bug fixes, each with a failing test first: composer `Commanding` try/finally, queue edit stash after await, sidecar crash surfaced in Boot, `SidecarManager` start and stop guards, SDK backoff reset, WebSocket hello and subscription race, host dispose state, `ChangeSource` mark, canceled-turn message on the harness path, `McpRuntime` depth | 6, 9, 10, 11, 12, 16, 18, 19, 20, 21 | S each |
| 1 | One `assertNever` in the protocol package (re-exported by core and the app), an `ignoreUnknown` helper, the six guards above as ratchets | helper, guards | S |
| 2 | Sessions: one transition function per turn, session and request with terminal guards, replace `save` of state by conditional updates, one shared waiting/terminal set, job delivery as one state, `CHECK` constraints and a unique open-turn index (new tables only: `createSchema` adds no columns, so a state column needs a migration plan) | 1 to 5 | L |
| 3 | Agent loop: one `AiTurnEnd` union, `AiEndingKind`, an `AiEdgeKind` union, cancel announced at suspension, wire strings moved into `AiErrorCode`, approval logic de-duplicated | 6 to 8 | M to L |
| 4 | Kernel: a `PluginRecord` with a phase enum and one transition function, per-id serialisation of mount, unmount and replace, one "last good set" helper for the four directory plugins, stream assembler and file ingest as explicit machines | 14, 15, 17 | L |
| 5 | App: one `TurnStage` enum, dialog unions per screen, a shared `loadState()`, idempotent multi-step submits, wire enums kept narrow | 22, 23 and the rest | M |
| 6 | Protocol: wire drift (`host.events` loops, closed reasons), typed error codes at the 40 literal sites | 13 | M |

Order I would take: wave 0 and 1 first (cheap, they remove the real risks and stop new ones), then 2, then 3 to 6.

## Limits

About half of each area was read in full; the rest only by grep and counts. Race findings were not reproduced. Counting scripts were regex-based, not AST-based, and are not committed. Tests and BDD features were mostly not read, so "no test pins this" is an inference from searching.
