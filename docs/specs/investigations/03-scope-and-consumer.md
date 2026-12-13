# Investigation 03: scope, unused code and consumer friction

Repo `agent-harness` at main d59f063 (read-only; worktree `model-config` ignored). Measured 2026-12-01.
Scratch: `...\scratchpad\investigations\` with `03-consumer\` (the throwaway consumer) and `tools\` (`uses.ts`, `an.ts`, `txt.ts`,
`reach.ts`, `opts.ts`, `pk.ts`, `tables.ts`).

## 0. Headline

- 413 source files, 72,166 lines (53,492 excluding blanks and comments) in 19 packages; tests: 160 `.ts` files (25,995 lines) and 94
  `.feature` files (9,466 lines); 47 markdown files (7,774 lines). The self-review's "32 tables" is **31** (counted in a live database);
  **3 have no repository at all** and **15 stayed empty** after a two-turn session with a tool call and a fact.
- A new consumer cannot get from `bootHarness` to "a session ran a turn" with README, `docs/PACKAGES.md` and `examples/consumer-init.ts`:
  none of them mentions sessions, `SessionEnv`, `createSession` or `generate`. I got there only by reading
  `tests/bdd/plugins/FullLoop/FullLoopSteps.ts` (the one place the wiring exists) and 9 more source files. Once known, the consumer is 56 lines,
  runs in under 2 s, and works with embedding `none` and with the fake embedder.
- The consumer contract test (`tests/bdd/features/consumers`) covers only `minimal-cli.ts` (no storage, kernel, sessions): the flow a real
  consumer needs has no guard against rot.
- Dead exports are few (68 symbols, 360 lines, zero references). The real weight is code **reachable only from tests: 48 files, 5,112 lines
  (7.1%)**, mostly `sessions/services` (24 files, 3,206 lines) and `plugin-trace` (591 lines).

## 1. Part A: inventory

### 1.1 Packages (non-test)

"exports" = symbols declared in the package and exported (resolved by the TypeScript compiler). "pkgs importing" = other packages importing
it from non-test source. T/E = imported by tests / examples at all.

| package | files | lines | code lines | exports | pkgs importing | T/E |
|---|---:|---:|---:|---:|---:|---|
| agent | 113 | 23,438 | 17,269 | 885 | 8 | yes/yes |
| sessions | 121 | 22,333 | 15,963 | 984 | 4 (storage, plugin-trace, plugin-tools, plugin-storage) | yes/yes |
| core | 65 | 12,440 | 9,368 | 617 | 10 | yes/yes |
| storage | 35 | 4,951 | 3,933 | 139 | 4 (3 drivers, plugin-storage) | yes/yes |
| harnesses | 14 | 3,798 | 2,925 | 78 | 1 (plugin-harnesses) | yes/yes |
| kernel | 17 | 1,911 | 1,461 | 73 | 10 (every plugin-*) | yes/yes |
| plugin-trace | 3 | 660 | 576 | 14 | 0 | yes/no |
| plugin-providers | 6 | 619 | 486 | 28 | 2 | yes/no |
| plugin-harnesses | 9 | 386 | 283 | 15 | 1 (plugin-agent) | yes/no |
| plugin-prompts | 4 | 372 | 299 | 13 | 0 | yes/yes |
| plugin-agent | 2 | 308 | 246 | 8 | 0 | yes/no |
| plugin-tools | 6 | 260 | 187 | 12 | 1 | yes/no |
| storage-mikro-libsql | 3 | 192 | 135 | 6 | 0 (loaded by name) | no/no |
| plugin-skills | 2 | 108 | 87 | 5 | 1 | yes/no |
| plugin-models | 3 | 99 | 76 | 9 | 1 | yes/no |
| storage-mikro-postgres | 3 | 92 | 57 | 2 | 0 (by name) | no/no |
| plugin-clock | 3 | 76 | 55 | 5 | 0 | yes/no |
| storage-mikro-sqlite | 2 | 62 | 42 | 2 | 0 (by name) | no/no |
| plugin-storage | 2 | 61 | 44 | 4 | 0 | yes/no |

`agent + sessions + core` are 81% of the lines. Five plugin packages (trace, storage, prompts, clock, agent) are imported by no other
package, only by `config/plugins.yaml` and tests. Nine plugin packages are under 400 lines.

Area sizes (lines): sessions services 11,723; storage ORM (entities and repositories) 4,507; agent tools 5,339; agent engine 3,633 and
default graph/nodes 2,815; agent harness core 2,142 and CLI machinery 1,752; core bindings 2,681, models 2,253, operations 2,216;
kernel reload 685; sessions records 1,809, repository ports 1,214, search 558.

### 1.2 Tables: 31, from `sqlite_master` after the Part C consumer ran (2 turns, 1 tool call, 1 fact, fake embeddings)

Entity files: Core 8, Records 14, Memory 3, Search 3, Asks 3. Repositories: `storage/src/orm/mikro/repositories/*` (19 files, 2,915
lines) behind 18 port files in `sessions/src/repositories` (1,214 lines). "Read outside tests" = a non-test code path reads it.

| table | feature | repository | rows | read/written outside tests? |
|---|---|---|---:|---|
| sessions | sessions | Sessions | 1 | yes, every turn |
| session_timelines | timelines | Timelines | 1 | yes |
| session_timeline_turns | timelines | Timelines | 2 | yes |
| session_turns | turn journal | Turns | 2 | yes |
| session_messages | transcript | Messages, Search | 13 | yes |
| session_tool_calls | transcript | ToolCalls | 1 | written by journal; read by `SessionReads` (tests only) |
| session_applied_events | journal idempotence | Events | 29 | yes (Journal) |
| session_message_usage | usage | Usage | 5 | written by journal; read by SessionUsage/Costs (tests only) and plugin-trace |
| session_usage_items | usage | Usage | 8 | same |
| session_types | session types | SessionTypes | 3 | yes (createSession) |
| session_type_settings | settings layer 2 | SessionTypes | 3 | yes |
| session_type_tenant_settings | settings layer 3 | SessionTypes | 0 | read in turn path; written only by `SessionTypeTenantSettings` (tests only) |
| session_settings | settings layer 4 | SessionSettings | 0 | read in `TurnRunner`; written only by `SessionSettings` service (tests only) |
| session_requests | request queue | Requests | 0 | yes (QueueDrain, TurnRunner) |
| session_approval_asks | approvals | ApprovalAsks | 0 | `SessionApprovals` and plugin-trace only |
| session_jobs | background jobs | Jobs | 0 | `SessionJobs` and plugin-trace only |
| session_turn_traces | trace pointer | Traces | 0 | `SessionTrace`, `SessionRecovery` (tests only); needs `env.trace` |
| session_turn_summaries | summaries | Summaries | 0 | read by history search/read; written by the graph |
| session_summaries | compaction | Summaries | 0 | read by history read |
| session_memories | facts | Memories | 1 | yes (search, recall) |
| session_memory_changes | facts audit | Memories | 1 | only `memoryHistory`, which nothing references |
| session_memory_tombstones | facts forget | Memories | 0 | forget path (tests only) |
| session_turn_edges | history search | Embeddings | 4 (with embedding) | yes |
| session_vectors | search | Embeddings | 5 | yes |
| embedding_jobs | search | Embeddings | 4 | yes (drain) |
| session_turn_feedback | feedback | Feedback | 0 | `SessionFeedback` only, tests only |
| session_message_feedback | feedback | Feedback | 0 | same |
| model_prices | pricing | Usage (`IModelPriceRepository`) | 0 | `SessionCosts` only, tests only |
| session_events | event stream | none | 0 | entity only, no repository, no query |
| tenant_stream | event stream | none | 0 | entity only |
| session_workers | worker registry | none | 0 | entity only |

Summary: 3 tables with no code behind them; 5 tables whose only reader or writer is a service nothing outside tests calls
(feedback x2, prices, tenant settings, session settings); 15 of 31 empty in the common path.

### 1.3 Harness paths

| path | where | LOC | who uses it | tested how | stubbed or real |
|---|---|---:|---|---|---|
| Own graph | `agent/src/engine` 3,633; `default` 2,815; harness core 2,142 | about 8,600 | everything (default of `registryAgent`, sessions) | `tests/agent` (Engine*, Run, Turn, Compaction) plus BDD fake and live | real on Bedrock and Ollama (`LIVE=1`); offline on `fake:scripted` |
| CLI driver + normaliser | `agent/src/harness/cli` 1,752; `Drive.ts` 703; `Signals.ts` 338 | about 2,800 | `claude_code`, `pi`, `codex` through one `CliHarness` | `Harnesses.feature`, `FullLoop/CliHarnesses.feature` | stub executables (`StubCli`, `StubPi`, `StubCodex`: 33 to 69 lines) |
| Claude Code binding | `harnesses/src/bindings/ClaudeCode.ts` | 543 | plugin `claude` | live rows (LIVE, creds, CLI) | stub offline |
| Pi binding | `bindings/Pi.ts`, `assets/pi_atlas_mcp.ts` | 420 + 84 | plugin `pi` | stub; live rows | stub offline; the asset has no importer (path reference) |
| Codex binding | `bindings/Codex.ts` | 424 | plugin `codex` | stub, plus `CodexBinary.feature` | real binary only against a scripted model |
| Gateway + 3 codecs | `harnesses/src/model-gateway` | 2,170 (Anthropic 559, Responses 474, Chat 328, Gateway 394, Codec 261, common 136) | Claude Code and Codex | 4 codec/gateway features (about 1,070 feature lines) | docs/MODEL_GATEWAY.md "Not verified": some error and Chat streaming shapes never run against a real client; Bedrock and Ollama never called behind it |
| Router + plugin shims | `plugin-harnesses` | 386 | `registryAgent` | `Harnesses.feature` | real code |
| Replay harness | `agent/src/harness/Replay.ts` | 65 | nobody | none found | n/a |

"Five harness paths" are really: 1 own graph, 3 CLI bindings sharing one class, 1 gateway with 3 codecs. The CLI + gateway family is about
6,450 lines (9% of the code) with no real-model run behind two of the three CLIs in offline CI.

### 1.4 Plugins, config, docs

- 13 `plugin-*` packages; 20 mountable entries (`default`/`apply`) in 40 plugin source files; kernel 1,911 lines (reload 685, of which
  `reload/bench/*` 117 lines reached from nowhere).
- `config/plugins.yaml` 92 lines, 15 rows (`fake` and `memory` disabled); `plugins.example.yaml` 41; `models.yaml` 46; 9 prompt examples; 1 example skill.
- `docs/`: 25 files, 4,928 lines (plus `research`, `references`). Examples: 23 files, 1,811 lines, 15 of them need a model or credentials.
- Tests: about 0.36 test lines per source line. `tests/bdd/plugins/EndToEnd` holds 1,590 leftover `.work-*` scratch directories (git-ignored): a cleanup leak.

## 2. Part B: who uses what

### 2.1 Tool and limits

`bunx knip` and `ts-prune` were not run (they install and cache into the project; the repo is read-only for me, and the repo's TypeScript 7 has no
JS API). Instead: `tools/uses.ts`, a TypeScript compiler API script (typescript 5.9.3 installed in scratch). It builds one Program over
`packages`, `tests`, `examples`, resolves each export to its declaration through `export *` and `export {x} from`, and records the importing
files (named, default, namespace, `import()`), classed src/test/example. `tools/txt.ts` word-searches source, tests, docs for the
no-importer ones; `tools/reach.ts` builds the file import graph and finds files unreachable from chosen roots; `tools/opts.ts` scans settings fields.
Limits: (1) a library API legitimately has no internal importer, so "no importer" means "no caller in this repo", not "dead";
(2) yaml `module:` rows and by-name driver loads are not imports (the 20 plugin entries and 3 drivers were treated as roots);
(3) class members and object fields are not tracked, only symbols; (4) type-only imports count.

### 2.2 Classification of the 2,899 exported symbols (20 plugin entries excluded)

| class | symbols | lines |
|---|---:|---:|
| used by another non-test package | 596 | 12,894 |
| used only inside its own package | 989 | 18,385 |
| imported only by tests or examples | 189 | 2,943 |
| imported by nothing | 1,105 | 8,673 |
| ...of which referenced by name elsewhere (barrels, same name) | 362 | 3,343 |
| ...of which referenced only inside the defining file (over-exported) | 675 | 4,970 |
| ...of which no reference at all (dead) | 68 | 360 |

Per package (total / imported by nothing / tests-only): agent 885/284/34; sessions 984/486/69; core 617/188/51; harnesses 78/38/5; kernel
73/36/5; storage 139/21/7. 38% of exports have no importer.

### 2.3 Dead symbols (zero references), by size

50 `agent/events/Kinds.ts#AI_EVENT_DEFINITIONS`; 42 `sessions/Trace.ts#MemoryTraceStore`; 36 `FallbackTraceStore`; 21 `core/Messages.ts#aiFileFromPath`;
18 `SessionMemory.ts#memoryHistory`; four feedback edit/remove functions in `SessionFeedback.ts` (18, 14, 14, 13);
13 `Events.ts#memoryChangedEventOf`; 11 `SettingsLadder.ts#effectivePrompt`; 8 `tools/Serve.ts#serveTools`; 12 unused `Session*Settings` type aliases in
`records/Settings.ts`; about 40 one-liners. Total 68 symbols, 360 lines.

### 2.4 Reachable only from tests (file level)

Roots: 20 plugin entries, all examples, the Part C consumer flow. 48 of 413 files, 5,112 of 72,579 lines (7.1%): sessions 24 files / 3,206 lines;
plugin-trace 2 / 591; agent 7 / 538 (barrels, `Replay`, `CommandsHook`); core 3 / 293 (`CatalogueContract` 283); storage 2 / 234 (`Blobs`);
kernel 3 / 120 (`reload/bench`); harnesses 1 / 85. Largest:

| lines | file | what | only caller |
|---:|---|---|---|
| 536 | plugin-trace/Builder.ts | provenance trace builder | tests |
| 411 | sessions/services/SessionFeedback.ts | ratings (2 tables) | tests |
| 283 | core/models/CatalogueContract.ts | catalogue contract seed | tests |
| 236 | SessionBranching.ts | fork a session | tests |
| 236 | SessionTypeTenantSettings.ts | tenant layer writer (1 table) | tests |
| 224 | SessionMemoryAdmin.ts | embedding status, requeue | tests |
| 219 | SessionCosts.ts | prices, cost rollups (1 table) | tests |
| 218 | storage/Blobs.ts | S3 trace store | nothing |
| 217 | SessionSettings.ts | session settings writer (1 table) | tests |
| 212 | SessionResolution.ts | fact clustering | tests |
| 171 | SessionFeed.ts | follow a turn | tests |
| 150 | SessionTakeover.ts | take over a turn | tests |
| 118 / 104 / 101 / 99 | SessionReads, SessionRetention, SessionAnswers, SessionRegeneration | reads, purge, answer, regenerate | tests |

### 2.5 Features with no caller outside their own scenarios

Feedback (2 tables, about 520 lines with repo, entities, records); prices and costs (1 table, about 350); tenant and session settings writers
(2 tables, about 450); fork, takeover, retention purge, regeneration, edit-and-regenerate, answer-turn, search backfill, embedding admin,
`deliverJob`, stale-turn recovery; S3 trace store and the split/fallback/memory trace stores; `Replay` harness; `CommandsHook`;
`Sandbox#CodeTools` (81 lines, tests only); `kernel/reload/bench`; the Postgres driver (only through `examples/WithPostgres.ts` embedded server).

### 2.6 Dead or write-only settings

Field scan of 126 schema fields (`SessionConfig`, `AgentConfig`, generation settings, boot config), by name: no reader anywhere:
`maxTurnsPerTenant`, `idleSeconds`, `defaultHarness`, `summarizePrompt` (all in `sessions/records/Settings.ts`; the README already admits `idle`
is "accepted by the guards but nothing sets it"). Read only by tests: `maxActivePerOwner`. Two settings layers (tenant, session) are read every
turn but writable only through test-only services. (Heuristic: word search.)

## 3. Part C: consumer friction experiment

### 3.1 Method

Role: developer on a new repo, allowed README.md, docs/PACKAGES.md, examples/consumer-init.ts. When those ran out I recorded what I opened
instead. Consumer: `03-consumer\` (`plugins.yaml`, `src/main.ts` 56 lines; `bun src/main.ts none` and `bun src/main.ts fake`).
Shell clock 18:39:45 to 18:43:08. Command time is short because I could read the tests; a newcomer without that shortcut would need far more.
The "reading" column is the honest cost.

### 3.2 Step log

| # | step | what happened | extra reading | tool time |
|---|---|---|---|---|
| 1 | `consumer-init.ts` with default packages, `bun install` | 144 packages, 19 s. Default set (`core,agent,sessions,storage,kernel,harnesses`) has no `plugin-*` and no `storage-mikro-libsql`: a plugins boot or `openStorage` cannot work. The copied `main.ts` is the minimal agent and uses none of it | PACKAGES.md table | 19 s |
| 2 | re-init with 16 packages (`plugin-clock,-storage,-models,-providers,-harnesses,-tools,-agent,-skills,-prompts`, `storage-mikro-libsql`) | works, 159 packages, 18 s. PACKAGES.md says "libSQL is built into `storage`": wrong (`storage/package.json` has no libsql; `PACKAGES` in `Storage.ts` names the separate package) | `Storage.ts` | 18 s |
| 3 | `plugins.yaml` with the fake provider | not in the 3 docs. Found in `docs/PLUGINS.md:167` and `plugin-providers/src/Fake.ts` (`replies`, `cycle`, `embedModel`, `{tools:[{name,input}]}`). Package-specifier modules (`@agent-harness/plugin-providers/Fake`) worked first time | PLUGINS.md, Fake.ts (about 300 lines) | |
| 4 | `bootHarness({plugins})` | README does not show it. `config/plugins.yaml` header says `bootHarness` + `loadPluginsConfig(path)`; I used `parsePluginsYaml(text, file).plugins` copied from a test (`loadPluginsConfig` would have worked). 7 rows active in 3 s | `kernel/Boot.ts`, `Config.ts` | 3 s |
| 5 | unit of work | `kernel.root.storage` is the seam; `unitOfWork()` is on `StorageService` from `@agent-harness/plugin-storage/Storage` (deep import) | `plugin-storage/Storage.ts` | |
| 6 | `SessionEnv` | 17-field type, `createSessionEnv` in `sessions/services/Support`. Needed `uow`, `agents`, `client`, `heartbeatSeconds: 0`, optional `memory`/`searchEmbedding` | `Support.ts`, `FullLoopSteps.ts:150-165` | |
| 7 | per-turn agent | `StaticAgentSource` (`sessions/Agents`) wrapping `registryAgent(kernel.root, {name, model, commit})` (`plugin-agent/Host`); the `commit` sink must be passed through or the journal is not fed | `Agents.ts`, `Host.ts` | |
| 8 | `createSession(env, {caller, agentRef})` | **`SessionRefused: no active session type 'chat'`** (`code: unknown_session_type`). Nothing seeds types on a fresh store. The test helper `seedSession` lives in `tests/db/support.ts` (not a package). The real call is `seedSessionTypes(env, {caller})` in `services/SessionSeed.ts`: zero mentions in README and docs | `services/index.ts`, `Seed.ts` | 1 s |
| 9 | `caller` | `AiCaller` is the output type: `{ id: "me" }` fails tsc (`missing name, kind`); needs `{id, name: null, kind: "user"}` or `AiCallerSchema.parse` | `core/Caller.ts` | |
| 10 | `generate(env, {caller, sessionId, message})` twice | worked: `final_answer`, `current_time` executed (`session_tool_calls` = 1), second turn ok. Unwritten rule (only in the `Support.ts` header): services never commit; seed and create are lost without `uow.commit()`; `generate` commits itself | `Support.ts` | 2 s |
| 11 | `addSessionMemory`, `searchSessionMemory` | **`{"hits":[]}`**, silently. A fact in a `chat` session has `session` visibility, never found across sessions, even by its owner (`visibleTypes`, `SessionMemoryForget.ts`). Fixed with `ownSessionId: session.id`. No notice | `SessionMemory.ts:739-800`, `SessionMemoryForget.ts` | |
| 12 | first memory query | passed a plain object with a cast: **`TypeError: undefined is not an object (evaluating 'scope.agentRefs')`** at `MemoryQuery.ts:69`, raised from `Memories.ts:430` in the repository. The parameter is the parsed type `MemoryQuery`; fix `MemoryQuerySchema.parse({ match: { text } })`. Partly self-inflicted (my cast), but the service does not validate its input | `MemoryQuery.ts` | |
| 13 | embedding `fake` | set in `createSessionEnv({memory:{embedding}, searchEmbedding})` and again as `embedding:` on every search call (and in the `memory` plugin row). Nothing embeds during a turn: I had to call `drainEmbeddings(env, embedding)` (docs/MEMORY.md, not README): claimed 5, embedded 5 (4 edges, 1 fact). Missing `embedding:` on a call degrades quietly to keyword | `MEMORY.md`, `SessionEmbedding.ts` | |
| 14 | `searchSessionHistory` | `none`: mode `keyword`, 2 hits; fake: `hybrid`, 4 hits, `semantic: true`. `tenant: "default"` typed by hand | `SessionHistorySearch.ts` | |
| 15 | `readSessionHistory(... scopes:["turn_full"], turns:{ids:[turnId]})` | worked; one turn returns 9 messages with roles `user, step, assistant, step, tool, step, step, assistant, step`: internal `step` markers are exposed | `SessionHistoryRead.ts` | |
| 16 | shutdown | the process exits after `kernel.dispose()`; `uow.rollback()` after dispose throws a MikroORM/kysely error. Ordering is unwritten | | |
| 17 | `bunx tsc -p .` | passes in 1.3 s; the casts I had added were unneeded (removing all still type-checks) | | 1.3 s |

Final consumer: 14 module paths from 5 packages (`sessions/services/{Support,Sessions,SessionSeed,SessionGeneration,SessionHistorySearch,
SessionHistoryRead,SessionMemory,SessionEmbedding}`, `sessions/Agents`, `sessions/MemoryQuery`, `plugin-agent/Host`, `plugin-providers/Resolve`,
`plugin-storage/Storage`, `kernel`), none documented in the three docs.

### 3.3 Docs wrong or missing

Wrong: PACKAGES.md "libSQL is built into `storage`" (also contradicted two sentences earlier); README "Tests are BDD only" (48 non-BDD
`*.test.ts` files exist, plus a `test:unit` script); "32 tables" is 31; PACKAGES.md says the checkout "needs no `bun install`" while resolved
third-party frames point into the checkout's `node_modules/.bun`.
Missing: how to create a session and run a turn; `SessionEnv`; seeding session types; the fake provider; transaction ownership; memory
visibility; the embedding drain; the `plugin-*` set an offline boot needs; any runnable session example (`LiveSession.ts` needs a real model).

## 4. Ranked friction list

| rank | severity | friction | evidence | minimal API that removes it |
|---:|---|---|---|---|
| 1 | blocker | No supported path from a booted kernel to a session turn: 14 module paths, a 17-field `SessionEnv`, a hand-built agent source | steps 5-7; wiring exists only in `FullLoopSteps.ts` | `openHost(...)` returning `Host.session().say()` (section 6) |
| 2 | blocker | `createSession` fails on a fresh store; the seeder is undocumented; the test helper is not importable | step 8, `no active session type 'chat'` | seed on open (default on), or seed lazily in `createSession` |
| 3 | high | Memory search silently empty for a session's own fact | step 11 | `memory.search({sessionId})`; a `notice` when facts were hidden by visibility |
| 4 | high | Embedding configured in 4 places; needs a host-scheduled drain; forgetting either degrades quietly | step 13 | one `embedding` on the host; `drainEmbeddings: "after-turn"` |
| 5 | high | Transaction ownership is the caller's (commit after create, seed, add; `generate` is the exception); teardown order unwritten | steps 10, 16 | every host method commits; `host.close()` disposes unit then kernel |
| 6 | medium | Default `consumer-init` set cannot boot plugins or open storage; doc contradicts itself on libSQL | steps 1-2 | `--preset sessions-offline` (the 16-package closure) and a `main.ts` that runs a session |
| 7 | medium | Parameter types are output types (`AiCaller`, `MemoryEmbedding`, `MemoryQuery`): hand-written defaults, or a crash inside the repository | steps 9, 12 | accept `z.input` types and parse at the service edge |
| 8 | medium | `read` returns internal `step` messages | step 15 | `roles` filter, default user, assistant, tool |
| 9 | low | Consumer contract test covers only `minimal-cli.ts` | `consumers.feature` | add `consumer-sessions.ts` to it |
| 10 | low | Fake provider and its scripted tool call only in PLUGINS.md | step 3 | README line plus the example above |
| 11 | low | `config/plugins.yaml` uses `./packages/...` paths that work only inside this repo | file | ship `plugins.consumer.yaml` with package specifiers |

## 5. What to cut, freeze or merge

"Freeze" = keep and test, mark experimental, remove from the consumer-facing docs, no new work.

| action | what | size | risk |
|---|---|---|---|
| Cut | the 68 zero-reference exports (2.3) | 360 lines | very low (compiler-checked) |
| Cut | tables `session_events`, `tenant_stream`, `session_workers` (no repository, no reader) | 3 tables, about 75 lines of entities | very low; the schema is create-if-missing. Check docs for any mention first |
| Cut | `storage/Blobs.ts` S3 trace store and `SplitTraceStore`, `FallbackTraceStore`, `MemoryTraceStore` | about 380 lines | low (no caller); skip if S3 traces are planned |
| Cut | dead settings (`maxTurnsPerTenant`, `idleSeconds`, `defaultHarness`, `summarizePrompt`) and the unused `idle` state | about 20 lines | low; strict schemas would reject stored documents that carry them, so check stored data |
| Cut | `Replay` harness, `CommandsHook`, `kernel/reload/bench`, `pi_atlas_mcp.ts` if unused | about 270 lines | low; `pi_atlas_mcp` is referenced by file path, check first |
| Freeze | feedback: `SessionFeedback` 411, repo 67, entities, records | about 520 lines, 2 tables | low |
| Freeze + merge | costs and prices: `SessionCosts` 219 plus `core/models/Pricing.ts` 304 (tests-only) into one pricing path | about 520 lines, 1 table | medium: cost reporting may be a real requirement |
| Freeze | tenant-layer and session-layer settings writers | about 450 lines, 2 tables | medium: the ladder reads them every turn; they need a consumer API before they are real |
| Freeze | fork, takeover, regenerate, edit, answer, retention, backfill, recovery services | about 1,300 lines | medium: durability (recovery, takeover) is a design promise |
| Merge | the three 12-line CLI plugin shims (`ClaudeCode`, `Pi`, `Codex`) into one parametrised plugin | 36 lines, 3 rows | low |
| Merge | `plugin-clock`, `-storage`, `-models`, `-skills`, `-prompts` (61 to 372 lines, 0 to 1 importers each) into one package with several entries (as `plugin-tools` already does) | about 700 lines, 5 packages to 1 | low to medium: reload bundling treats entries as the unit |
| Merge | storage drivers (62, 92, 192 lines) into `storage` subpaths with optional peer dependencies | 3 packages to 0 | medium: by-name lazy loading is a stated rule (PACKAGES.md rule 4) |
| Freeze | gateway, 2 of 3 CLI bindings, and the CLI machinery until a consumer needs Claude Code or Codex on a non-native model | about 4,000 lines | high if on the roadmap: it is the only path to Claude Code on Bedrock; stub-tested only |

If the cut and freeze rows are taken: about 1,100 lines deleted, 3 tables dropped, about 3,300 lines frozen, first schema 31 to 26 tables
(feedback x2, prices, tenant settings and session settings made opt-in).

## 6. A minimal consumer API (sketch, 56 lines)

```ts
// @agent-harness/host: one import. Everything is built from the registries the kernel already has.
export interface HostOptions {
  plugins: string | PluginRow[];                    // a plugins.yaml path, or rows (package specifiers allowed)
  storage?: string;                                 // default "libsql:./data/app.db", or the `storage` row's url
  embedding?: { model: string; dimensions?: number } | "none";   // the ONE place; default "none"
  agent: { model: string; instructions?: string; tools?: string[]; harness?: string };
  tenant?: string;                                  // default "default"
  seedTypes?: boolean;                              // default true
  drainEmbeddings?: "after-turn" | "manual";        // default "after-turn" when embedding is set
}
export function openHost(options: HostOptions): Promise<Host>;

export interface Host extends AsyncDisposable {     // dispose: close the unit, then the kernel
  readonly kernel: IKernel;
  session(caller: Caller | string): Promise<SessionHandle>;       // owner = caller id; commits
  open(sessionId: string, caller: Caller | string): SessionHandle;
  memory(caller: Caller | string): MemoryApi;
  history(caller: Caller | string): HistoryApi;
  drain(): Promise<{ embedded: number; failed: number }>;         // for "manual"
}
export interface SessionHandle {
  readonly id: string;
  say(message: string, opts?: { instructions?: string; stream?: boolean }): Promise<Turn>;   // commits
  turns(): Promise<TurnSummary[]>;
  read(turnId: string, opts?: { roles?: Array<"user" | "assistant" | "tool"> }): Promise<ReadTurn>;
}
export interface Turn {
  id: string;
  state: "final_answer" | "failed" | "suspended" | "canceled";
  text: string;
  toolCalls: { name: string; ok: boolean }[];
  usage: { inputTokens: number; outputTokens: number; costUsd?: number };
}
export interface MemoryApi {
  add(sessionId: string, fact: { kind: string; statement: string }): Promise<{ id: string }>;
  search(q: string | { text?: string; pattern?: string; mode?: SearchMode; limit?: number; sessionId?: string }):
    Promise<{ hits: FactHit[]; semantic: boolean; notice?: string }>;   // notice: "2 facts hidden by visibility"
}
export interface HistoryApi {
  search(q: string | { query?: string; pattern?: string; mode?: SearchMode; excludeSessionIds?: string[]; limit?: number }):
    Promise<{ hits: HistoryHit[]; mode: SearchMode; semantic: boolean; notice?: string }>;
}
// Everything else (branching, feedback, costs, takeover, settings layers, approvals) stays under @agent-harness/sessions/... and out of the guide.
```

It replaces the 14 module paths, `createSessionEnv`, `StaticAgentSource`, `registryAgent`, `seedSessionTypes`, the unit of work and 4 copies
of the embedding setting. By my reading it is a facade of roughly 250 lines over what exists (the pieces all ran in the experiment), which
suggests the lower layers' shapes are fine and the missing piece is this seam; the 11,723 lines of services stay behind it.

## 7. Caveats

- Part C used my knowledge of the repo's tests to shortcut reading, so the timing understates a newcomer's cost. Paths not tried: CLI harnesses,
  Postgres, hot reload, approvals, sub-agents.
- Table reader/writer columns come from grepping `uow.<repo>` use and reading; verify before deleting a table.
- Class members and object fields are not tracked by the export scan; "used" means the symbol is imported somewhere.
