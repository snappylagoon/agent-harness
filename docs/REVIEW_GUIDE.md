# Review guide: the sessions services, the embedding drain and the tools plugin in one day

For one reviewer with a clean checkout and about eight hours. It rebuilds the reading order of
[investigations/07-review-readiness.md](specs/investigations/07-review-readiness.md) (written at `d59f063`) against the code after the
splits and the consolidation cut. Report 07's defect list is a dated reading of the old code: several of its findings are fixed
(a transaction held across a model call, the unbounded `neighbours`), so **read the code, not the
report**, and use the report only as a list of places that once had a problem. Line counts below were measured with `wc -l` at
`29af4c3`; they say how much there is to read, they will drift. Line numbers are not given on purpose: the files are split by what they do,
so a name leads you there faster than a number.

Paths are relative to the repository root. Tests are named by file; `bun test <file>` runs one (see "How to run the tests visibly").

## The five rules everything else serves

Keep these in mind at every stop; each stop says where to check them.

1. **Turn state machine, and a turn's row is closed once.** `pending` -> `running` -> a terminal state (`final_answer`, `exhausted`, `failed`,
   `canceled`, `timed_out`), or `running` <-> a waiting state (`awaiting_approval`, `awaiting_input`, `awaiting_tool`). The row exists before the loop starts; a
   claim is one atomic update; whoever closes it checks it is not already closed (a sweeper, a cancel, another worker). A turn is
   never left `running` by a thrown error. (`records/Turn.ts`, `TurnClose.ts`, `TurnAbandon.ts`.)
2. **Lock order (PostgreSQL; every lock is a no-op on SQLite).** `sessions` row `FOR UPDATE` **<** a boundary's advisory lock **<**
   fact and job rows. The embedder takes `FOR KEY SHARE SKIP LOCKED` on sessions and `FOR UPDATE SKIP LOCKED` on rows, so it
   leaves an owner rather than waits; it holds nothing across a model call. The statement of the rule is the header of
   `packages/sessions/src/services/SessionEmbeddingDrain.ts`.
3. **The embedding claim lease.** `embedding_claims` (`owner_kind`, `owner_id`, `claimed_by`, `claimed_until`): one embedder per owner,
   taken in the claim's unit, released at the pass's end, expiring by the clock (`CLAIM_LEASE_MS`). A pass that outlives its lease
   may be duplicated, so the write is idempotent and the resolution re-checks under the lock.
4. **Visibility is always a database join, and the tenant is the host's.** `visibilityClause` (storage `repositories/Support.ts`) on the
   joined `sessions` row, in SQL, for brute force and for pgvector; no ranking in code over rows the join did not let through. No
   query, tool argument or caller names a tenant.
5. **Seams: screen and redact, and spend caps through `SideCall`.** Free text that is stored or shown goes through `env.screen` where the
   host has one; every model call that is not the turn's own (a node, the permission check, `Agent.operation`, the memory judge, the
   embedder) records its usage as the tenant's and obeys `maxOperationTokens` through `packages/agent/src/default/nodes/SideCall.ts`.

## Time boxes (480 minutes)

| # | Stop | Minutes | Cumulative |
|---|---|---|---|
| 0 | Orientation and contracts | 15 | 0:15 |
| 1 | Storage primitives: locks, visibility, vectors | 30 | 0:45 |
| 2 | Storage repositories of the embedder and memories | 45 | 1:30 |
| 3 | The journal and the edges | 40 | 2:10 |
| 4 | The embedding drain | 70 | 3:20 |
| 5 | Resolution, boundary, tombstones, forgetting | 45 | 4:05 |
| 6 | Memory writers, removers and session delete | 35 | 4:40 |
| 7 | The turn: state machine and close once | 60 | 5:40 |
| 8 | Read paths: history and memory search | 40 | 6:20 |
| 9 | The tools plugin and its tools | 45 | 7:05 |
| 10 | Side calls and spend caps | 25 | 7:30 |
| 11 | Write-up of findings | 30 | 8:00 |

Take a 15 minute break after stop 4 (it is the densest). If you are behind, drop in this order: stop 8 (read paths are the least
risky), the second half of stop 6, stop 10 except `SideCall.ts`.

---

## 0. Orientation and contracts (15 min)

Read: `docs/MEMORY.md` (the whole pipeline: extraction, writing, embedding, resolution, recall, tools; "Who sees what"),
`docs/specs/STORAGE_PORT_CONTRACT.md` (a service that "does not commit" keeps its row locks until the caller commits: the premise of every
lock question), the header of `packages/sessions/src/services/SessionEmbeddingDrain.ts` (194 lines in all, the header is the first 64).

Questions:
- Can you say in two sentences who writes a fact, who gives it a vector, and who decides which cluster it is in?
- Which units are short (committed inside the drain) and which are the caller's?

## 1. Storage primitives: locks, visibility, vectors (30 min)

| File | Lines |
|---|---|
| `packages/storage/src/orm/mikro/Unit.ts` | 273 |
| `packages/storage/src/orm/mikro/repositories/Support.ts` | 132 |
| `packages/storage/src/orm/mikro/VectorCodec.ts` | 32 |
| `packages/sessions/src/repositories/VectorIndex.ts` (port) | 70 |
| `packages/storage/src/orm/mikro/repositories/VectorIndex.ts` (brute force) | 113 |

Look for: `lockClause` (`update`, `skip` = `FOR UPDATE SKIP LOCKED`, `key-share` = `FOR KEY SHARE SKIP LOCKED`; nothing when the dialect has
one writer); how statements on one connection are serialised; `visibilityClause` and what it does for each `Visibility`; that the
Float32 codec round-trips (little-endian, `bytea` on PostgreSQL) and rejects a wrong size; that brute-force `nearest` uses the same
candidate SQL as pgvector would.

Invariants: 4 (visibility is a join); 2 (the clause strings are the only place a lock is spelled).

Pinned by: `tests/sessions/VectorCodec.test.ts`, `tests/sessions/VectorIndex.test.ts` with `tests/sessions/VectorIndexContract.ts` (ranking,
tenant bound, visibility, remove, run against brute force and, with Docker, pgvector in `tests/sessions/VectorIndexPgvector.test.ts`),
`tests/bdd/features/fake/storage_search_scan.feature`, `tests/bdd/features/fake/storage_postgres.feature`.

Checklist:
- [ ] Is there any raw SQL over `session_vectors`, `session_memory` or `turn_edges` that does not join `sessions` and filter the tenant?
- [ ] Is every `FOR UPDATE` clause one of the three the lock order knows?
- [ ] Does anything outside `Unit.ts` open a transaction of its own?

## 2. Storage repositories of the embedder and memories (45 min)

| File | Lines |
|---|---|
| `packages/storage/src/orm/mikro/repositories/Embeddings.ts` | 530 |
| `packages/storage/src/orm/mikro/repositories/Memories.ts` | 580 |
| `packages/storage/src/orm/mikro/repositories/Sessions.ts` | 212 |
| `packages/storage/src/orm/mikro/repositories/PgvectorIndex.ts` (skim) | 135 |
| ports: `packages/sessions/src/repositories/Embeddings.ts`, `Memories.ts`, `Jobs.ts` | 175, 237, 53 |

Look for: in `Embeddings.ts`, `claim` (`SKIP LOCKED`, attempts under the cap, `unclaimed` and `takeClaims` for the lease, `releaseClaims`),
the attempt upsert (state flips to `given_up`), `enqueue` reset rules, the write (delete and insert by key), `dropOwners` (there is no
foreign key from a vector to its owner: **every remover must call it**). In `Memories.ts`, `claimUnembedded` (the implicit queue and the
lease), `lockBoundary` (advisory xact lock), `neighbours` (bounded by `NEIGHBOUR_SCAN_BOUND`, says when it cut) and `sameStatement` (an
indexed hash lookup), `requeue`, and the targeted writes that replaced the full-row save. In `Sessions.ts`, `holdKeys` and the `delete`
cascade by table name.

Invariants: 2, 3, 4.

Pinned by: `tests/sessions/MemorySafety.test.ts` (tenant scope, bounded neighbours, a stale copy never overwrites, a claim on an
owner, a vector of the current model), `tests/sessions/EmbedderLocks.test.ts` (PostgreSQL only: nothing held across a model call, no
cycle), `tests/bdd/features/fake/storage_search_embed.feature`, `tests/bdd/features/fake/storage_mikro.feature`.

Checklist:
- [ ] List every path that deletes a fact, an edge or a summary. Does each one drop its vectors and job?
- [ ] Is a claim's lease taken in the same unit as the select (under the row locks), and cleared when expired?
- [ ] Can `neighbours` or `sameStatement` return a fact of another boundary?
- [ ] Which writes are full-row `UPDATE`s of a row that someone else may hold?

## 3. The journal and the edges (40 min)

| File | Lines |
|---|---|
| `packages/sessions/src/SessionJournal.ts` | 473 |
| `packages/sessions/src/JournalProjection.ts` | 229 |
| `packages/sessions/src/JournalHeartbeat.ts` | 189 |
| `packages/sessions/src/JournalPolicy.ts` | 55 |
| `packages/sessions/src/JournalState.ts` | 15 |
| `packages/sessions/src/Journal.ts` (shim) | 13 |
| `packages/sessions/src/TurnEdges.ts` | 102 |
| `packages/sessions/src/TurnCause.ts`, `TurnEvents.ts`, `Trace.ts` (skim) | - |

Look for: one event = one transaction with a `(turnId, seq)` marker, so a redelivered event is a no-op; a failed journal rolls back, rethrows and
refuses every later event; the projection writes facts with **no vector and no job** (the queue is implicit), the first edge with its
edge job, the turn summary with its job, in the same transaction as the event; `maxItems` supersession; the heartbeat that learns a
sweeper closed the turn (`abandoned`) so nothing more is written into it; `put` in `TurnEdges.ts` is idempotent (an unchanged pointer is a
no-op, a changed one drops its old vectors and job and enqueues again).

Invariants: 1 (a closed turn takes no more events), 5 (titles and turn summaries go through `redactedText` with the scope's screen).

Pinned by: `tests/sessions/JournalCommit.test.ts` (one event one transaction, redelivery, rollback, heartbeat), `tests/sessions/JournalPins.test.ts` (the
facts and summary a record projects, the beat), `tests/bdd/plugins/SearchJournal/Search.feature`, `tests/bdd/plugins/SearchAudit/Edges.feature`.

Checklist:
- [ ] Is there an event that writes a queue row (job) without its owner row, or the reverse, in two transactions?
- [ ] After `abandoned`, which writes can still happen?
- [ ] Which stored free text does not go through the screen (see "Known open items")?

## 4. The embedding drain (70 min; take your time)

| File | Lines |
|---|---|
| `packages/sessions/src/services/SessionEmbeddingDrain.ts` (header is the rule book) | 194 |
| `packages/sessions/src/services/SessionEmbeddingOutcome.ts` | 126 |
| `packages/sessions/src/services/SessionEmbeddingFacts.ts` | 173 |
| `packages/sessions/src/services/SessionEmbeddingJobs.ts` | 281 |
| `packages/sessions/src/services/SessionEmbeddingModel.ts` | 234 |
| `packages/sessions/src/services/SessionEmbedding.ts`, `SessionMemoryEmbedding.ts` (shims) | 26, 7 |

Order: `Drain` (`embedPending`, `drainEmbeddings`, `requeueEmbeddings`, `releaseClaims`) -> `Outcome` (constants: `MAX_INPUTS_PER_PASS` 256,
`CLAIM_LEASE_MS` 10 minutes) -> `Model` (`profileOf`, `callModel`, `vectorsOf` with batching, overflow split to `MAX_SPLIT_DEPTH`, and
`STOP_AFTER_FAILURES`; `attempt`) -> `Facts` (`embedFacts`, `writeFactVectors`, `resolveAll`) -> `Jobs` (`planEdge`, `embedJobs`).

Look for, in this order: (a) claim unit: oldest owners read `FOR UPDATE SKIP LOCKED`, the lease taken, the unit ends; (b) **no unit and
no lock open during the model call**, and the usage row committed at once in its own unit, so a billed call is recorded whatever
happens next; (c) the write unit: sessions' keys (`FOR KEY SHARE SKIP LOCKED`, id order) then rows (`FOR UPDATE SKIP LOCKED`), keep
only owners that still exist unchanged, write vectors and attempts; (d) each fact resolved in a unit of its own. Attempt accounting:
an owner is charged only for what was sent to the model and came back with no vector; a skipped input is a note, not a failure; a model
that is down charges the two oldest owners, never the batch. An owner is `done` only when every non-skipped (part, chunk) key has a vector
of the pass's model; the old model's vectors are deleted only then.

Invariants: 2, 3, 5 (usage is the tenant's, purpose `memory_embedding`, `NO_SESSION`).

Pinned by: `tests/sessions/EmbedderLocks.test.ts`, `tests/sessions/MemorySafety.test.ts`, `tests/bdd/plugins/SearchE2E/Embedder.feature`, `NoEmbedder.feature`,
`tests/bdd/plugins/SearchAudit/Chunking.feature`, `tests/bdd/plugins/Memory/Lifecycle.feature`, `tests/bdd/plugins/SearchEmbed/` (the whole folder), `tests/bdd/features/fake/storage_search_embed.feature`.

Checklist:
- [ ] Draw the unit boundaries of one pass on paper (claim, embed, write, resolve). Is any lock held across an `await` on the model?
- [ ] What happens if the process dies between the claim and the write? Between the model call and the write? (Rolled back or re-claimed after the lease; the billed call is recorded.)
- [ ] Can two embedders write a vector for one owner? What makes the write idempotent?
- [ ] Is every `catch` in the pass either a recorded attempt or a rethrow?
- [ ] Does a failed owner ever starve the ones behind it (the claim order, the attempt cap)?
- [ ] After a model change (`requeueEmbeddings`), can an old-model vector survive?

## 5. Resolution, boundary, tombstones, forgetting (45 min)

| File | Lines |
|---|---|
| `packages/sessions/src/services/SessionMemoryResolution.ts` | 613 |
| `packages/sessions/src/MemoryBoundary.ts` | 105 |
| `packages/sessions/src/MemoryTombstones.ts` | 154 |
| `packages/sessions/src/services/SessionMemoryForget.ts` | 206 |

Look for: `resolveMemory` order (tombstone check `buried`, same statement, neighbours, the judge `askJudge` with **no lock and no unit
open**, then the boundary's advisory lock and the writes in one short unit, re-checking the equal statements and nearest clusters, and
deferring when a new cluster appeared); `resolveAll` and `resolveMemoriesByStatement` take advisory locks in ascending key order;
`supersede`, `join` and `carryTags` (the places that write other facts' rows); `reinstate` (writes other sessions' facts);
`ResolveContext` (the per-pass allowance `maxOperationTokens`); `memoryBoundaryLockKey` excludes the session types and includes the team
(a collision only over-serialises).

Invariants: 2 (advisory < rows; no wait against the order), 4 (the boundary is read as the tenant's types' visibilities are now), 5
(judge text through `env.screen`, usage purpose `memory.resolve` (the operations table's id) as the tenant's, allowance enforced; a judge that fails is an attempt, not a failure).

Pinned by: `tests/sessions/MemoryJudge.test.ts`, `tests/sessions/MemorySafety.test.ts`, `tests/sessions/EmbedderLocks.test.ts`, `tests/sessions/MemoryRanking.test.ts`,
`tests/bdd/plugins/Memory/Memory.feature`, `tests/bdd/plugins/SearchE2E/Isolation.feature`.

Checklist:
- [ ] Every write to a fact row in this file: is the row locked, or written by a targeted column update with a version check?
- [ ] Can a cluster of one boundary be written without that boundary's advisory lock?
- [ ] Is a person's fact ever superseded by an extracted one?
- [ ] Does a tombstoned statement come back through any path (resolve, import, edit)?
- [ ] Is the judge ever called while a unit is open?

## 6. Memory writers, removers and session delete (35 min)

| File | Lines |
|---|---|
| `packages/sessions/src/services/SessionMemoryShared.ts` | 154 |
| `packages/sessions/src/services/SessionMemoryWrite.ts` | 150 |
| `packages/sessions/src/services/SessionMemoryRemove.ts` | 183 |
| `packages/sessions/src/services/SessionMemoryImport.ts` | 125 |
| `packages/sessions/src/services/SessionMemoryList.ts` | 75 |
| `packages/sessions/src/services/SessionMemoryAdmin.ts` | 243 |
| `packages/sessions/src/services/Sessions.ts` (`deleteWithFacts` only) | 422 |
| `packages/sessions/src/services/SessionMemory.ts` (shim) | 44 |

Look for: `memoryAndSession` (session lock first, then the fact lock); `addSessionMemory` and `editSessionMemory` (an edit is a supersession: new
fact with the old `clusterId`, vector copied only if the statement is unchanged, otherwise the embedder embeds it); `removeEverywhere`
(session `FOR UPDATE` -> advisory -> `lockEach` skip-locked in id order -> `memory_busy` if a member is held -> delete, `recordRemoval`,
bury, `reinstate`); `deleteWithFacts` (a deleted session reinstates facts its facts had superseded); the `Admin` check before a
cross-session removal.

Invariants: 2 (this is the "ops" side of the order), 4.

Pinned by: `tests/sessions/MemoryWrites.test.ts`, `tests/sessions/MemorySafety.test.ts`, `tests/bdd/plugins/Memory/Lifecycle.feature`, `tests/bdd/plugins/SearchE2E/WholePath.feature`.

Checklist:
- [ ] Does any writer lock a fact row before the session row?
- [ ] Is every removal followed by `dropOwners` for its vectors and `reinstate` for what it had superseded?
- [ ] Can a caller edit or remove a fact of a session they cannot administer?

## 7. The turn: state machine and close once (60 min)

| File | Lines |
|---|---|
| `packages/sessions/src/records/Turn.ts` (the states and predicates) | 239 |
| `packages/sessions/src/services/TurnTypes.ts` | 34 |
| `packages/sessions/src/services/TurnRequest.ts` | 103 |
| `packages/sessions/src/services/TurnStart.ts` | 158 |
| `packages/sessions/src/services/TurnExecute.ts` | 354 |
| `packages/sessions/src/services/TurnAgent.ts` | 55 |
| `packages/sessions/src/services/TurnClose.ts` | 275 |
| `packages/sessions/src/services/TurnAbandon.ts` | 176 |
| `packages/sessions/src/services/SessionTurns.ts` (`startTurn`, `executeTurn`) | 221 |
| `packages/sessions/src/services/TurnRunner.ts` (shim; its header describes steps 1 to 8) | 53 |
| `packages/sessions/src/services/SessionRecovery.ts`, `SessionCancel.ts` (skim: the other writers of a turn's end) | - |

Order: the header of `TurnRunner.ts`, then `TurnStart` (`ensureCanRun`, `createTurn`), `TurnExecute` (`runTurn`, `executeClaimed`:
claim, prepare, build, loop, close), `TurnClose` (`close`, `closeOnceMore`, `suspend`, `takenOver`), `TurnAbandon` (`failed`, `endEdges`).

Look for: the turn row and its timeline slot committed before the loop (`pending` or `running` guards the session); the claim is one atomic
update (`Turns.claim`); `close` leaves a turn another worker or a sweeper already closed ("its word stands"); `closeOnceMore` on a lost
connection; every throw ends in `failed` (or `canceled` for `StoppedIterating` and `AbortError`); `endEdges` writes the edges and, with no
embedder, `resolveMemoriesByStatement`; `afterTurnEnded` drains the queue.

Invariants: 1 (all of it), 2 (`loadSession` with a lock is where an op queues behind the embedder's key-share: it skips, so it never waits on you), 5 (`writeCause` with `env.screen`).

Pinned by: `tests/sessions/ServicesCTurns.test.ts`, `tests/sessions/ServicesCDurability.test.ts` (cancel from any process, recovery, approvals), `tests/sessions/ServicesCSteer.test.ts`,
`tests/sessions/TurnRunnerPins.test.ts` (request round trip, why a turn ended, cost budget, stopped iterating, timed out), `tests/sessions/SubAgentSessions.test.ts`, `tests/sessions/SubAgentUnits.test.ts`,
`tests/agent/Turn.test.ts`, `tests/bdd/features/fake/jobs.feature`, `tests/bdd/features/fake/budget.feature`.

Checklist:
- [ ] Draw the state machine from `records/Turn.ts` and find every writer of `state`. Does each guard on the state it expects?
- [ ] Which two closers can race (a run's own close, a sweeper, a cancel, a takeover by another worker)? What does the loser do?
- [ ] Is there a path from a thrown error to the end of `executeClaimed` that leaves the row `running`?
- [ ] A turn is `pending` and its process dies: is it claimable, and by whom?
- [ ] Does the child-session unit of a sub-agent (`SessionSubAgents.ts`, 227) ever share a unit with its lead's?

## 8. Read paths: history and memory search (40 min)

| File | Lines |
|---|---|
| `packages/sessions/src/services/SessionHistorySearch.ts` | 394 |
| `packages/sessions/src/services/SessionMemorySearch.ts` | 380 |
| `packages/sessions/src/search/Rank.ts` | 129 |
| `packages/sessions/src/search/Grep.ts`, `GrepWorker.ts` | 152, 32 |
| `packages/sessions/src/search/RelevanceFloors.ts` (only check it is documented) | 41 |
| `packages/storage/src/orm/mikro/repositories/Search.ts` | 172 |

Skip: `search/Glob.ts`, `Snippet.ts`, `Terms.ts`, `Modes.ts` (pure, tested).

Look for: the tenant and `visibilityClause` in SQL; `exclude_session_ids` only narrows;
the scan is bounded and says `truncated` (with pgvector it ranks the whole candidate set and `truncated` is always false); the regex
runs in a killable worker with a timeout; a query that cannot be embedded degrades to full text and says `semantic: false`.

Invariants: 4.

Pinned by: `tests/sessions/HistoryScan.test.ts`, `tests/sessions/HistoryHydrate.test.ts`, `tests/sessions/RelevanceFloors.test.ts`, `tests/sessions/MemoryRanking.test.ts`,
`tests/bdd/plugins/SearchQuery/Isolation.feature`, `tests/bdd/plugins/SearchQuery/HistoryModes.feature`, `tests/bdd/plugins/SearchAudit/RegexBound.feature`.

Checklist:
- [ ] Find one query per search mode and read its `WHERE`: tenant, visibility, owner or scope. Is any of the three missing?
- [ ] Can a caller widen what the host's access policy allows with an argument?

## 9. The tools plugin and its tools (45 min)

| File | Lines |
|---|---|
| `packages/plugin-tools/src/Memory.ts` (the plugin that mounts the four tools) | 117 |
| `packages/plugin-tools/src/Runtime.ts` | 55 |
| `packages/plugin-tools/src/Builtin.ts`, `Delegates.ts`, `Local.ts`, `index.ts` | 32, 23, 26, 9 |
| `packages/sessions/src/SearchTools.ts` (`memory_search`, `memory_read`, `session_search`, `session_read`) | 294 |
| `packages/sessions/src/MemoryLookup.ts` | 196 |
| `packages/sessions/src/MemoryQuery.ts` (the scope and access schemas) | - |
| `packages/sessions/src/services/SessionMemoryRead.ts` | 144 |
| `packages/sessions/src/services/SessionHistoryRead.ts` | 477 |

Look for: the plugin's options schema is strict; the tenant is the plugin's (or the `tenant` seam's), the caller is the tool call's, and
**neither is a tool argument**; `scope` only narrows; `memory_read` re-checks tenant, scope and type visibility for the fact, every
cluster member and every history version; `session_read` bounds its text; the embedding model comes from the `embedding` seam, not an
option, and a change of the seam re-applies the plugin; tool names and arguments are snake_case; errors reach the model as tool
failures, never as a stack.

Invariants: 4, 5.

Pinned by: `tests/bdd/plugins/SearchTools/Isolation.feature`, `MemoryRead.feature`, `SessionRead.feature`, `Schemas.feature` (`tests/bdd/plugins/SearchTools/SearchTools.bdd.test.ts`),
`tests/bdd/plugins/SearchToolsMcp/Mcp.feature` (the same tools over the local MCP endpoint), `tests/bdd/plugins/Memory/Tool.feature`, `Recall.feature`,
`tests/bdd/plugins/ToolsSkillsSeams/` (the plugin set), `tests/bdd/ToolNamingSteps.ts`, `tests/guards/PublicSurface.test.ts` (what `plugin-tools` exports).

Checklist:
- [ ] Try to read another tenant's, another owner's or an out-of-scope fact by id through `memory_read`. Which check refuses it?
- [ ] Is a screen applied to what these tools return to the model? (It is not today: see "Known open items".)
- [ ] Is there any argument a model can pass that reaches SQL, a path or a regex without a bound?

## 10. Side calls and spend caps (25 min)

| File | Lines |
|---|---|
| `packages/agent/src/operations/RunOperation.ts` (the one way a side call runs: settings, chain, allowance, run record) | 403 |
| `packages/agent/src/default/nodes/SideCall.ts` | 98 |
| `packages/agent/src/default/nodes/AspectNode.ts`, `FactExtraction.ts`, `MemoryRecall.ts` | 143, 58, 131 |
| `packages/agent/src/default/nodes/Approval.ts` (the permission check as `permission.check`; skim) | 554 |
| `packages/sessions/src/services/SessionSideCalls.ts` (the side calls the session starts) | 157 |

Look for: `capSpent` (the allowance, with the batch's running spend), `sideCallBlocked` and `sideCallFailed` (a spent allowance makes no
call: success, or failure when the node is `required`), `sideOptions`; every node is a thin wrapper on `runOperation` and leaves its record;
a failed side call is `operation.failed` (one event carrying the run and its attempts) and the turn goes on; the same applies to the memory judge (stop 5) and the embedder.

Invariants: 5.

Pinned by: `tests/agent/RunOperation.test.ts` and `tests/agent/OperationAspects.test.ts` (the chain, a spent allowance makes no call, a failure is a failed run), `tests/agent/PermissionCheck.test.ts`,
`tests/agent/DefaultApproval.test.ts`, `tests/agent/Run.test.ts`, `tests/sessions/MemoryJudge.test.ts`, `tests/sessions/OfferingCost.test.ts`.

Checklist:
- [ ] List the model calls of the whole system that are not a turn's own. Does each go through `SideCall.ts` or record usage as the tenant's?
- [ ] Is a cost budget (`maxCostUsd`) reachable by a call that has no priced offering (`costUsd: null`)?

## 11. Write-up (30 min)

For each finding: stop number, file, the invariant (1 to 5), a repro or the line of reasoning, and whether it is PostgreSQL only
(no SQLite run can show a lock problem). Check your list against "Known open items" first.

---

## How to run the tests visibly

Follows "Running commands: visible progress, no stale waits" in `AGENTS.md`. Concretely:

```sh
# the fast invariants (naming, vocabulary, package layers, schema spelling): seconds
bun run test:guards

# one file, with the verbose reporter; Windows PowerShell or Git Bash alike
bun test tests/sessions/MemorySafety.test.ts

# anything that may take more than 20 seconds: background, a log, read the tail every 30 to 60 seconds
bun test tests/sessions tests/agent --timeout 120000 > .work-review.log 2>&1 &
tail -n 20 .work-review.log        # repeat; a log that has not grown for 2 minutes is stale: stop it and say so

# the embedded PostgreSQL files (EmbedderLocks and the postgres scenarios): one run at a time
bun test tests/sessions/EmbedderLocks.test.ts

# the pgvector files need Docker (or `wsl docker`), or PGVECTOR_URL; without them they skip with a warning
bun test tests/sessions/VectorIndexPgvector.test.ts

# types, and the docs against the tree
bunx tsc --noEmit -p .
bun run docs:check
```

Rules: run one full `bun test` at a time (the PostgreSQL scenarios use an embedded server and clash with a second run); name containers you start
`agent-harness-test-pgvector-<id>` and remove them; never stop processes you did not start; say in your notes which step went stale.

## Known open items

What the wave 1 and wave 2 hand-backs left on purpose or could not close. Not findings: do not spend review time rediscovering them, but do
say if you disagree with how they were left.

- **Screen coverage gaps.** The screen (`env.screen`) covers a turn's `causeDetail`, the journal's titles and turn summaries, the
  feed lines `followTurn` shows (`screenedLine`), the stored session titles and the memory judge's text. It does not cover what the four search
  tools return to the model (`SearchTools.ts`, `SessionHistoryRead.ts`, `SessionMemoryRead.ts` apply no screen).
  A host that needs PII out of search results screens at the source, today.
- **Library deep imports ratchet.** Programs outside the repository can import entries only, but the library packages still import each other's
  internals: 1015 statements in 38 files, recorded per pair of packages in `tests/guards/ratchet-exceptions.json`. It may only shrink
  (`tests/guards/PublicSurface.test.ts`). The next step is to widen entries and run `scripts/PublicImports.ts` on one library package at a time.
- **Live demos still on `createSessionEnv`.** `examples/LiveEscalation.ts` and `examples/LiveSession.ts` build their environment by hand
  instead of `createHost`; `createSessionEnv` stays public for unit tests (docs/HOST.md). Moving them is a mechanical change.
- **The `agent` public root is large.** `packages/agent/src/index.ts` is 216 lines (49 export statements), against 37 lines for `sessions`.
  It was widened to make the codemod possible; it wants a second pass that moves rarely used names to named sub-entries (docs/PUBLIC_API.md).
- **pgvector limits on the development machine.** Docker runs inside WSL; a statement with a parameter of 16 KB or more costs a constant
  ~40 ms through its localhost forwarding, so a 1536-dimension put costs about 50 ms (1024 dimensions, about 3 ms, is fine). It
  shows on the client, not in the SQL, and was not measured on a real network. HNSW holds at most 2000 dimensions; rows written before the
  extension was installed have no `embedding` and are never candidates; a custom `schema` was not tested (docs/MEMORY.md, "pgvector").
- **PostgreSQL-only behaviour.** Every lock is a no-op on SQLite and libSQL, so the lock order is checked only by
  `tests/sessions/EmbedderLocks.test.ts` and the postgres scenarios; they use two or three units, not a load.
- **A search index backfill was tried and removed.** A repair for edges or summaries whose job was lost does not exist; facts need none (the
  queue is implicit).

## Where the old report is still useful

[investigations/07-review-readiness.md](specs/investigations/07-review-readiness.md) section 3 lists 26 defects of `d59f063`. Use it as a list of places
to look twice (the resolver's reads, the remove-everywhere lock sequence, the embedder's attempt accounting); each has been addressed in some form, and the
tests named at stops 2, 4 and 5 are the proof to read.
