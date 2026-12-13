# 07 - Human-review readiness and skeptical review (agent-harness @ d59f063)

Read-only. Scope read in full: SessionEmbedding, SessionMemory, SessionMemoryResolution, SessionMemoryForget, SessionMemoryRead, SessionMemoryAdmin,
SessionMemoryEmbedding, SessionHistorySearch, SessionHistoryRead, SessionSearchBackfill, SessionSubAgents, Support, Journal, TurnEdges, SearchTools,
MemoryLookup, MemoryTombstones, MemoryBoundary, search/{Rank,Grep,GrepWorker,RelevanceFloors,Modes}, plugin-tools/Memory.ts, repositories
{Embeddings,Memories,Search,Sessions}.ts, Unit.ts (lockClause), Support.ts (visibilityClause), TurnRunner.ts lines 380-1135 only. Not read line by line:
Glob/Snippet/Terms, SessionRecovery beyond the edge/backfill hooks, the other 40 service files, Trace.ts.
Paths below are relative to `packages/` unless stated. "PG" = PostgreSQL; on SQLite every lock is a no-op (Unit.ts:64-68), so every concurrency
finding below is PG-only and none of it can show in the SQLite/in-memory test runs.

---------------------------------------------------------------------------------------------------------------------------------------------

## 1. READING ORDER (one day)

Principle: read the contract files first (what is promised), then the writers, then the single piece of code with the scary concurrency
(SessionEmbedding + Resolution), then the readers. Do the PG lock sections with `Unit.ts:64-68` open in a second pane.

### Morning (about 4 h): "who writes what, and under which lock"

| # | File | Job / invariants (what to check while reading) |
|---|---|---|
| 1 | `docs/MEMORY.md` 30-72, 125-135 (30 min) | The promises: queue is implicit for facts, jobs for edges/summaries; lock order (line 66-69); "neighbour search is the same bounded scan" (line 135: FALSE, see H1). |
| 2 | `docs/specs/STORAGE_PORT_CONTRACT.md` 31-46 | "does not commit" services keep row locks until the caller commits (item 7): the premise of every lock finding here. |
| 3 | `storage/.../Unit.ts` 34-110 | `lockClause`: `skip` = FOR UPDATE SKIP LOCKED, `key-share` = FOR KEY SHARE SKIP LOCKED; `use()` serialises statements on one connection. Everything else assumes this. |
| 4 | `sessions/src/Journal.ts` 286-317, 655-707, 783-845 | One event = one transaction + `(turnId, seq)` marker (idempotent redelivery). Writes facts with NO vector and NO job (implicit queue), first edge + edge job, turn summary + job. Invariant: a fact/edge/summary row and its queue entry commit together. |
| 5 | `sessions/src/TurnEdges.ts` (102 lines) | `first`/`last` edge pointers; `put` is idempotent (`Embeddings.ts:88-100`: unchanged pointer = no-op, changed pointer drops old vectors + job and re-enqueues). |
| 6 | `storage/.../Embeddings.ts` (474) | Edge/vector/job repos. Key lines: `claim` 353-364 (SKIP LOCKED, `attempts < min(max,5)`), `recordAttempt` 366-392 (upsert; state flips to given_up), `enqueue` 331-347 (reset rules), `write` 208-220 (delete+insert by key), `scan` 287-301, `dropOwners` 50-55 (no FK: whoever deletes an owner must call it). |
| 7 | `storage/.../Memories.ts` (546) | `claimUnembedded` 141-157 (implicit queue), `lockBoundary` 172-176 (advisory xact lock), `neighbours` 263-282 and `sameStatement` 284-291 (H1), `requeue` 400-417, `search` 419-545, `save` 89-91 (full-row UPDATE: M1). |
| 8 | `storage/.../Sessions.ts` 36-48 and 186-234 | `holdKeys` (KEY SHARE SKIP LOCKED) and `delete` cascade by table name. |

### Afternoon (about 4 h): "the embedder, the resolver, the removers, the readers"

| # | File | Job / invariants |
|---|---|---|
| 9 | `sessions/src/services/SessionEmbedding.ts` (897; the one file to read slowly) | Order: header 1-30; `vectorsOf` 292-351 (batching, poison isolation, STOP_AFTER_FAILURES); `embedFacts` 393-471; `embedJobs` 577-750 (plans, bound 256 inputs, adaptive split, done/progress/failed); `embedPending` 759-794 + `failWithoutModel` 797-826; `drainEmbeddings` 837-855; `requeueEmbeddings` 861-876. Invariants: a pass is ONE unit; owner is done iff every non-skipped (part,chunk) has a vector of this model; untried inputs cost no attempt. |
| 10 | `.../SessionMemoryResolution.ts` (489) | `resolveMemory` 296-389 (advisory lock -> tombstone check -> same statement -> neighbours -> judge). Invariant: clusters of one boundary are only written under that boundary's advisory lock. Read 211-268 (`supersede`, `carryTags`) for the unlocked writes. |
| 11 | `.../SessionMemory.ts` 195-229, 298-327, 388-441, 467-573 | Writers: `memoryAndSession` (session lock, then fact lock), add/edit/remove and `removeEverywhere` (session -> advisory -> `lockEach` skip -> busy). |
| 12 | `.../SessionMemoryForget.ts` (213) | `everywhereOf`, `recordRemoval`, `reinstate` (writes other sessions' facts with no lock), `visibleTypes` (N+1). |
| 13 | `.../Sessions.ts` 360-392 | `deleteWithFacts`: reinstate facts that the deleted session's facts had superseded. |
| 14 | `.../SessionSearchBackfill.ts` (94) | Resumable repair: `after` cursor, per-batch commit, `queueUnqueued`. |
| 15 | `.../SessionHistorySearch.ts` 134-312 + `storage/.../Search.ts` | Read path: tenant + `visibilityClause` in SQL, newest SCAN_BOUND candidates, rank in code. |
| 16 | `search/Rank.ts`, `search/Grep.ts` + `GrepWorker.ts` | cosine, RRF, relevance; regex in a killable worker. |
| 17 | `SessionHistoryRead.ts`, `SessionMemoryRead.ts`, `SearchTools.ts`, `MemoryLookup.ts`, `plugin-tools/src/Memory.ts` | Tool-facing wrappers; check the tenant/owner/scope checks (section 3, "access"). |
| 18 | `TurnRunner.ts` 400-780 only; `SessionSubAgents.ts` | Where the journal is built (edges: true), `endEdges` 755-775, and the child-session unit handling. |

### Skip (low risk or pure plumbing)
`search/Glob.ts, Snippet.ts, Terms.ts, Modes.ts` (pure functions, tested), `records/*`, `SessionMemoryTags.ts`, `RelevanceFloors.ts` (a table; only check
it is documented), `SessionHistoryRead.ts` bounded-text helpers 123-207 and the wire schemas, `TurnRunner` outside 400-780 and 985-1135,
`SessionSummaries.ts`, `Trace.ts`. `SessionMemoryEmbedding.ts` is 7 lines of re-exports.

---------------------------------------------------------------------------------------------------------------------------------------------

## 2. PER AREA: invariants, transactions, locks, failure and crash behaviour

### 2.1 Embedder (SessionEmbedding.ts + Embeddings.ts/Memories.ts)
Invariants
- A vector's owner exists: NOT enforced by FK; enforced by every remover calling `dropOwners`/`dropSessionOwners` (memories.remove:94, edges.put:97,
  removeOfTurn:163, Sessions.delete:202, requeue:415). Verified present for these paths; any new owner-deleting path must remember it.
- An owner is `done` only when every non-skipped (part,chunk) key has a vector of the pass's model (`embedJobs` 721-748). Old-model vectors are deleted
  only at that moment (731).
- Facts: no job row until a first failed attempt (`attempt` 377 -> `recordAttempt` upsert). A fact's job row is never marked `done`.
- Attempt accounting: failed input = 1 attempt for its owner; "untried" or "left" (cut by the 256 bound) = 0 attempts.

Transaction boundary
- `embedPending` runs in the CALLER's unit. `drainEmbeddings` commits after each pass (848). There is NO commit between the model calls and the
  writes inside a pass: the pass is claim -> holdKeys -> model calls (N network round trips) -> writes -> (facts) resolution incl. judge calls -> commit.
  The unit is therefore a PG transaction held open across network calls (flag: "transaction held across a model call", H2).
- Usage rows (`recordEmbeddingUsage` 250, `recordJudgeUsage` Resolution:365) are in that same unit: they commit/rollback with the pass (M7).

Crash mid-operation
- Crash/exception before commit: the whole pass rolls back (vectors, attempts, usage, resolution, supersessions). Facts/jobs stay claimable: safe and
  idempotent, but the provider already billed the calls (M7) and any attempt increments are lost (so a poison input that crashes the process is
  retried forever; there is no attempt charged before the call).
- Crash after commit: nothing special; next pass continues (per-chunk keys).
- Backfill/`unqueued` repairs jobs lost (edge/summary only). There is no repair for facts needing none (implicit queue).

### 2.2 Resolver (SessionMemoryResolution.ts)
Invariants: a boundary's clusters are mutated only holding `pg_advisory_xact_lock(hashtextextended(key,0))` (Memories.ts:172-176); locks taken in
ascending key order within a pass (`resolveAll` 477-510; `resolveMemoriesByStatement` 448); a tombstoned extracted fact is removed before anything else
(`lockAndBury` 274-289); only the fact's current boundary is read/written (the comment; code: `carryTags`/`supersede` also write other sessions' rows).
Transaction: same unit as the embedder pass; the judge call (345) happens WHILE the advisory lock and all claimed fact rows are held.
Crash: rolled back with the pass; fact remains `cluster_id null` and is re-claimed.

### 2.3 Memory writers/removers (SessionMemory.ts, Forget)
- add/edit/import/remove-single: `loadSession(lock)` (session FOR UPDATE) then fact `get(lock)` (blocking FOR UPDATE).
- removeEverywhere (535-573): session FOR UPDATE -> advisory(boundary) -> `lockEach` (SKIP LOCKED, id order) -> `memory_busy` if a member is held
  -> delete + `recordRemoval` + `bury` + `reinstate` (reinstate does unlocked reads then full-row saves).
- Edit = supersession: new fact (`clusterId = old.clusterId`, 423) + vector copied only if the statement is unchanged (428); otherwise the embedder
  embeds it and does NOT resolve it (needsResolving requires `clusterId === null`).

### 2.4 Lock order (PG). Who holds what, when
```
EMBEDDER pass (embedFacts / embedJobs / resolveAll)
  1. claim rows                FOR UPDATE SKIP LOCKED   (facts, or embedding_jobs)             [Memories.ts:153, Embeddings.ts:360]
  2. holdKeys(sessions)        FOR KEY SHARE SKIP LOCKED, id order  -> held until COMMIT        [Sessions.ts:44]
  3. model calls (embed)       network, ALL of 1+2 held                                          [SessionEmbedding.ts:236]
  4. writes: vectors, jobs     (no FK to owner; session_vectors.session_id FK -> KEY SHARE again)
  5. advisory(boundary_k)      ascending key order, xact-scoped                                  [Resolution:281]
  6.   neighbours()/sameStatement() full scan of boundary rows (no lock)
  7.   judge call (network)    advisory + 1 + 2 still held                                       [Resolution:345]
  8.   supersede(): get(member,{lock:true}) BLOCKING FOR UPDATE on other sessions' fact rows     [Resolution:221]
  9.   carryTags(): save(current) full-row UPDATE of an UNLOCKED row                             [Resolution:266]
  10. COMMIT (drain, one per pass)

TURN / OPS (startTurn, queue, drain-at-turn-end, jobs, answer, delete, settings, memory add/edit/remove/import)
  A. sessions row FOR UPDATE   (loadSession lock:true; see list in 2.5)   <- CONFLICTS with embedder's KEY SHARE (step 2)
  B. fact row FOR UPDATE (blocking)  (memories.get lock:true)              <- waits for embedder's claim (step 1)
removeEverywhere:  A -> advisory(boundary) -> lockEach(SKIP LOCKED) -> reinstate (unlocked reads, row UPDATEs, BLOCKING on any row an embedder holds)
Journal facts():   session FK (KEY SHARE) -> insert facts; maxItems: save(older) full-row UPDATE (blocks on an embedder-held row)
```
Consequences:
- Embedder never waits for an op that holds the session (skip locked): good. But the reverse is not true: every op in A waits for the embedder's whole
  pass, including its network calls, whenever that session has an owner in the batch (H2).
- Cycle candidates (not skip-locked, not ordered): (a) embedder E2 holds claimed row F (e.g. superseded fact with no vector after a requeue) and waits
  for advisory K; resolver E1 holds K and blocks on `get(F,{lock:true})` in supersede (221) -> deadlock, PG aborts one (M2). (b) removeEverywhere R holds
  K and its `reinstate` saves F while E2 holds F and waits for K (M2). Both need >= 2 workers; the first needs a requeue to have happened.
- Advisory key excludes session types, includes team: collisions only over-serialise, never under-serialise (fine).

### 2.5 What takes `sessions` FOR UPDATE (and so queues behind the embedder)
SessionTurns:78 (startTurn), QueueDrain:193 (drain at turn end), SessionQueue:194/247/357, SessionAnswers:57, SessionBranching:95/127, SessionEdit:45,
SessionGeneration:55, SessionRegeneration:51, SessionJobs:120 (job delivery), SessionSettings:127/195, SessionMemory:304/471/1018, Sessions:294/382
(delete).

### 2.6 Search read paths
- History: tenant (`e.tenant = ?`, `u.tenant = ?`) plus `visibilityClause` on the joined `sessions` row in SQL; policy.tenant mismatch refused;
  `visible.tenant` forced to the host tenant (SessionHistorySearch.ts:168). `exclude_session_ids` only narrows. Vector scan carries the same `visible`.
  No tenant/visibility hole found here.
- Memory search: `{tenant}` in every WHERE; type visibility (`whole`/`owned`) by audience; `ownSessionId` is host-only. `memory_read` re-checks tenant,
  scope and type visibility for the fact, every cluster member and every history version (SessionMemoryRead.ts:70-76,86,110): good.
- Reads are bounded to the newest 5000 rows (SCAN_BOUND) and say `truncated`; semantic ranking is computed in JS over JSON-parsed vectors.

---------------------------------------------------------------------------------------------------------------------------------------------

## 3. DEFECTS AND RISKS (skeptical)

Count: 3 high, 11 medium, 12 low. Evidence is reasoning from code unless a repro is given. None was executed against PG (no server in this read-only task).

### HIGH

**H1. Resolution reads the whole boundary per fact (unbounded memory/time) while the docs say it is bounded.**
`storage/.../Memories.ts:273` `neighbours` does `this.facts(this.inBoundary(boundary, exclude))` with no `limit`, then `vectorsOf` for ALL those ids (399-413 per
chunk of 400, JSON `vector` text parsed per row). `sameStatement` 289 also loads the entire boundary. Both run once PER resolved fact (`resolveMemory` 318,323), so a
batch of B facts against a boundary of N costs B*N rows and B*N*dim floats parsed, inside a transaction that holds the advisory lock.
Disagreement: `Memories.ts:7` ("nearest neighbours a cosine in code, over at most `MAX_SCAN` rows a search") and `docs/MEMORY.md:135` ("neighbour search is the same
scan"): the search (493) has `limit: MAX_SCAN`; neighbours does not.
Impact: a tenant with 100k active facts in one boundary and 1024-d vectors loads about 1 GB of vector JSON per resolved fact: OOM / minutes under the lock that blocks
every other resolver and removeEverywhere of that boundary.
Fix: push cosine pre-filter and `limit` into SQL (or apply the same newest-MAX_SCAN bound plus `normal_statement` column for sameStatement); cache the boundary
vectors once per pass in `resolveAll` instead of per fact.

**H2. The embedder holds session KEY SHARE + claimed rows + advisory lock across network calls; every `sessions FOR UPDATE` op waits for the whole pass.**
`Sessions.ts:44` + `Unit.ts:68` (`for key share ... skip locked`) held until the unit commits (SessionEmbedding.ts:402 facts, 625 edges/summaries; the pass commits at 848).
Inside the pass: embed calls (236, up to 256 inputs for edges/summaries, one batch per `inputsPerCall` for facts), then the judge (Resolution:345). FOR UPDATE on
`sessions` conflicts with KEY SHARE, so `startTurn`, the queue drain that runs when a turn ends (QueueDrain:193), job delivery (SessionJobs:120), memory ops and delete
(list in 2.5) block until that pass commits. The session that just ended a turn is exactly one with a fresh edge job, so it is likely in the next pass's batch.
Docs only claim the embedder yields to ops ("a session an op holds is left for the next call"), not the reverse; `STORAGE_PORT_CONTRACT` item 7 does not cover it.
Impact: p99 turn start/close latency = embedding pass duration (seconds to minutes with a slow or retrying model; STOP_AFTER_FAILURES allows 2 timeouts per pass).
Fix: split the pass: claim + plan + release (commit) -> model calls with no locks -> short second unit that re-claims/verifies and writes. Or take no KEY SHARE and rely on a
FK-free write (vectors already have no FK to the owner; the FK to `sessions` is the only reason for holdKeys). Never call the judge while holding the advisory lock:
judge first, then lock and re-check cluster membership.

**H3 (conditional on legacy rows). A fact with `tenant = null` wedges the whole embedder.**
`session_memories.tenant` is nullable (`EntitiesMemory.ts:25` `nullableText`; comments at SessionEmbedding.ts:266 and `MemoryTombstones.ts` "migration 005's nullable columns");
`session_vectors.tenant`/`embedding_jobs.tenant` are `text(...)` (NOT NULL by default in `EntitiesSearch.ts:60-ish`). `claimUnembedded` (Memories.ts:141) does not filter null tenant.
`embedFacts` writes `newSessionVector({tenant: fact.tenant})` (SessionEmbedding.ts:433-442) and `attempt(..., fact.tenant, ...)` (448): both violate NOT NULL on PG,
the statement aborts the transaction, the pass throws (the file claims it "never raises"), and since the oldest-first claim returns the same fact again the queue
never advances. Same in `failWithoutModel` 820 (owners map copies `fact.tenant`).
Repro (reasoning): insert a fact with tenant NULL, run `drainMemoryEmbedding`; the first `vectors.write` throws; repeat forever.
Fix: filter `m.tenant is not null` in the claim (and give null-tenant facts their own cluster path), or skip with a warning.

### MEDIUM

**M1. Lost update: full-row saves of rows read without a lock.**
`Memories.ts:89-91` `save` writes every column (`without(memory,"id")`). Callers saving rows they did not lock: `carryTags` (Resolution:253-268, `current` is any cluster
member, possibly another session's, read via unlocked `clusterMembers`), `reinstate` (Forget:204-209), Journal maxItems (Journal.ts:838-843). On PG READ COMMITTED an UPDATE waits for a
concurrent editor's lock then overwrites with the stale copy: e.g. a member edited/removed-superseded by `editSessionMemory` between the read and `save(current)` gets `supersededBy`
reset to null and the old statement back. Fix: lock rows (`lockEach`) before mutating, or UPDATE only the changed column (`tags`, `supersededBy`).

**M2. Deadlock paths the docs say do not exist.**
(a) `supersede()` takes a BLOCKING `FOR UPDATE` on cluster members (Resolution:221) while holding the boundary advisory lock; a second embedder that claimed that member (after `requeue`
drops vectors, `claimUnembedded` returns superseded/clustered facts with no vector, Memories.ts:147-151) and is queued on the same advisory lock closes the cycle.
(b) `removeEverywhere` holds the advisory lock then `reinstate` UPDATEs facts an embedder claimed (rows locked), while that embedder waits for the same lock.
PG kills one victim (40P01); the victim's whole pass/removal is lost. MEMORY.md:66-69 and Embedding header 25-27 assert "never a cycle". Fix: `lockEach` (skip) in supersede/reinstate and treat
skipped rows as "try later", or acquire row locks in a global id order before the advisory lock.

**M3. A transient "cannot resolve the model" burns attempts for a whole batch per pass and given-ups are permanent.**
`embedPending` 777-784 -> `failWithoutModel` 797-826 claims `embedding.batch` owners and charges each one attempt per pass; `drainEmbeddings` runs up to 20 passes, `maxAttempts` default 3
(`MemoryQuery.ts:256`). A capabilities()/registry hiccup of 3 passes gives up `batch` owners; 20 passes give up batch*20/3 owners. They stay given_up until a host calls `requeue*`.
Contrast the calling-model path, which deliberately charges nothing to untried owners. Fix: do not charge attempts for profile resolution failures (just return), or cap per drain.

**M4. During a model outage the same oldest owners are charged and given up while the rest are never tried.**
`STOP_AFTER_FAILURES = 2` (SessionEmbedding.ts:200, 324-348): the first two failing inputs (oldest owners) cost an attempt every pass until they are given_up; the pass then ends. Header comment 21-22
and `docs/MEMORY.md` say "the first retryable failure ends the calls" (code: second). Net: a long outage silently gives up the oldest owners two at a time. Fix: charge nothing on retryable provider failures
when a pass made no success at all (record `last_error` only), or add a circuit-breaker state in `embedding_jobs`.

**M5. Attempt limits are inconsistent: pending-forever jobs and a wrong status.**
`claim` filters `attempts < min(maxAttempts, 5)` (Embeddings.ts:361) and `claimUnembedded` the same (Memories.ts:154), but state flips to given_up only inside `recordAttempt` using the limit AT THAT TIME (374-384).
Lower `embedding.maxAttempts` later (config is per-call) and a `pending` job with attempts >= new limit is never claimed, never given up, never requeued (`requeue` only touches other-model or given_up, 406).
`Memories.ts:353` `embeddingStatus` compares against the constant 5, not the configured limit, so facts given up at 3 attempts are reported `pending`. Fix: one `isExhausted(attempts, cfg)`; make `claim` mark such rows given_up.

**M6. Sub-agent child unit leaks, and parallel delegates race on creating the `subagent` session type.**
SessionSubAgents.ts:88 opens `openUnit()` and 104-136 run `ensureSubAgentSessionType`, `createSession`, `startTurn`, `commit` OUTSIDE the `try/finally` that releases (144-157): any throw there leaks a PG connection
and leaves `escalating` open. `ensureSubAgentSessionType` (41-52) is check-then-insert in the child's own unit: two parallel delegates both see null, both insert, the second fails on PK/unique at commit and
its delegate run fails. Fix: wrap from line 88 in try/finally; make the type insert upsert-or-ignore / seed it at boot.

**M7. Billed model calls are not durable: usage and vectors commit only with the whole pass.**
`recordEmbeddingUsage` (250) and `recordJudgeUsage` (365) write into the pass unit. A later failure in the pass (deadlock M2, NOT NULL H3, connection loss) rolls back usage while the provider has charged: tenant spend is
under-reported and the next pass pays again. Also a poison input that crashes the process is never charged an attempt (attempts are only written at pass end). Fix: record usage in a separate small commit right after each call, and
write the attempt before calling for inputs flagged "last failed hard".

**M8. History search: semantic channel looks at a different candidate set than the word channel; `exclude_session_ids` is applied after the row limit.**
SessionHistorySearch.ts:184-186 reads the newest 5000 edge rows and 5000 summaries by `started_at`; `excluded` is filtered afterward (215), so the caller's own (newest) session can consume the budget it asked to exclude.
`vectors.scan` (271-278) is bounded by `embedded_at desc` and ignores timeline/edge/type/label/since/until/exclude filters and counts several vectors per owner: candidate rows whose vector falls outside that window silently
get `similarity = null`. `bound` flags only the candidate side. Fix: pass the same filters (or the candidate owner ids) to the vector scan; push `exclude` into SQL.

**M9. Read tools hold an open DB transaction across the query-embedding network call, and re-derive visibilities with N+1.**
`searchSessionMemory` does `visibleTypes` (DB, begins the txn) then `queryVector` (SessionMemory.ts:764-768); `searchSessionHistory` scans first, then embeds (SessionHistorySearch.ts:184 then 263). A slow model holds a pooled connection
and an old snapshot. `visibleTypes` (Forget:28-41) is `sessionTypes.list()` then 2 queries per type (`typeLayerFor`, Support:261) on every search/read: 1+2N queries per call.

**M10. Admin API takes a `caller` and never authorises it.**
`listMemoryTombstones`, `exportMemories`, `memoryEmbeddingStatus` (SessionMemoryAdmin.ts) accept `caller` but never call `allowed(...)`; only the tenant string scopes them. `exportMemories` returns EVERY fact of the tenant (all owners'
owner-visibility facts included) and tombstone hashes by boundary. Documented for export ("a host whose callers see less narrows"), but the misleading `caller` field invites a route wired without a check. Fix: require a `SessionAction`
(e.g. a new `AdminMemory`) or remove `caller` from the types.

**M11. An edit stays in the old cluster, so "remove everywhere" of an edited fact deletes other people's copies of the OLD statement.**
SessionMemory.ts:423 (`edited.clusterId = old.clusterId`, never re-resolved because `needsResolving` needs null cluster) + `everywhereOf` (Forget:80-116) takes every cluster member in the boundary. Edit "likes tea" to "allergic to nuts", then
remove everywhere: every session's "likes tea" copy is removed and tombstoned. Documented as design, but destructive for other sessions; at minimum confirm with `sessionMemoryMembers` (exists) before removing. Consider re-resolving edits whose
statement changed.

### LOW

- **L1 Comments vs code.** (a) Memories.ts:7 and MEMORY.md:135: neighbours "bounded" (H1). (b) SessionEmbedding.ts:21 "first retryable failure" vs `STOP_AFTER_FAILURES = 2` (200). (c) TurnRunner.ts:768 logs "the edges ... could not be written" when the failure may be the
  later `resolveMemoriesByStatement` (764) after edges were already committed (761). (d) SessionSubAgents.ts:91 mis-indented `const escalating` (a sign of a hand patch). (e) SessionEmbedding header "Nothing is capped" vs `MAX_INPUTS_PER_PASS` (cap per pass).
- **L2 `requeue` asymmetry.** Facts lose their vectors immediately (Memories.ts:400-417 `dropOwners`), so semantic search and resolution degrade tenant-wide until re-embedded; edges/summaries keep old vectors until replaced (Embeddings.ts:402-419,
  SessionEmbedding.ts:731). It also loads every stale id into memory.
- **L3 Adaptive split leaves stale coarse vectors** under colliding keys when a finer chunk of the same key later fails (SessionEmbedding.ts:703-717: `have` is edited in memory, DB rows stay), re-embeds already-embedded chunks of the part, and is not capped by
  `MAX_INPUTS_PER_PASS` (up to ~7 extra calls per overflowing input).
- **L4 Grep worker.** The start message (Grep.ts:100) has no ack: a compile error is posted without `id` and is consumed by `waiting.shift()` of the next batch, or dropped (`waiting` empty) leaving `pattern = null` and silent zero matches (GrepWorker.ts:20-24).
  `new Worker(new URL("./GrepWorker.ts", import.meta.url))` assumes a runtime that runs `.ts` workers (Bun); a Node build would fail at first grep. Also one Worker spawned per search.
- **L5 Backfill re-picks turns forever.** `turnsWithoutEdges` (Embeddings.ts:115-126) re-selects a turn that has a `first` edge and later non-"said" messages (step records only): `endsOfTurn` yields last == first (TurnEdges.ts:54), nothing is written, so each run looks at it again (cursor prevents a loop within one run). Likely, not reproduced.
- **L6 Tombstone vs person's add race.** `saidAgain`/`clear` (SessionMemory.ts:330-335) takes no advisory lock, `removeEverywhere` (545) buries after; interleaved, a tombstone can outlive the person's add. Effect limited to extraction being suppressed.
- **L7 Footgun default.** `requeueMemories(env, model, tenant = null)` (SessionEmbedding.ts:886) and `requeueEmbeddings` without tenant act on ALL tenants.
- **L8 Clock seam.** No `Date.now()`/`new Date()` found in the scanned files (all via `env.clock`/`unit.now()`): good. Timers are real: `sleepUntil` setTimeout (Journal.ts:176), `performance.now()` (Grep.ts:84-88); a fake clock does not drive the heartbeat.
- **L9 Swallowed errors.** `catch {}`: SessionSubAgents.ts:178 (cancel not recorded, justified), SessionJobs.ts:203 (rollback), TurnRunner.ts:1008 (stateOf, justified). Embedder: `callModel` 236 catches every exception as retryable (a programming error looks like an outage: logged, charged an attempt).
- **L10 Session delete with huge sessions.** `Sessions.ts:203-213` builds one `IN (?,?...)` of all turn ids per table: bound by parameter limits on very long sessions (no chunking, unlike Embeddings.ts `chunks`).
- **L11 Fact jobs never leave `pending`.** A fact that failed twice then succeeded keeps a job row `pending` with attempts 2 (no `markDone` for facts), so `statusCounts`/anything reading `embedding_jobs` for kind `memory_fact` is wrong; only `embeddingStatus` (vector absence) is right.
- **L12 Vector cost.** `vectorOf` parses `JSON.parse(row.vector)` for up to 5000 rows per kind per history search (Embeddings.ts:200,287) and `vectorsOf` per memory search; CPU and GC heavy at 1024-3072 dims. No index by design (documented), but no per-tenant size guard either.

### Checked and found sound (so the reviewer can skip)
- Memory/history/read tenant and visibility enforcement (SQL-level `tenant` + `visibilityClause`; empty `Visibility` = `false`, Support.ts `anyOf`); `memory_read` re-checks every returned row.
- Advisory lock sort order is consistent between embedder and `resolveMemoriesByStatement`; `removeEverywhere` skip-locks and refuses `memory_busy` rather than waiting for rows.
- `deleteWithFacts` reinstates facts of other sessions that the deleted session's facts superseded (Sessions.ts:376): the obvious dangling-supersededBy hole is covered.
- Journal idempotence: `(turnId, seq)` marker in the same commit; failed journal refuses later events.
- Edge/vector owner removal calls `dropOwners` on all current delete paths.

---------------------------------------------------------------------------------------------------------------------------------------------

## 4. MISSING TESTS (scenarios to add; all need a REAL PG with 2+ units, like `tests/bdd/features/fake/storage_postgres.feature`)

Existing: claim-skips-held-row tests (`storage_search.feature:121`, `storage_search_embed.feature:61`), single-process embedder/resolver scenarios, DenseText overflow. No test mentions `holdKeys`, `lockBoundary` concurrency, `reinstate` locking, `removeEverywhere` racing an embedder, or null-tenant facts.
1. **Turn start vs embedder pass (H2):** unit A runs an embedder pass over a fact of session S with a fake slow `embed`; unit B `startTurn(S)`; assert B completes within X ms (currently blocks until A commits). Also `queueDrain` at turn end.
2. **Resolver vs removeEverywhere vs requeue (M2):** after `requeueMemories`, two embedders + one `removeEverywhere` on the same boundary; run 50 randomised interleavings; assert no 40P01 and final invariants (no cluster of tombstoned statement, no dangling supersededBy).
3. **Null-tenant legacy fact (H3):** insert a tenant NULL fact; `drainMemoryEmbedding` must still embed the others and not throw.
4. **Resolution cost bound (H1):** boundary with 20k synthetic facts; assert `neighbours` reads <= MAX_SCAN rows (spy on row count) and a pass over 50 facts stays under a memory/time budget.
5. **Lost update (M1):** unit A `editSessionMemory` on a cluster member (holds lock) while embedder `carryTags` on the same cluster; after both commit, the edited fact must still be superseded / keep its statement.
6. **Capability outage (M3/M4):** `capabilities()` throws for 5 consecutive drains; assert no owner reaches given_up. Model down for 30 passes: assert owners beyond the first two are not charged and the first two are not given up without a success.
7. **maxAttempts lowered (M5):** job at attempts 4, config 3: assert it becomes given_up (or is claimed) and `embeddingStatus` agrees.
8. **Crash/rollback billing (M7):** force an exception after N model calls in a pass; assert usage rows for the N calls still exist, and the poison input's attempt is recorded.
9. **Sub-agent (M6):** two parallel delegates of one lead in a fresh DB; both succeed; a thrown `createSession` releases the opened unit (count leased connections).
10. **History search (M8):** a session with 6000 turns as the caller's own; `exclude_session_ids = [own]` must still return 5000 other-session candidates; timeline `active` with vectors only on `all` branches must not zero the semantic channel.
11. **Admin authz (M10):** a caller with no admin right calling `exportMemories` is refused.
12. **Resume/idempotence of drain:** kill the process (reject) between `embed` and commit; second drain re-embeds exactly once, usage rows one per call, no duplicate vectors.
13. **Edit then remove-everywhere (M11):** assert the documented outcome explicitly (so a behaviour change is deliberate).

---------------------------------------------------------------------------------------------------------------------------------------------

## 5. HOW TO REVIEW THIS IN A DAY: checklist

Setup (15 min): a PG schema you can run `tests/bdd/features/fake/storage_postgres.feature` against; open `Unit.ts:64-68` in a pane (lock vocabulary).
Hour by hour
1. 0:00-0:45 contracts: MEMORY.md 30-72/125-135, STORAGE_PORT_CONTRACT 31-46. Write down the 5 promises you will test (lock order, bounded neighbour scan, "never raises on the model", attempts semantics, no vector without an owner).
2. 0:45-2:15 write side: Journal (facts/edges/summaries), TurnEdges, `Embeddings.ts`, `Memories.ts`. For every `delete`/`save`: who locks the row first? For every owner delete: `dropOwners`?
3. 2:15-4:00 SessionEmbedding.ts top to bottom. For each `await`, note: in a txn? network? Which locks are held? What is charged as an attempt on every exit path (done / progress / failed / continue)?
4. 4:00-5:30 Resolution + SessionMemory removers + Forget. Draw the lock timeline of: resolver vs removeEverywhere vs editSessionMemory vs deleteSession. Find any `get` without `lock`, then a `save`.
5. 5:30-6:30 read paths: HistorySearch (+ Search.ts SQL), HistoryRead, MemoryRead, SearchTools. For each SQL: is `tenant` there, is `visibilityClause` there, is the row limit before or after the filters?
6. 6:30-7:15 SubAgents + TurnRunner 400-780 (`endEdges`, journal construction) + Backfill.
7. 7:15-8:00 run what you can: `rg "catch \{"`, `rg "new Date\("`, and the section 4 tests for H2/H3/M2 first. Decide go/no-go per finding.
Greps worth running: `rg "lock: true|lockClause|holdKeys|lockBoundary|lockEach"`, `rg "memories\.save\(|memories\.get\("` (is each save preceded by a locked get?), `rg "\.limit|limit:" Memories.ts` (is anything unbounded?).

### Ten questions for the author
1. Why does the embedder keep one transaction (and KEY SHARE on sessions) across model calls? Was a claim-commit / call / write-commit split considered, and what stops `startTurn` queuing behind a pass today?
2. `neighbours`/`sameStatement` have no limit but the docs say they are bounded: what is the largest boundary you tested, and with how many dimensions?
3. How do legacy facts with `tenant = null` behave in `embedFacts`/`failWithoutModel` given NOT NULL on `session_vectors`/`embedding_jobs`?
4. What is the intended policy when the model is unreachable or `capabilities()` throws: charge attempts, or wait? (Today: batch-wide give-up vs two-owners-at-a-time.) How does a given_up owner come back without a host calling `requeue`?
5. Which lock order do `reinstate`, `carryTags` and `supersede` follow relative to the embedder's claim, and why are they not `lockEach`/skip locked like `removeEverywhere`?
6. Why do `save()` calls write whole rows rather than the changed columns, given that some rows come from unlocked reads?
7. After `requeueMemories`, facts lose vectors at once while edges do not: intended? What does search return meanwhile, and what resolves during the migration window?
8. Edits keep the old cluster: should `removeEverywhere` of an edited fact take cluster-mates that still say the old statement?
9. Who schedules `drainEmbeddings`, `backfillSessionSearchIndex` and `resolveMemoriesByStatement` in production, how often, and what alerts on `pending`/`given_up` growth (note `embeddingStatus` uses the constant 5, not `maxAttempts`)?
10. Which of these concurrency claims is exercised by a test on real PG with two units: "never a cycle", "twin clusters never start", "a removal everywhere beats a resolving copy"? If none, why was SQLite (no-op locks) accepted as evidence?

---------------------------------------------------------------------------------------------------------------------------------------------

## 6. Priorities if the reviewer has only an hour
H3 (null tenant: 10 min to confirm with one INSERT), H1 (read `Memories.ts:263-291` and measure), H2 (read `Sessions.ts:44` + list in 2.5), then M2/M1 (draw the timelines in 2.4), then M3/M4/M5 (embedder policy), then M6/M10.
