# Memory and session search: implementation plan

Status: packages 0 to 4 and 5a (end-to-end scenarios and the database matrix) are built (their sections below say what was built and where it departs from this plan); 5b (the live check with Claude Code) is not. Related: [MEMORY.md](../MEMORY.md),
[COMPACTION.md](../COMPACTION.md), [AGENT_SESSIONS.md](../AGENT_SESSIONS.md), [STORAGE.md](../STORAGE.md).

## Decisions assumed (change them before package 1 starts)

- Turn summaries are written by an opt-in side call after each turn, enabled per session type.
- One `embedding` setting (`none` or `<provider:model>`) serves memory facts, turn edges and turn summaries.
- Memory facts use the new vector table from the start. The app has no users, so there is no migration, no period with two
  places for a vector, and the old fact columns are deleted, not deprecated.
- Edges are pointers to messages, never copies of their text. Embedding has no content cap.

## Naming rule

| Layer | Spelling | Examples |
|---|---|---|
| Database tables, columns, indexes | snake_case | `session_turn_edges`, `turn_id`, `embedded_at` |
| TypeScript record fields and functions | camelCase | `turnId`, `embeddedAt` |
| TypeScript types, enums, classes | PascalCase | `SessionTurnEdge` |
| Tool names, tool arguments, wire enum values | snake_case | `session_search`, `turn_edges`, `final_answer` |

Entities map camelCase fields to snake_case columns one by one (`packages/storage/src/orm/mikro/Entities*.ts`).

## Package 0: naming guard (done)

- A scenario in [invariants.feature](../../tests/bdd/features/fake/invariants.feature) creates the schema and checks that every table,
  column and index name is snake_case (step in [GuardSteps.ts](../../tests/bdd/GuardSteps.ts)). It passes on the current schema.
- The column `statementHash` was checked: the real column is `session_memory_tombstones.statement_hash`. Only a code comment
  in `records/Memory.ts` named it wrongly (`memory_tombstones.statementHash`), and that comment is corrected.
- Package 4 added the same check over the input schema of every tool the registries and builtins register (names, properties at every depth, enum values), in the same feature; see Package 4.

## Inventory: where embeddings live today and are not in `session_vectors`

Checked in the code on `main` (337b53d). **Stored vectors exist in one place only: the `session_memory` table.** Everything
else either reads or writes those columns, or is the model-call surface, which stores nothing.

| Kind | Where | What |
|---|---|---|
| Stored vector (the only one) | `packages/storage/src/orm/mikro/EntitiesMemory.ts:32-35` | `session_memory` columns `embedding` (JSON text), `embedding_model`, `embedded_at`, `embed_attempts` |
| Column type | `packages/storage/src/orm/mikro/Types.ts:68` | `VectorJson` |
| Record | `packages/sessions/src/records/Memory.ts:21-23, 62-66, 97-100` | `SessionMemory` fields; `MEMORY_VECTOR_DIMENSIONS = 1024` and `MEMORY_EMBED_ATTEMPTS = 5` |
| Port | `packages/sessions/src/repositories/Memories.ts` | `claimUnembedded`, `neighbours`, the search that takes a query vector, `embeddingStatus`, `requeue` |
| Repository | `packages/storage/src/orm/mikro/repositories/Memories.ts` | in-code `cosine`; claim filter on `embedding`/`embedAttempts`; `neighbours`; status counts; `requeue`; search scoring |
| Service: embedder | `packages/sessions/src/services/SessionMemoryEmbedding.ts` | batch embed, the 1,024-dimension check, attempts and give-up, `requeueMemories`, `drainMemoryEmbedding` |
| Service: resolution | `packages/sessions/src/services/SessionMemoryResolution.ts:294-306, 383` | reads `fact.embedding` and `fact.embeddingModel` for neighbours |
| Service: memory | `packages/sessions/src/services/SessionMemory.ts:418-422, 665-700, 730, 808` | an edit copies the vector; query embedding with the 1,024 check |
| Service: admin | `packages/sessions/src/services/SessionMemoryAdmin.ts:119-129` | embedding status and requeue |
| Query and config | `packages/sessions/src/MemoryQuery.ts:225-240, 269`, `MemoryLookup.ts:72`, `Recall.ts:111` | `MemoryEmbeddingSchema` locked to 1,024 dimensions; the embedding passed through search and recall |
| Plugin config | `packages/plugin-tools/src/Memory.ts`, `config/plugins.yaml` | the host's embedding model option (now `embedding`, see Package 4) |
| Tests | `tests/bdd/plugins/Memory/*` (`Lifecycle`, `Memory`, `Recall`, `Tool` features; `MemorySteps.ts`), `tests/sessions/MemoryRanking.test.ts`, `tests/sessions/Records.test.ts` | scenarios that read or set the fact columns |
| Docs | `docs/MEMORY.md`, `AGENT_SESSIONS.md`, `STORAGE.md`, `STORAGE_PORT_CONTRACT.md`, `PLUGINS.md` | describe the fact columns |

Not storage, and not changed by this move: the model-call surface (`packages/core` `Client.embed`, the Bedrock and Ollama
embedding bindings, `Describe`, capabilities, the fake provider's embed model). Only package 3 touches it, to accept files.
`tests/bdd/storage/postgres.ts` matches the word "embedded" (embedded PostgreSQL), not vectors. `examples/WithPostgres.ts` has one
mention, to be checked by package 1.

Consequence: nothing else has to move. Package 1 deletes the four fact columns and the two constants, and rebuilds the fact
repository methods over `session_vectors`.

## 1. Storage shape

| Table | Columns | Purpose |
|---|---|---|
| `session_turn_edges` (new) | `turn_id`, `session_id`, `tenant`, `edge` (`first` or `last`), `role`, `message_id` | Pointers to a turn's end messages. |
| `session_turn_summaries` (exists, nothing writes it today) | adds `tenant`, `session_id` | One summary per turn per timeline. |
| `session_vectors` (new) | `owner_kind` (`edge`, `turn_summary`, later `memory_fact`), `owner_id`, `tenant`, `session_id`, `part_index`, `chunk_index`, `modality`, `model`, `dimensions`, `vector`, `embedded_at` | Many vectors per owner, any dimension. |
| `embedding_jobs` (new) | `owner_kind`, `owner_id`, `tenant`, `model`, `attempts`, `last_error`, `state` | The queue; retry and give-up per owner. |

Rules:

- First edge: the user's request. Last edge: the final assistant answer, or the last user message when the turn never
  answered. If both are one message, one row exists.
- The message document stays the only copy of content, so redaction and edits apply once.
- Visibility, owner, labels and supersession come from joining the owner and session rows. They are never copied onto a vector.
- Deleting a session removes edges, summaries, vectors and jobs.
- Same MikroORM mapping on libSQL, SQLite and PostgreSQL; vectors are JSON text compared in process, as today.

## 2. Write paths

- Journal at turn start writes the first edge; at turn end it writes the last edge and, with an embedding model, enqueues jobs.
- A turn-summary writer (side call, opt-in per session type) writes the summary for the active timeline, stored whole (derived
  text is stored whole; the host's screen, when there is one, only redacts it). A failure leaves the turn unchanged.

## 3. Embedding pipeline

- One drain claims jobs (`SKIP LOCKED` on PostgreSQL), embeds, writes vectors, records usage as the tenant's. The host
  schedules it. With `embedding: none` it never runs.
- Text parts are split into chunks that fit the model's input window (from its capabilities) with a small overlap. Counts come
  from the rough `AiTokenCounter`, with a safety margin. Nothing is silently truncated. Today an over-long input is an error
  (Cohere `truncate: "NONE"`, Ollama `truncate: false`, Titan v2 8,192 tokens) and is given up on after 3 attempts.
- Image parts are embedded one per input, only when the model's capabilities list the medium; otherwise recorded as
  `skipped: unsupported_media`. Reasoning, tool calls and unsupported files are skipped.
- Attempts and give-up are per chunk. `requeue(model)` re-embeds after a model change.
- `client.embed` widens from strings to strings or files and reports each model's supported input modalities.
- Each vector records model and dimensions; queries compare only the same model and size. This removes the fixed
  `MEMORY_VECTOR_DIMENSIONS` of 1,024.
- Cost: a very long message is many calls, billed to the tenant. An optional per-tenant budget, off by default.

## 4. Search core

- Extracted from `MemoryQuery.ts`: tokenising, the word channel, cosine, RRF fusion (k = 60), absolute relevance, the scan
  bound, the `semantic` flag. Memory and session search both call it.
- Modes: `hybrid`, `semantic`, `keyword`, `grep`, `glob`. With `embedding: none` the tool schema lists only `keyword`, `grep`,
  `glob`; a forced `semantic` is an explicit error naming the allowed modes.
- Keyword, grep and glob read text from the edge messages' documents (text parts, in process) and from summary text, newest
  first, up to the scan bound. A rebuildable search-text projection can be added if that is slow.
- Model-supplied regexes get a length cap, a scan budget and a timeout. Results carry a `truncated` flag.

## 5. The four tools

- `memory_search`: facts. `mode`, `query` or `pattern`, existing filters. `memory_read`: one fact by id with its cluster and edit history.
- `session_search`: `sources` (`turn_edges`, `turn_summaries`; both by default), `edge`, session type, labels, time range,
  `timeline` (active by default). Result: `kind`, session id, turn id and position, `edge`, snippet, relevance, `semantic`.
- `session_read`: `scopes` is a list that can mix `turn_edges` (a turn with one edge returns that one), `turn_summaries`
  (omitted when none) and `turn_full` (all messages, paged, capped, own action). Each turn holds only the dimensions asked for.

## 6. Tenant and access

- Tenant comes from the host; no tool takes one.
- The existing `Visibility` (tenant, owner ids, labels) joins into every query, as listings do. Pages are never filtered after reading.
- Hidden means not found. Default policy is owner-only; a team policy widens it.
- New `SessionAction`s `search_history` and `read_full` next to `search_memory`.
- The check that a policy's `visibility` agrees with its `canView` extends to the new queries.

## 7. Explicit mode and memory without an embedder

- `embedding: none | <provider:model>` on the tools plugin; startup logs the mode once. Default tool mode: `hybrid` with a model, `keyword` without.
- Without an embedder, facts cluster by normalised statement (this removes the `not_resolved` dead end and merges exact repeats).
  Contradictions are not detected without a judge. Automatic recall defaults to off; the model searches on demand.

## 8. Delivery to every harness

Tools are registered once by the tools plugin. The own harness uses the registry directly. CLI harnesses get them over the local
MCP endpoint (`packages/agent/src/tools/Serve.ts`, loopback, per-run bearer token) and calls run in our process with our policy,
timeouts and trace. Unverified: Codex calling MCP tools, and how each CLI names served tools.

## 9. Packages

| # | Package | Depends on |
|---|---|---|
| 0 | Naming guard, `statementHash` check | done |
| 1 | Storage foundation: records, ports, entities and repositories for edges, `session_vectors`, `embedding_jobs`, summary columns; **facts rebuilt over `session_vectors`** (old fact columns and constants deleted, same single-vector behaviour, no fixed 1,024); mapping on all three databases; conformance feature. Every existing memory scenario, including the multi-process and lock-order ones, passes unchanged | 0 |
| 1b | Core embedding surface: `client.embed` accepts files, capabilities report supported input modalities, a chunker driven by a model's input window, per-vector settings. Touches `packages/core` only, so it runs in parallel with 1 | 0 |
| 2 | Journal writers for edges, the turn-summary writer, screening, cascades | 1 |
| 3 | Search core, generalised drain with per-chunk retry over edges, summaries and facts, no-embedder resolution, mode availability | 1, 1b |
| 4 | The four tools, `session_read` scopes, new `SessionAction`s, MCP exposure, tool-argument naming guard | 2, 3 |
| 5 | Scenarios: tenant and owner isolation, one-edge turns, mixed scopes, long and multimodal messages, embedder up and down, no-embedder memory; live MCP check with Claude Code | 4 |

Packages 1 and 1b run in parallel; 2 and 3 run in parallel after them. Each runs in its own worktree on its own branch, with
split file ownership. Every package passes the typecheck and the full `bun test`.

## Package 2: journal writers (built)

- The journal writes the `first` edge when a turn's first message is stored; the turn runner writes both edges when the turn ends
  (`TurnEdges.ts`, `writeTurnEdges`), also for a canceled or failed turn. Last = the last assistant message that has text and asks for
  no tool, else the last user message; one message is one `first` row. A resumed turn moves its last edge at its new end (`edges.put`:
  an edge that already points there is left alone; a moved one drops its old vectors and job). Best effort: a failure is logged and the
  turn keeps what it has. A turn closed by a sweep (not by its runner) gets its last edge from the sweep itself (best effort); a fork writes the edges of its copied turns when it copies them.
- `SessionEnv.searchEmbedding` (a `MemoryEmbedding` or null): with it, each edge written and each turn summary is queued in
  `embedding_jobs`; without it nothing is. A turn never calls an embedding model.
- `graph.turnSummary.enabled` (default off; a setting of the `chat` and `operation` kinds, layered like `graph.memory.enabled`) adds a
  `TurnSummary` side call after the final answer (`turnSummary` operation: its model, else the operations', else the agent's; counted in
  the side-call allowance). The journal stores it on the turn's timeline, stored whole by `redactedText` (TurnCause.ts): no screen, the text unchanged; a screen, the
  text redacted in full, never cut (no 500-character cut, no marker); a screen that throws, nothing stored and a warning (fail closed). The
  500-character cut and the no-screen drop belong to failure details (`boundedDetail`) only. A failure is `operation.failed` and the turn is unchanged. No trace node yet.
- Turns and messages are removed only by a session's delete (package 1's cascade); there is no other deletion path.

## Package 4: the four tools (built)

- **One option, explicit.** The tools plugin option is `embedding: none | "<provider:model>"` (required; replaces the model-only option, deleted everywhere). It is logged once at startup. The schemas of `memory_search` and `session_search` list only `searchModesOf(embedding)` (`keyword`, `grep`, `glob` with none; plus `hybrid`, `semantic` with a model); the default mode is `hybrid` with a model, `keyword` without. A mode that is not offered is `mode_unavailable`, naming the allowed ones (the tool parses `mode` as any word so the typed refusal is the host's, not a schema error).
- **Four tools, registered once** by `tools-memory` (`plugin-tools/src/Memory.ts`), built in `sessions/src/SearchTools.ts`. Tenant: the plugin's. Caller: the tool call's. Neither is an argument. Policy: `IAccessPolicy` (the plugin's `access` from code; owner-only by default).
  - `memory_search`: `mode`, `query`, `pattern`, `glob`, `kinds`, `since`, `limit`, `agent_refs`, `session_types`, `owner_ids`, `session_ids`, `tags`, `tags_mode`. Result: facts (`id`, `kind`, `statement`, `relevance`, `sessions`, `tags` ...), `semantic`, `truncated`, `bound`.
  - `memory_read`: `id` (an id or `memory/facts/<id>`). Result: the fact, its cluster (members the reader may see, `sessions`), its history. `readSessionMemory` (`services/SessionMemoryRead.ts`).
  - `session_search`: wraps `searchSessionHistory`: `mode`, `query`, `pattern`, `glob`, `sources`, `edge`, `session_types`, `labels`, `since`, `until`, `timeline`, `limit`.
  - `session_read`: `session_id`, `scopes` (`turn_edges`, `turn_summaries`, `turn_full`), `from_position`, `to_position`, `turn_ids`, `timeline`, `limit`, `max_chars`, `cursor`. `readSessionHistory` (`services/SessionHistoryRead.ts`), see AGENT_SESSIONS.md.
- **New action** `SessionAction.ReadFull` and `IAccessPolicy.canReadFull(caller)` (true for owner-only), asked for `turn_full` only.
- **Delivery**: nothing special; the tools are registry tools, and a CLI harness gets them from the local MCP endpoint. Checked with a stub CLI that speaks MCP over HTTP (`tests/bdd/plugins/Harnesses/StubCliMcp.ts`): tenant-filtered results, and the tool list shows only the configured modes. Still unverified with the real Claude Code and Codex.
- **Without an embedder**: the end of a turn runs `resolveMemoriesByStatement` when the env has neither `searchEmbedding` nor `memory.embedding` (`TurnRunner.endEdges`, which also writes the edges), so facts cluster by statement and forgetting everywhere works.
- **Naming guard** over every registered tool (the builtins, the skills and code tools, `ask_user_question`, the four search tools in both modes): no pre-existing tool broke the rule, so the allow-list is empty.
- Deviations from the brief: the memory filters keep the name `agent_refs` (not `agents`); a stale mode sent to a CLI that validates against the schema gets the schema's `invalid_input` before the tool's `mode_unavailable`; `canReadFull` is per caller (like `canSearchHistory`), the session being checked by `canView`; the tool caps `max_chars` at 40,000 (the service allows 100,000) so the JSON around the text stays under the tool result cap; the `lookup` function form of the plugin is gone.

## Package 5a: end-to-end scenarios and the database matrix (built)

- `tests/bdd/plugins/SearchE2E/` (own world over the journal's: `SearchE2ESteps.ts`): real sessions on the scripted model with `fake:embed`, the journal's edges and queue, `drainEmbeddings`, and the four tools called as a person of a tenant.
  `WholePath.feature` (turns with a tool call, a plain answer, a turn that never answered, a 300-word message in chunks, a picture; found by meaning in semantic and hybrid, summaries and facts too, then `session_read` / `memory_read`), `Embedder.feature` (down, partial vectors, model change, a 256-dimension model, an image on a text-only model), `NoEmbedder.feature`, `Isolation.feature` (tenant, owner, team, `read_full`, deletion), `SubAgents.feature`.
- "Meaning" with a hashing embedder: two words of one bucket are one to it. `$twin_word` in a scenario is a word with no letters in common with `word` that hashes to its bucket (`embeddingBucketOf` of the fake provider), so the word channel cannot find it and the vector channel cannot tell it from `word`. `$twin256_word` is the same for the 256-dimension model. The fake provider gained the option `narrowEmbedModel` (and `narrowEmbedDimensions`, 256 by default) for that model.
- Scenarios tagged `@known_bug` are open bugs kept in the suite and skipped (the suite's `skip` option); the fix removes the tag. Open at the time of writing: a message with an inline file cannot be sent to a session (`turnRequestStored` copies bytes through JSON); a failing input starves the owners queued behind it of their attempts; a teammate who may read a sub-agent session does not find it by search; a sub-agent session outlives its lead's deletion with its edges and vectors (an open question).
- The database matrix (scenarios passing; every suite is database-aware through `STORAGE_URL`, no set-up is libSQL-specific): Memory 27, SearchJournal 7, SearchEmbed 15, SearchQuery 42, SearchTools 24, SearchToolsMcp 3, SearchE2E 31 (+4 skipped `@known_bug`), identical on libSQL, SQLite and PostgreSQL. A scenario that reads through the tools must end its unit (the E2E runtimes commit on release): a read left open made the PostgreSQL teardown hang.

## 10. Risks and limits

- Vectors are compared in process over a bounded scan (5,000 rows); a real index (pgvector) is a later step behind the same port.
- Package 1 touches the most concurrency-sensitive code (the embedder's claim, the session key locks, the resolver's advisory
  lock). With no users there is nothing to migrate, but the memory audit's multi-process and lock-order scenarios must pass unchanged.
- Reading edge-message JSON for keyword and grep may be heavy if file bytes are inline; not checked.
- Summary cost (one call per turn) and quality are untested. The chunker uses an estimate, not a real tokenizer.
- Live embedding runs on Bedrock and Ollama still need a pass.

## Unverified assumptions

- Nothing writes `session_turn_summaries` today (no writer found; not every call site read).
- Whether any tool searches turn text today.
- Whether extraction caps a fact's statement length.
- Where file bytes are stored.
