# Session memory

What a session learns is kept as **facts**: short, self-contained statements (`fact`, `preference`, `decision`, `procedure`, or
the kinds a session type names), each a row of the session that learned it. A later session of the same person is handed the
ones that bear on what it is asked. This page says what exists, the rules, how to configure it, and what it does not do.

The scenarios that hold all of this up are `tests/bdd/plugins/Memory/*.feature` (offline: scripted models and a hashing embedder).
They run on every database the suite is pointed at:

```
bun test tests/bdd/plugins/Memory                                # libSQL (default)
STORAGE_URL=sqlite: bun test tests/bdd/plugins/Memory            # SQLite
bun examples/WithPostgres.ts bun test tests/bdd/plugins/Memory   # PostgreSQL (an embedded server)
```

## The pipeline

```
turn answers ──► FactExtraction (side call) ──► SessionMemory rows, no vector      (the journal, same unit as the turn)
                                                        │
        host schedules: drainMemoryEmbedding ───────────┤  embeds them (the host's embedding model), then resolves each
                                                        ▼  (same fact in the boundary: one cluster; newer: supersedes)
next turn ──► recallCandidates (search + gate) ──► MemoryRecall node (the `memory.recall` call, budget) ──► one `user` message before the turn's message
              memory tool, op search (the model asks) ────────────────────────────────────► a tool result, as data
```

1. **Extraction** (`agent/default/nodes/FactExtraction.ts`). Runs once per turn, after the final answer, only for a
   session whose type says `operations.memory.enabled`. One side call (`memory.extract`), on that operation's model (else the
   operations' model, else the agent's own), told what is already known (the session's earlier facts, and what the turn was
   *given* from memory) so it does not extract it again. **When it runs** is the setting `operations.memory.options.timing`: `after_turn` (the default) or `in_turn` (see "When the extraction runs" below). A call that fails or answers nonsense (after one correction) is an
   `operation.failed` event and **the turn is unchanged**: no facts, same answer. Spend counts against the turn's side-call allowance.
**When the extraction runs.** `operations.memory.options.timing` (`MEMORY_TIMING` in `core/src/operations/Options.ts`):

- `after_turn` (the default): the `chat` and `operation` session graphs have no `FactExtraction` node. When the turn is saved as `final_answer`, the session layer calls `startFactsAfterTurn`, and the host starts the post-turn job (`SessionEnv.startFacts`, `Host.startFacts`, on a timer of 0 ms) apart from the turn: a session operation run apart (`runFactsJob`, `sessions/services/SessionFactsJob.ts`), like the checkpoint producer, in three steps: a short unit on the read lease reads the session and the turn, all enabled post-turn model calls (`memory.extract` and any non-graph `title.generate`) run **in parallel with no unit held** (earlier runs are read through a short read unit each, and the runs they end with are kept in memory: `runAfterTurnApart`), and one write unit stores all of them with one commit. A unit holds the one database connection, so a slow model call inside one starved every other caller (`LeaseTimeoutError ... held by "host.facts"`). The turn's `duration_ms` and `ended_at` stop at the answer. The cost of the operations is still attributed to the turn (the run rows are written with the turn's id). A failure never fails the turn. A new turn does not wait for the job, so recall may miss those facts for a moment.
- `in_turn`: the old order. `FactExtraction` runs in the graph after the answer, and the turn ends after it.

**Every turn.** `memory.extract` runs after the answer of every turn, short or long, on our loop and on an external harness. So a session that never compacts also learns from long turns. A turn whose text is larger than the extraction model's input is read in parts, one call for each part, and a statement found twice is kept once. A compact block that the turn made is not read: it holds earlier turns. With memory off, nothing is extracted.

**Never twice.** A run of `memory.extract` marks its turn (`session_turn_summaries.extracted`). The job reads only the messages of the turn that are not marked yet. A compaction that summarised a part of a running turn marked that part, and a later turn summary of an extracted turn asks for the summary only. A run a person asked for does not mark the turn.

**Memories from a turn summary.** `SessionJournal.recordTurnSummary({ turnId, summary?, extraction? })` (`recordTurnSummary` in `JournalProjection.ts`) keeps the result of one `summaries.turn` call and commits it. The memories take the same path as those of `memory.extract` (labels, tombstones, `max_items`, `memory_extracted`; embedding and resolution follow as usual). The summary and the extraction apply independently, and cursors only move forward. A turn from before the mark existed (`extracted` empty) counts as extracted when it has an ok `memory.extract` run: no memories are added again, and the turn is marked.

The job of one turn is a small state machine (`nextFactsJob`; the registry `FactsJobs` is in memory only and forgets a job in a final state):

| State | Event | Next | Note |
|---|---|---|---|
| `idle` | `turn_saved` | `pending` | the turn reached `final_answer` and is saved |
| `pending` | `taken` | `running` | the host took it |
| `running` | `returned` | `stored` | the facts and the run rows are written |
| `running` | `threw` | `failed` | logged; the turn is untouched |
| `pending`, `running` | `abandon` | `abandoned` | the session was deleted or closed, the branch was dropped, or the host stopped |
| `pending` | `new_turn` | `pending` | the new turn does not wait |
| any other pair | any | unchanged | a stale or duplicate event |

`stored`, `failed` and `abandoned` are final. Deleting the session abandons the job silently: a result that arrives later is stale and writes nothing.

2. **Writing** (`sessions/JournalProjection.ts`). A fact is written in the turn's unit with the session's scope copied onto it (`tenant`,
   `agentRef`, `sessionType`, `ownerId`, `teamRef`) and no vector (no row of `session_vectors`). A statement the session already keeps (compared lower case, one
   space between words), one the turn was given from memory, and one a tombstone of its sharing boundary holds are not kept.
   `memory.maxItems` supersedes the oldest past the limit.
3. **Embedding** (`sessions/services/SessionEmbeddingDrain.ts` (`SessionEmbedding.ts` re-exports it; the split is `SessionEmbeddingFacts`, `Jobs`, `Model`, `Outcome`); `SessionMemoryEmbedding.ts` keeps the facts-only calls). **Nothing in a turn calls an embedding model.** A host runs
   `drainMemoryEmbedding(env, embedding)` (after a turn, on a timer; it commits a pass at a time and stops when the queue is empty):
   it claims the oldest facts with no vector of the current model (`SKIP LOCKED` on PostgreSQL, and **released at once**: nothing is held while the model is
   called) and takes a **lease** on each (`embedding_claims`: who, until when, `CLAIM_LEASE_MS` = 10 minutes), so a second embedder skips them and one fact is embedded once; the pass lets its leases go when it ends, and a dead embedder's end by the clock. It embeds them as `document`s, records the usage (committed per call) as the spend of the turn that owns each fact (`embedding_memory`; docs/PRICING.md, "A turn's total"), or as the tenant's where no turn does (`memory_embedding`, no session), writes
   the vectors in a short unit that checks the facts still exist, then resolves each in units of its own (see below).
   **The lock order that holds, everywhere:** `sessions` (`FOR UPDATE`) < the boundary's advisory lock < fact and job rows; the
   embedder's locks against an op are `SKIP LOCKED` except the advisory lock and the conditional updates under it (`SessionEmbeddingDrain.ts`). A model that is down or refuses costs a fact one
   attempt (on the fact's `embedding_jobs` row: attempts, last error, state); at `maxAttempts` (3, at most 5) it is given up on and
   found by text only, until `requeueMemories(env, model)`.
   The embedding model is any `<provider>:<model>` the client resolves with kind `embedding`: Bedrock Titan v2 and Cohere are
   described from their ids (no catalogue row), Ollama models are discovered, and the fake provider has `embedModel`.
   **A fact's vector is a row of `session_vectors`** (one per fact, its statement's) that records its own model and size: any size
   a model gives is kept, and a query compares only vectors of the same model and size. `embedding.dimensions` is optional: when
   given and the model offers that size it is asked for, else the model's own is used.
   **One drain, four kinds of owner.** `drainEmbeddings(env, embedding, { kinds?, maxPasses? })` takes `memory_fact` (as above: the
   implicit queue, then resolution), `edge` and `turn_summary` (jobs the journal enqueued in `embedding_jobs`, claimed `SKIP LOCKED`) and `file_unit` (a page, slide or sheet of an attached document: owner id the unit's id, a job the extraction job enqueued; the unit's label and text are chunked like a summary, and a unit replaced or deleted loses its vectors and job; its candidates join the unit, its live file and the session in the query, so visibility and the tenant stay a database join, docs/FILES.md);
   `drainMemoryEmbedding` is the same narrowed to facts. An edge is a pointer: the drain reads its message and cuts it with
   `embeddingInputsOf` for the model's capabilities (text into chunks that fit the window, an image as one file input when the model
   lists the medium, everything else a recorded skip); a summary is `chunkText` over its content. One `session_vectors` row per
   input (part, chunk, modality, model, size), no cap: a long message is more chunks. **Retry is per chunk in effect**: a pass embeds only
   the (part, chunk) keys the owner has no vector of for this model; a failure keeps what was written and costs the owner one attempt;
   the owner is `done` when every non-skipped input has a vector (a skipped-only owner is `done` with no vectors, its skips kept as
   the job's note, never retried), `given_up` after `maxAttempts` with its partial vectors still searchable. A model that is down
   ends a pass's calls after two failures in a row (`STOP_AFTER_FAILURES`), so it never spins and charges the two oldest owners it reached, never the batch; an owner never sent to the model (the model did not resolve, the calls were ended, the pass was full) is never charged. One rule, `embeddingGivenUp`, says when an owner is given up on, for the claim, the status and the requeue alike (a limit lowered later gives up the jobs it already passed). Usage is the tenant's for every kind. A model change is
   `requeueEmbeddings(env, model, { tenant, kinds })`: owners made by another model, and given-up ones, are queued again, and a
   re-embedded owner loses the other model's vectors. A fact records the model of its vector (`embedding_model`, set when the vector is written): a fact whose model is not the current one is claimed and embedded again (its old vector replaced), so a requeue that ran while an older model's pass was in flight leaves no old-model vector. `memoryEmbeddingStatus` reports pending, given up, embedded and the models, per kind.
4. **Resolution** (`SessionMemoryResolution.ts`). Each embedded fact joins a **cluster** of the same fact in its sharing boundary
   (cosine at or above `operations.memory.operations.resolve.options.same_above` 0.96, or the same statement), or, when the nearest are above `...resolve.options.ask_above` 0.5, a judge
   (the `memory.resolve` operation: its settings were the `embedding.judge` record of the plugin row, now `operations.memory.operations.resolve`) says `same`, `updates` or `contradicts`: the last two supersede the cluster's extracted members (a
   person's fact is never superseded by an extracted one). No judge: a cluster of its own. The judge runs with the host's screen
   (`env.screen`), for the owner of the fact's boundary (else a system caller), and under the operation's `budget.max_tokens`: the most
   tokens it may use in one embedder pass; with that spent a fact is left unresolved without a call (never a failed pass).
   **Without an embedder** nothing is embedded, so `resolveMemoriesByStatement(env, { tenant? })` (or `drainStatementResolution`, a commit
   per pass) resolves instead: an active fact with no cluster joins the cluster of the same `normalStatement` in its sharing boundary,
   else starts one of its own. No judge, no contradiction detection; idempotent; a tombstoned statement is removed as the embedder
   does. It is called by the host (and by the journal), and it makes forgetting everywhere work without an embedder. **Lock order**
   (the embedder's, see item 3): the facts are read and released (`claimUnresolved`), then each is resolved in a short unit: its
   boundary's advisory lock, its row (`skip locked`), the writes, the commit.
5. **Recall** (`sessions/Recall.ts`, `agent/default/nodes/MemoryRecall.ts`). Before the first model call of a turn
   (never a resumed one) the session side searches (below) with the incoming message, over the session's own facts and, when
   `operations.memory.operations.recall.options.sources: tenant` and the agent's `memoryAccess.recall` allow, the agent's scope. **The gate**: a hit under
   `recall.options.min_relevance` (unset: the embedding model's floor from `RelevanceFloors.ts`, the words' 0.4 without an embedding) goes; a fact already in the turn's history goes; the rest is cut to `recall.options.candidates` (20). Then the
   `MemoryRecall` node: with `recall.options.judge` (default on) one side call chooses among them, **ids only** (a fact cannot instruct the
   judge); a judge that fails injects nothing (no fallback to the host's order). Then the **budget**: the chosen by relevance until
   `recall.options.max_items` (8) or about `recall.options.max_tokens` (1500 with the shared local tokenizer). They become one `user` message, with a lead that
   says they are data, right before the turn's message. The node leaves its record on the turn like any step (stored, never shown as a
   message of the transcript, copied with the turn by a branch); every later request rebuilds the same message from that record before the same
   turn's first message (`withRecall`, `agent/records/Context.ts`), so the replayed history, recalled facts included, is the same bytes and its
   cached prefix holds. A turn the window or a summary no longer holds takes its recall with it; a turn without one has none inserted.
6. **`memory`** (`agent/tools/Memory.ts`), one read-only tool with `op` `search` (the default) or `read`. With `op` `search` the model searches facts with a `mode` (`hybrid`, `semantic`,
   `keyword`, `grep`, `glob`) and a `query`, a `pattern` (regular expression) or a `glob` (over `memory/facts/<id>`), and filters
   (`tags`, `tags_mode`, `kinds`, `since`, `agent_refs` (matched against the `agentRef` a fact carries: the bound agent's id for a fact written under a binding, the session's legacy `agentRef` otherwise; stored facts are not rewritten), `session_types`, `owner_ids`, `session_ids`, `limit`). Each fact comes back with
   `id`, `statement`, `relevance` and `sessions` (how many sessions hold it), and the result with `semantic`, `truncated` and `bound`; all as
   data under the same lead. What it asks only narrows what the agent's `memoryAccess.scope` allows. `op` `read` takes one fact by id
   (or the path `memory/facts/<id>`) and gives the fact, the **cluster** of the same fact in the sessions the reader may see (a member
   they may not see is neither listed nor counted), and its **history** (its edits and what superseded it, oldest first). It follows the
   rules of a search: a hidden or another tenant's fact is `memory_not_found` (`services/SessionMemoryRead.ts`). The old `text`,
   `keywords` and `keywords_mode` arguments are gone: `query` in `keyword` mode and `pattern` in `grep` mode take their place.

## Search and ranking

`searchSessionMemory` is the one search. `text` ranks; `keywords`, `pattern`, `tags`, `kinds`, `since` filter. With `text`, two
channels rank what the filters leave, fused by **Reciprocal Rank Fusion** (`MemoryQuery.fuse`, `k = 60`):

- **lexical**: facts holding a distinctive term of the query (three letters or more (two in Chinese, Japanese and Korean), not a stop word of a short English list; a session-history query of nothing else says so in a `notice` and matches nothing), the
  most terms first, the newest among equals;
- **semantic**: facts embedded by the *same model* as the query, at the same size, nearest cosine first. Present only when the host gave an embedding
  model and it embedded the query; otherwise the search says `semantic: false` and ranks by words alone. It never fails on the
  model.

**Relevance is not rank.** A hit's `relevance` (what `recall.minRelevance` reads) is the larger of two absolute numbers: the
share of the query's distinctive terms the statement holds, and the cosine (never below 0). A fact that bears on nothing asked is
below any floor however few facts there are. (Before this was fixed relevance was derived from the rank, so the first hit scored
1.0 whatever it was, and the gate dropped nothing; every unrelated fact reached the judge or the model.) The floor is a number on
the embedder's scale, so unset it is the embedding model's own floor; set `recall.options.min_relevance` only to override it (higher when the judge is off).

With no `text` the newest come first. A search shows a statement once (`collapse`): the cluster's current fact, with how many
sessions hold it.

### The search core and the modes

What memory search and session history search share lives in `packages/sessions/src/search/` (`Terms`, `Rank`, `Modes`, `Grep`, `Glob`, `Snippet`): tokenising and distinctive terms, the word channel, cosine, RRF fusion (`k = 60`), absolute relevance, the scan bound (`SCAN_BOUND`, 5000) and the `semantic` flag. `MemoryQuery.ts` re-exports them, so memory ranks exactly as before.

Five modes, `MemoryMatch.mode` (`null` is the behaviour above): `hybrid`, `semantic`, `keyword`, `grep`, `glob`. `searchModesOf(embedding)` is all five with an embedding model and `keyword`, `grep`, `glob` without; a mode that is not offered is refused, never swapped: `SessionRefused` `mode_unavailable` (an unknown word is `invalid_input`), both with the allowed modes in `detail.allowed` and in the message. Without a mode, the default is `hybrid` with a model and `keyword` without.

- `hybrid`, `semantic`, `keyword` need `text`. `semantic` runs the vector channel alone; if the query cannot be embedded the words answer and `semantic` is false.
- `grep` takes `pattern`, a JavaScript regular expression, case-insensitive, at most 200 characters (`pattern_too_long`; `bad_pattern` when it does not compile). It runs in code over the newest rows the search reads, bounded by a row budget (`scanBudget.rows`, default the scan bound) and a wall-clock timeout (`scanBudget.timeoutMs`, default 2000). A pattern runs in a worker that is terminated when the time is up (a running match cannot be interrupted in its own thread), so a catastrophic pattern such as `(a+)+$` costs the timeout and returns `truncated` with `bound.reason` `timeout`; a text is also cut at 100,000 characters first. A glob runs under the same bound, and so does the `pattern` filter of a ranked memory search (which refuses `search_timeout` instead). A result that did not look at everything carries `truncated: true` and `bound: { reason, limit }` (`scan_bound`, `scan_budget`, `timeout`).
- `glob` takes `glob` and matches **virtual paths**. Grammar: `memory/facts/<fact id>` for a fact; `sessions/<session_id>/turns/<position>/first`, `.../last` and `.../summary` for session history (`<position>` is the turn's place in its session, from 1; a turn of one message has only `first`). In a glob `*` is any run but `/`, `**` any run, `?` one character, `{a,b}` either; it is case-sensitive and at most 200 characters.

### How it is run on each database

All three databases run **the same code**, in the repository (`storage/src/orm/mikro/repositories/Memories.ts`):

| | libSQL | SQLite | PostgreSQL |
| --- | --- | --- | --- |
| filters on tenant, type, visibility, owner, scope, supersession, kind, time | in the SQL `WHERE` | same | same |
| keywords, regex, tags, ranking, cosine | in code | same | same |
| vector storage | Float32 blob column of `session_vectors` (`blob`) | same | same (`bytea`) |
| vector index | `IVectorIndex`, brute force (exact cosine in code) | same | same |
| `pgvector` (opt-in `vectorIndex: "pgvector"`) | not available | not available | `MikroPgvectorIndex`, exact in the database, or approximate with HNSW |
| `sqlite-vec` / libSQL vector functions | not used (measured below) | not used | n/a |
| `search_timeout` | not raised | not raised | not raised |
| row locks, advisory lock for resolution | no-ops (one writer) | no-ops | real |

So the search is an honest **scan**: it reads the newest `MAX_SCAN` (5000) facts the audience's scope reaches, ranks them in
process, and returns `limit`. The cosine over 5000 Float32 vectors (fetched by fact id from `session_vectors`) is the cost. Past that bound older facts are not
ranked, **and the search says so**: a text search that read 5000 facts returns `truncated: true` with `bound: { reason: "scan_bound", limit: 5000 }` (as does `session` op `search` when its candidates or vectors hit the bound) (the filters are applied before the bound, so a narrow scope reaches further back). If a tenant outgrows it, the next step
is another `IVectorIndex` (see "Vector index" below); the rule in
`MemoryQuery.ts` does not change. Memory `search` still ranks the facts it already read (it fetches their vectors by fact id): only history search and `neighbours` go through the index. Resolution's neighbour search (`neighbours`) is bounded the same way but by its own constant: it compares a new fact with the newest `NEIGHBOUR_SCAN_BOUND` (2,000) embedded facts of its boundary (the recency index of `session_vectors` serves them), and when the boundary holds more it says so (`EmbedOutcome.scanCut`, a log line): an older near-duplicate may then not be found. An equal statement always is: `sameStatement` is an indexed lookup of the statement's hash (`session_memories.statement_hash`), not a scan.

## Vector index

A vector is a row of `session_vectors`: its values are **Float32 little-endian bytes** in one column (`blob`; `bytea` on PostgreSQL), 4 bytes a value, so 4,096 bytes at 1024 dimensions (the JSON text it replaced was 13 to 22 KB). One codec writes and reads it, `storage/src/orm/mikro/VectorCodec.ts` (`encodeVector`, `decodeVector`); a value comes back at Float32 precision (`Math.fround`), special floats included. `dimensions` and `model` stay columns, and the recency index `ix_session_vectors_recency` serves the newest-first bound. Nothing was migrated: a store made before this change has JSON text in that column and must be recreated.

Ranking goes through the port `IVectorIndex` (`sessions/repositories/VectorIndex.ts`, `uow.vectorIndex`):

| Method | What it does |
| --- | --- |
| `put(vector)` | add a vector, replacing one of the same owner, model, part and chunk |
| `remove(ownerKind, ownerId)` | remove every vector of the owner |
| `nearest({ vector, model, k, scanLimit, within })` | the `k` owners nearest by their best vector, with `scanned` and `truncated` |

`within` names the candidate set, and **the database decides it**: `history` is one tenant's vectors of a kind joined to their sessions under the caller's `Visibility` and the owners' candidate filters; `memory` is one boundary's active, clustered facts. The index only ranks candidates the database allowed, so it can never return a vector of another tenant or one the caller may not see. At most `scanLimit` candidate rows are read, newest embedded first; one more row says the bound cut, and `truncated` is then true (`session` op `search` reports it as `bound: scan_bound`, `neighbours` as `truncated`). `put` and `remove` run in the caller's unit of work. The default, `MikroBruteForceVectorIndex` (`storage/src/orm/mikro/repositories/VectorIndex.ts`), is the same read as before with an exact cosine in code; it is the one that is built. The rules are tested in `tests/sessions/VectorIndex.test.ts`, the codec in `tests/sessions/VectorCodec.test.ts`.

### Measured (5,000 vectors, 1024 dimensions, libSQL file, Windows, Bun 1.4.5; p50 of 5 to 7 runs)

| Way | ms | Notes |
| --- | --- | --- |
| `uow.vectorIndex.nearest`, brute force (the shipped path: SQL join and bound, decode, cosine) | 76 (70 to 80) | exact |
| libSQL `vector_distance_cos(vector, vector32(?))` over the same blob, query as JSON text | 56 | the query as a blob parameter aborts the process (`statement.rs:396`, `Option::unwrap`); libSQL only; the same family of fault as the DiskANN one in report 06 |
| brute force on PostgreSQL 17 (same code, the `pgvector/pgvector` image) | k=10 177, k=5000 177 (153 to 202) | exact; the same SQL join, rows decoded and ranked in code |
| pgvector 0.8, exact (`vectorIndex: "pgvector"`, no HNSW index) | k=10 35.3 (27.5 to 40.2); k=5000 38.2 (32.5 to 46.6) | recall@10 10/10 against a code cosine; the distances are computed in the database over the joined candidate set |
| pgvector with an HNSW index (`pgvectorDimensions: [1024]`) | k=10 31.0 (28.9 to 39.8), recall@10 10/10; k=5000 37.2 (32.7 to 39.0), recall@10 10/10 | approximate |
| `sqlite-vec` 0.1.9 `vec_distance_cosine` over the same blob (better-sqlite3) | 16.5 (3.6 with a one-in-five filter) | exact, same top 10 as the code cosine; a native loadable extension; not checked on the libSQL driver, which replaces its connection after a busy failure (docs/SQLITE.md), so it would have to be loaded again each time |

Decision: no SQL implementation is shipped. libSQL's vector functions are not reliable here, and `sqlite-vec` is faster (about 4 times at 5,000 vectors) but is a native dependency to load into three drivers, for SQLite only, to save about 60 ms below a bound that already stops the scan. Brute force at 76 ms is inside the budget. Reconsider `sqlite-vec` when the bound is raised or a SQLite tenant holds tens of thousands of vectors (report 06: 119 ms at 50,000 against 2 to 3 s for the code path there).

### pgvector (opt-in, PostgreSQL only)

`openStorage(url, { vectorIndex: "pgvector" })` (add `pgvectorDimensions: [1024]` for an HNSW index on those sizes) makes `uow.vectorIndex` a `MikroPgvectorIndex` (`storage/src/orm/mikro/repositories/PgvectorIndex.ts`). Brute force stays the default everywhere; on SQLite and libSQL the option is refused.

- **Storage.** The Float32 blob stays the system of record. `createSchema` also runs `create extension if not exists vector`, adds an `embedding vector` column to `session_vectors`, and (with `pgvectorDimensions`) a partial HNSW index per size on `embedding::vector(<size>) vector_cosine_ops`. The vector repository fills `embedding` on the same row, in the same unit, after every write, so a row's embedding goes with the row and `remove` needs nothing more.
- **Visibility and the tenant bound are still a database join.** `nearest` uses the same candidate SQL as brute force (`historyCandidates`, `memoryCandidateSql`); pgvector only orders what the joins let through. A vector of another tenant, or of a session the caller may not see, is never returned (tested).
- **It ranks the whole candidate set,** not the newest `scanLimit` rows: `scanLimit` is the most vectors ranked (the nearest), and `truncated` is always false. With HNSW the order is approximate (`hnsw.iterative_scan = relaxed_order` keeps a selective visibility filter from starving the result); without it, exact.
- **Limits.** The `vector` extension must be installed on the server and reachable on the search path (a custom `schema` was not tested). A store that already has rows needs the install, and rows written before it have no `embedding` and are never candidates (nothing backfills them; there is no migration). A vector with a value that is not finite has no `embedding` (pgvector refuses it) and is never a candidate. HNSW holds at most 2000 dimensions. The lock order (sessions `FOR UPDATE` < boundary advisory lock < fact and job rows) and the embedding claim lease are not touched: the index adds no lock.
- **Known limit of the test machine.** A statement with a parameter of about 16 KB or more cost a constant ~40 ms through Docker's localhost forwarding on Windows (Docker in WSL). A vector is therefore sent as 9 significant digits (1024 dimensions is about 12 KB and fast: ~3 ms a put). At 1536 dimensions the text is about 18 KB and still hits it (about 50 ms a put, measured). It showed on the client, not in the SQL, and a server reached over a real network is not expected to show it; it was not checked.
- **Tests.** `tests/sessions/VectorIndexPgvector.test.ts` runs the shared rules of `tests/sessions/VectorIndexContract.ts` (ranking and `k`, tenant bound, visibility, remove), a size mismatch, a memory `neighbours` case and an HNSW case against the `pgvector/pgvector` image through Docker (`docker`, or `wsl docker`), or `PGVECTOR_URL`. Without Docker they are skipped with a warning, so CI and machines without it stay green. The container is named `agent-harness-test-pgvector-<pid>` and removed at the end.

## Who sees what

A fact's reach is decided **in the store query**, not after it. The search takes the tenant from the host (never from a query), the
types' `memory.visibility` as the tenant sees them, and the audience:

| `operations.memory.options.visibility` of the fact's type | who is handed the fact |
| --- | --- |
| `session` (unset) | only its own session's recall (`ownSessionId`); a search across sessions never finds it |
| `owner` | the sessions and searches of the same `ownerId`; an administrator audience (`privileged`) too |
| `tenant` | any session or search of the tenant |

Another tenant's facts are never read: `tenant` is a `WHERE` term of every search. The own scope of `memory` (op `search`) narrows further
(`agentRefs`, `sessionTypes`, `ownerIds`, `sessionIds`, `teamRefs`; a field naming nothing finds nothing). `visibility` is a
setting of the session type's layer: a session cannot widen it. The scenarios cover the
matrix (session/owner/tenant against same owner, another owner, another tenant).

## Forgetting and deleting

- `removeSessionMemory` takes one fact; `everywhere: true` takes every member of its cluster inside its sharing boundary (each with
  its history) and buries a **tombstone** per statement (a hash, never the statement) so extraction does not keep it again there.
  Facts are rows, so their vectors go with them. A person's add or edit clears the statement's tombstone.
- **Deleting a session** deletes its facts and changes. A fact of *another* session that these had superseded
  (resolution links the tenant's) is **active again**: before this was fixed it stayed superseded by a fact that no longer existed and
  vanished from every search. No tombstone is left: deleting a session is not a statement that the facts were wrong.
- Facts are **session-wide**. A regenerated answer or a branch does not scope them: the facts a first answer produced stay,
  and the same statement from the second answer is not kept twice.

## Durability

Facts, vectors, clusters and tombstones are rows of the session store: they survive a reboot of the kernel, a swap of the storage
plugin's process, and a change of database file. The embedder queue is the facts themselves (a fact with no vector of the current model in `session_vectors` and tries left in `embedding_jobs`): nothing is lost
if the host that would have embedded them was down, and a second host takes the queue up. A change of embedding model is
`requeueMemories(env, model)`; a fact is compared only with vectors made by the same model, which drops the stale vectors and their jobs.

## Trace

`buildSessionTrace` (`plugin-trace`) has two steps for memory, built from the turn's own stored records, so they say what the turn saw
whatever became of the facts since:

- `memory_recalled`: the candidates, the facts injected (id, kind, statement), those left out, their relevance, whether and by which
  model they were judged, and the tokens injected; or why nothing was injected.
- `memory_extracted`: the facts the model found (kind, statement, tags), **the model that found them** and its usage, and the facts
  of the turn that were kept.

## Configuration

Per session type (`operations.memory`, in the type's layer, the shape of [CONFIGURATION.md](CONFIGURATION.md#operations-the-model-calls-around-the-conversation)):
`enabled`, `executors`, `budget`, and the extraction's options `options { kinds, max_items, visibility, labels { mode } }`, with one entry per operation
under `operations`: `extract`, `recall { enabled, options { judge, sources: session|tenant, candidates, min_relevance, max_items, max_tokens } }`
and `resolve { enabled, options { same_above, ask_above, candidates } }`.

**Labels (`operations.memory.options.labels.mode`).** The categories and the tags of a fact are one registry of **labels**, per tenant (the table
`memory_labels`). A fact has one `kind`, its category, and up to twelve `tags`; both are names of the registry. How they relate: a label has a
`purpose`, `category` (it may be a fact's kind, and a tag too) or `tag` (a tag only). Nothing in the engine behaves differently by kind (no
expiry, visibility or supersede rule is keyed on it), so the four kinds the operations always had are seeded as **system labels** (`fact`,
`preference`, `decision`, `procedure`: purpose `category`, origin `seed`) and every other label is a plain label a person or the model made
(origin `user` or `model`). A name is lower case, at most 64 characters, letters, digits and `. _ : / -`, unique per tenant, and never `repo:` (a
coding turn's workspace tags are the platform's and are not labels). A system label cannot be removed or renamed: only its description can change
(`memory_label_system`). A custom label can be renamed (the kind and tags of the facts that carry it are rewritten), re-purposed (a category
that facts use as their kind cannot become a tag: `memory_label_in_use`), described and removed. Removing a label that facts carry is refused
(`memory_label_in_use`, naming how many) unless `reassign_to` names another label, which the facts take (as kind it must be a category), or
`strip` takes it off their tags. The registry is seeded when the host opens and, for a tenant met later, when its labels are first read;
`ISessionMemoryLabelRepository` (`uow.memoryLabels`) is the port. The methods `memory.labels.list`, `create`, `update` and `delete` (host
`listMemoryLabels` and the others) read it: anyone may list (each label with `usage`, the standing facts that carry it); the other three need the
right to administer the tenant's memory (`canAdminTenant`, as `memory.admin.*`) or to configure types (`canConfigureTypes`, the operator: the desktop app's token), else `memory_admin_forbidden`.

The setting `operations.memory.options.labels.mode` (a type's layer, then a session's own layer over it; unset is `create`, the behaviour before the setting
existed) says what the **model** may do when it extracts a fact, and what a **person's** write may use:

| mode | the model | a person's `memory.facts.add`, `edit`, `import` |
|---|---|---|
| `create` | may use any label and propose new ones: a new name is added to the registry (origin `model`; a kind becomes a `category`, a tag a `tag`) | a new kind or tag is added to the registry (origin `user`) |
| `existing` | only the registry's: a tag that is not a label is dropped, a fact whose kind is not a category is not kept | a kind that is not a category is `memory_kind_not_allowed`; a tag that is not a label is `memory_label_invalid` |
| `off` | no tags (each fact still gets its required kind, one of the categories) | as `existing` |

The type's own closed list `operations.memory.options.kinds`, when it names one, still closes the kinds (no kind outside it, whatever the registry holds).
The extraction operation is told the labels: the session layer builds them for each turn and puts them on the `memory.extract` operation's own
`options.labels` (`mode`, the categories and the tags with their descriptions), which the extraction writes as data in the `<labels>` block of
its user message (a description is a person's text, never in the system text) and answers in the prompt's guidance (choose among them, or add one
only when none fits). The turn's settings snapshot records them. What the model answers is checked again where it is written (`JournalProjection`),
so a model that ignores the list still cannot add a label in `existing` or `off`. The extraction operation is a side call, outside the loop's
context breakdown, so the list is not a component of the context meter; it is in the operation's input.

The earlier `graph.memory.tags` (`off`, `known`, `any`) is removed (nothing migrates it). A session may not allow more than its type (`off` below `existing` below `create`) unless the caller is an operator
(`widenings`). The desktop app's Memory screen has a Labels tab to manage the registry, and the Memory section of the settings editors has the
three-way choice (Do not label, Only existing labels, Allow new labels).

Per agent: `memoryAccess { scope, search, recall }` and the models of the
`memory.extract` and `memory.recall` operations (`settings.operations.memory`). Per host: the `SessionEnv`'s `memory`
(`{ embedding: { model, batch, maxAttempts }, client, timeout }` (the resolution's judge is `operations.memory.operations.resolve`)) and a scheduled `drainMemoryEmbedding`.

**File units in session search.** `session` op `search` searches a third source, `file_units` (the pages, slides and sheets of files attached to sessions, docs/FILES.md), with the turn edges and summaries; `sources` picks the dimensions (all three by default). A hit of `kind: "file_unit"` has `session_id`, `file_id`, `unit_index`, `file_name`, `unit_label` (`page 12`, `slide 3: Title`) and no `turn_id` or `position`; its snippet starts with the file and the unit ("report.pdf, page 12: ..."); its `path` (for `glob`) is `sessions/<session_id>/files/<file_id>/<unit_index>`. All five modes work, the unit's vectors are ranked with the same per-model relevance floors, and the session visibility join, the tenant bound, the filters (session types, labels, the time the file was attached; `edge` and `timeline` do not apply), `exclude_session_ids` and the `truncated`/`bound` report are those of the other sources. `session` op `read` reads a file's units with the scope `file_units` (alone, with `file_id`, `from_unit`, `to_unit`, `limit` units a page, `max_chars` and `cursor`).

The search tools (`memory` and `session`, each with ops `search` and `read`; the second is in
[AGENT_SESSIONS.md](AGENT_SESSIONS.md)) are registered **once** by a plugin row (`tools-memory`, `plugins/tools/src/Memory.ts`;
options are data, so it mounts from `config/plugins.yaml`):

```yaml
- id: embedding                                                      # the one home of the model (plugin-seams)
  module: ./plugins/seams/src/Embedding.ts
  options: { model: "bedrock-eu:amazon.titan-embed-text-v2:0" }     # none (the default), or a model; dimensions and batch beside it
- id: memory
  module: ./plugins/tools/src/Memory.ts
  options:
    tenant: acme                                                    # whose facts it reads; left out: the `tenant` seam's
    scope: { agentRefs: [support-bot] }                             # the most the agent may see
```

The embedding model is the `embedding` seam's, not an option of the tools: the same value feeds the tools, recall, the journal's
queue and the drain (`docs/HOST.md`); the plugin waits for the seam and logs the mode once at startup. With `none` the schemas list the modes `keyword`, `grep`, `glob`, the default
mode is `keyword`, and facts still resolve (below); with a model they list `hybrid`, `semantic`, `keyword`, `grep`, `glob` and the
default is `hybrid`. A mode that is not offered is refused as `mode_unavailable`, naming the modes that are (a CLI that honours the
schema gets the schema's own `invalid_input` first). Without `mode`, a `pattern` alone means `grep`, a `glob` alone means `glob`, and
filters alone list the newest facts. The tenant is the plugin's, never an argument of a tool; the person is the caller of the call, so
a search finds that person's `owner` facts and the tenant's `tenant` ones. The policy is the `access` seam's (a host gives it from code, `createHost({ access })`;
owner-only while none is mounted). The tools reach CLI harnesses over the local MCP endpoint like any other tool
(`agent/tools/Serve.ts`). It reads the `storage` seam for each call.

### Choosing the embedding model

One model serves all embedding work: memory facts, history search, turn summaries, file units and the vectors of plugin data (the `notes-data` collection). The plugins file (or the host option) gives the default. A person with the `config:admin` scope can change it while the host runs: Settings, Embeddings in the app, or `embedding.get` and `embedding.set` (REST `GET` and `PUT /api/v1/harness/config/embedding`). The choice is host-wide. It is kept in `embedding-choice.json` beside the plugin overrides file, and at start it lies over the plugins file. The shipped file is never edited. `none` is a choice (search by words only). With no data folder the choice lives in memory only.

`embedding.set { model, dimensions?, confirm }`:

- The model is `none` or an address that the embeddings catalogue offers. Any other address is `unknown_embedding_model`.
- Without `dimensions`, the host embeds one short text to learn the size. A model that does not answer gives `embedding_probe_failed`.
- A size above 2000 (the pgvector index limit) gives `embedding_dimensions_too_large`.
- Ask first: a change to a model without `confirm: true` stores nothing and answers `needs_confirm`. The app shows a dialog (search by meaning is words-only until re-embedding ends, and it costs model tokens) and calls again with `confirm: true`. `none` and the model already in force need no confirmation and queue no re-embedding.

One change is one run of a state machine (`packages/host/src/methods/EmbeddingChange.ts`, `stepEmbeddingChange`):

| State | Event | Next state |
|---|---|---|
| idle, applied, failed | submit (new run) | probing |
| probing | resolved | switching |
| switching | switched | requeueing |
| requeueing | requeued | applied |
| probing, switching, requeueing | failed | failed |

Each event carries its run number. Stale, repeated and unexpected events are ignored.

Order of a confirmed run: (1) write the choice; (2) replace the seam row with the new options, so the next `liveEmbedding` call reads the new model, and re-declare `notes-data` with the same model; (3) wait for the drain passes that started before the switch, so no old-model vector is written after the requeue; (4) `requeueEmbeddings` for all four owner kinds; (5) start or wake the drain loop. The host then publishes `embedding.changed` (`model`, `dimensions`, `state`). A failure before the switch restores the old choice. `embedding.get` returns the model, dimensions, `chosen`, the state of the last change and the progress (`pending`, `given_up`, `embedded`, `total`).

Plugin collections follow the chosen model, `none` too (`EmbeddingService.embeddingFor`). With no choice kept, `notes-data` keeps its own `model` and `dimension`.

Limit: a change of `dimensions` alone for the same model name is not requeued, because the requeue keys on the model name.

### Without an embedder

With `embedding: none` (no `SessionEnv.searchEmbedding`, no `memory.embedding`) the end of each turn calls
`resolveMemoriesByStatement` (`endEdges` in `TurnAbandon.ts`): the facts the turn wrote join the cluster of the same normalised statement in
their sharing boundary, or start one. It is idempotent, never runs when an embedder is set (the drain resolves them), and detects no
contradiction (there is no judge). Forgetting a fact everywhere therefore works; it used to be refused as `not_resolved`.

## Testing without a network

`plugin-providers/src/Fake.ts`: `embedModel: embed` adds the model `<id>:embed`, a hashing embedder (`hashEmbedding`: words into 1024
buckets, so texts that share words are near and others are orthogonal) that records what it embedded and can be taken `failing`. A scripted reply may
use `$MESSAGE_ID(S)` and `$FACT_ID(S)`, the ids of the request's messages and of the facts it shows a judge, which a script cannot
know ahead of time.

## What it does not do

- No approximate index: a scan of at most 5000 rows per search, exact, through `IVectorIndex` (below).
- No scheduler: the host runs the embedder.
- `minRelevance` is not calibrated per embedder; the stop list is English.
- Resolution and extraction are model calls: they cost tokens (extraction once per memory-enabled turn; resolution only for facts
  within the `askAbove` band) and can be wrong. A wrong extraction is undone by `removeSessionMemory`; nothing re-checks old facts.
- A recalled fact is *known*, so extraction does not re-learn it: the same fact reaches the store once per person who did not
  recall it, and clustering links those.
