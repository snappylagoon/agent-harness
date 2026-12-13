# Consolidation plan

Status: **executed** (phases 0 to 6 are merged; the changelog and `docs/REVIEW_GUIDE.md` say what changed and what is left open). Originally a proposal, built from the nine investigations in [investigations/](investigations/README.md) (code at `d59f063`,
read-only). Goal: one place for each concern (host setup, configuration, shared helpers), fewer ways to be wrong, and a surface a
consumer can use without reading internals. No new features until phases 0 to 2 are done.

## What the investigations found, by theme

| Theme | Evidence | Report |
|---|---|---|
| **Real defects** (3 high, 11 medium in the sessions services; more elsewhere) | an unbounded neighbour scan under a lock; locks held across network calls; null-tenant facts stall the embedder; deadlock cycles; attempt accounting; a tenant can raise `budget.maxCostUsd` and `autoApprove` | 07, 02 |
| **Proven small bugs** | `/^s/` typo in summarize; two token estimators disagree (80 CJK characters = 20 or 80 tokens); a tool-output cap splits an emoji; Ollama's overflow is not classified, so recovery never fires; `normalStatement` and `normalised` disagree; two `newId()` formats | 04, 08 |
| **Scattered host assembly** | about 21 `createSessionEnv` sites; embedding entered in 4 to 5 places; the static `env.harnesses` would refuse a plugin CLI harness; `worker` vs `claimedBy` mismatch; test worlds mount a manual clock but pass the system clock | 01 |
| **Too many config homes** | 142 settings, 88 rows with a second home, 16 dead keys; tenant layer narrows only 15 of 54 keys; a request budget replaces the agent's | 02 |
| **Repetition** | 15 product clusters; side-call plumbing hand-written 5 to 8 times; six truncation helpers; five timeout races; 43 repeated test steps | 08, 05 |
| **Logic in text** | the kept-message `lastIndexOf` cut; 332 error-code literals; 89 event-kind literals; 21 trace id templates | 04 |
| **Heavy structure** | `Operations.ts` has 9 responsibilities and 68% coverage; `Turn.start` is 297 lines at complexity 70; 3 file-level cycles | 05 |
| **Surface** | 928 deep imports over 163 modules; a public surface is about a quarter of today's exports; restricted `exports` is workable | 09 |
| **Scale** | one 5,000-row scan costs 0.55 to 0.69 s and about 1 GB; on SQLite and libSQL it grows to 10 to 18 s at 250k rows for lack of an index; recall of the bounded scan falls to 0.016 at 250k and nothing tells the caller | 06 |
| **Scope and docs** | 38% of exports have no importer (68 referenced nowhere); 7% of code reachable only from tests; the docs never mention sessions, so a new consumer needs 14 undocumented imports | 03 |

## Principles

1. **Fix what is wrong before moving it.** Phase 0 changes behaviour on purpose and is small. Everything after is behaviour-preserving, guarded by the 1,500 tests plus new characterization tests.
2. **Guards first, then conversions.** Each cleanup starts with a ratchet test that fails on new instances and tightens as old ones go.
3. **One home per concern.** Each phase names the home and deletes the others.
4. **No renames for taste.** The roughly 800 `Ai*` type names stay; only the 14 true cross-package collisions are fixed.

## Phases

### Phase 0: defects (three parallel tracks, small, behaviour changes on purpose)

- **0a, embedder and memory safety** (sessions services, storage repositories): bound `neighbours` and `sameStatement`; stop holding locks across embed and judge network calls (embed first, then lock and write); make null-tenant facts embeddable or refuse them cleanly; lock-order fixes for the resolver, `removeEverywhere` and requeue; consistent attempt accounting (a model outage must not give up batches; one limit applied everywhere; `embeddingStatus` reads the same limit); sub-agent unit leak and the `subagent` type race; record embedding and judge usage outside the rolled-back pass; the missing `embedded_at` index; tell the caller when a semantic scan was cut by its bound. Add the PostgreSQL two-unit scenarios the review listed.
- **0b, settings safety** (settings ladder, agent config, host members): every ladder key gets a kind, and a tenant cannot raise a limit or `autoApprove` over its type; a request's `budget` narrows instead of replacing; one default for `keepRecentTurns` and `keepRecentBatches`; one storage default name; the operation spend cap applied to the permission check and to `Agent.operation`; `env.harnesses` includes plugin CLI harnesses; one `worker` string; the env clock follows the clock seam.
- **0c, proven small bugs and shared primitives** (core, agent records, bindings): the `/^s/` typo; one token estimator used everywhere; one well-formed truncation helper with one marker style; id-tolerant parsing in fact extraction, recall and resolve (as `keep_messages` already has); Ollama's overflow classification via a shared classifier with Bedrock; one `normalStatement`.

### Phase 1: guards and shared homes (parallel with phase 2 start)

- Ratchet guards from report 04: error codes, event kinds, markers, operation names, MCP names; a duplication guard for the helpers 08 lists.
- Constants modules: `AiErrorCode`, event kinds, the operations table, `SearchMode`, the MCP name helper, the lead sentences.
- Shared helpers in one place: mutex, deferred, abort and timeout helpers, deep copy, ids (needs decision 4), Bedrock and Ollama shared error and retry code.
- Tests: one scripted model, one registration per step text, world setup extracted.

### Phase 2: host and configuration

- **2a, host:** `packages/host` with `createHost` and a handle (`env`, `withEnv`, `start`, `dispose`); seams for `embedding`, `access`, `screen` and `traceStore` on the clock pattern with live getters; a one-line fix for the client's forever-cached bindings first; `createSessionEnv` stays public for unit tests; migrate the test worlds one at a time; a guard that restricts `createSessionEnv`.
- **2b, configuration:** four layers (code default, deployment files, session-type database settings, per-call narrowing); delete the 16 dead keys (decision 6); embedding has one home; prompts have one injection path; `explain(setting)` and a `doctor` output built on the existing `describe()` and provenance; the precedence table into the docs.
- **2c, consumer proof:** the throwaway consumer from report 03, turned into a test and a "getting started" doc that uses only the host. It is the acceptance test for 2a and 2b.

### Phase 3: structure (after 2a so it does not fight the same files)

- Characterization tests for the uncovered operation nodes (title, classify, decide, `Alongside`, `Announcing`) and for `SessionMemory` add, edit and remove.
- Split `Operations.ts` into one file per node and add the `SideCall` module with an `OperationNode` base; `Operations.ts` stays as a re-export until phase 4. Store the summary `body` on `AiSummarized` so the `lastIndexOf` cut goes.
- Then the other splits in order of risk: `SessionMemory`, `TurnRunner` (with injected delegates to break its cycle), `SessionEmbedding`, `Journal`, `Agent`, `Catalogue`.

### Phase 4: public surface (after phase 3: file moves change deep paths)

Entry modules per package, a restricted `exports` map with a repo-only condition so tests keep deep imports, the codemod for the 928 statements, the guard, and a changelog convention for consumers pinned to a commit. `./*` is removed last, so the step is reversible until then. The kernel reports a missing export instead of silently falling back to a non-reloaded import.

### Phase 5: scale

Order from report 06: the recency index and the bounded `neighbours` (phase 0a); a Float32 BLOB column (about 5 times smaller, scan plus cosine about 80 ms at 5,000); an `IVectorIndex` port with brute force as the default and an exact SQL implementation on sqlite-vec or libSQL; pgvector (through a container, since the embedded server has none) or an in-process index past roughly 250,000 to 500,000 vectors per tenant, with visibility always a database join. libSQL's DiskANN is not usable today (54 s to build 1,000 vectors, a process abort on one query shape).

### Phase 6: prune, freeze, review

Cut the dead code list from report 03 (about 1,100 lines, 3 tables, all low risk). Mark the freeze list experimental and out of the default set. A person reads the sessions services, the drain and the tools plugin in one day using report 07's reading order and checklist.

## Dependencies

```mermaid
flowchart LR
  P0a["0a embedder and memory safety"] --> P5["5 scale"]
  P0b["0b settings safety"] --> P2b["2b configuration"]
  P0c["0c small bugs and primitives"] --> P1["1 guards and shared homes"]
  P1 --> P3["3 structure"]
  P2a["2a host and seams"] --> P2c["2c consumer proof"]
  P2b --> P2c
  P2a --> P3
  P3 --> P4["4 public surface"]
  P2c --> P6["6 prune, freeze, review"]
  P4 --> P6
  P5 --> P6
```

Parallel tracks: 0a, 0b and 0c at once; then phase 1 with 2a and 2b; 3 after 2a; 5 any time after 0a.

## Effort (the investigators' estimates, in working days)

Host and seams 8 to 9; public surface 5 to 6; phases 0 and 1 a few days each in parallel; the splits and the scale work are each several days. With agents in parallel worktrees the elapsed time is shorter, and the bottleneck becomes review and merging.

## Decisions needed

1. **Cut list:** approve deleting the dead code in report 03 (68 dead exports, 3 tables with no repository, S3 and extra trace stores, `Replay`, `CommandsHook`, `reload/bench`)?
2. **Freeze list:** which of these do you want to keep active? Feedback, costs and pricing, the two settings writers, fork, takeover, regenerate and retention services (about 3,300 lines, 5 tables), and the gateway with two of the three CLI harness bindings (about 4,000 lines). Anything you don't need now is marked experimental.
3. **Tenant narrowing:** make every ladder key declare a kind, so a tenant can only narrow? (A behaviour change; I recommend yes.)
4. **Id format:** `core` produces 32 hex characters and `sessions` a dashed UUID. Pick one (I recommend the dashed UUID). Nothing is persisted outside tests.
5. **Spend cap on the permission check and `Agent.operation`:** enforce `maxOperationTokens` there too? (Done: both use `SideCall.ts`; the permission check counts the batch's running spend. A bad `SKILL.md` front matter is a `SkillRefused` naming the file.)
6. **Dead settings:** may we delete the 16 dead keys, including the whole `codeSandbox` group? Do any of your other repos read them?
7. **Strict exports:** fail on any internal import from a consumer or example from day one, or warn first?
8. **Tenancy in the host:** one tenant per host, or per session as the store has it today?
9. **Lead-session deletion:** also delete the sub-agent sessions it started? (Open since the end-to-end round; I recommend yes.)
10. **Vector storage:** go to a BLOB column and an `IVectorIndex` port, with pgvector through a container when needed?

## Not doing

Renaming the `Ai*` types; adding features before phases 0 to 2 are done; replacing the plugin kernel; making libSQL DiskANN work.

## Removed

The session cut (branch `feature/session-cut`, one commit per cut; lines are source added/removed, then tests added/removed).
The app has no users, so nothing was deprecated and nothing migrated.

| # | Commit | What was cut | Source | Tests | Tables |
|---|---|---|---|---|---|
| 1 | `cfb6b0e` | Takeover: `SessionTakeover` (`takeOverTurn`, `TAKEOVERS`, `INTERRUPTED`), `Turns.takeOver`, `AiSuspension.interrupted` | +6 -174 | +2 -52 | none |
| 2 | `cfb0c9b` | Retention purge: `SessionRetention`, `Sessions.expired`, the `retention` settings group and its seed values | +7 -156 | +4 -49 | none |
| 3 | `b30270a` | Search backfill: `SessionSearchBackfill`, `embeddingJobs.unqueued`, `edges.turnsWithoutEdges`, their scenarios | +7 -182 | +5 -246 | none |
| 4 | `f40c7d3` | Tenant price list and costs: `SessionCosts`, `ModelPrice` (record, entity, repository), tenant-list pricing in `Usage.ts`, usage reads only costs used | +44 -545 | +4 -35 | `model_prices` |
| 5 | `fd8fe95` | Tenant and session settings layers: both writers, `describe()`, the ladder's reading, `settings_version`, `SettingKind` and friends | +40 -956 | +4 -13 | `session_type_tenant_settings`, `session_settings` |
| 6 | `378f136` | Trace stores: `storage/Blobs.ts` (S3), `SplitTraceStore`, `FallbackTraceStore`, `MemoryTraceStore`, the `code_sandbox` trace segment | +10 -406 | 0 | none |
| 7 | `b77bde2` | 34 zero-reference exports, `Replay` harness, `kernel/reload/bench`, `tools/Sandbox.ts` (`CodeTools`), the `codeSandbox` settings group | +4 -675 | +0 -4 | none |
| 8 | `fb4ca2d` | Dead settings: `limits.maxActivePerOwner`, `title.retitleEveryTurns`, `prompt.inputs`, the prompt pin, `generation.embedding`, `operations.memoryResolve`, `runtime.runtime` | +8 -66 | +7 -10 | none |
| 9 | `9d07b1a` | Tables with no repository or reader | +5 -50 | 0 | `session_events`, `tenant_stream`, `session_workers` |

Tables: 31 before, 25 after (the schema in a fresh database). Repositories on the unit of work: 21 before, 19 after.

Kept although the evidence listed them as unused: feedback (including its four edit and remove functions), approvals,
`answerTurn`, jobs, sub-agent sessions, stale-turn recovery, the turn feed, the search and memory family, the harness paths,
`CommandsHook` (the Claude Code binding runs it as its `PreToolUse` hook), `pi_atlas_mcp` (the Pi binding's adapter), the
Postgres driver, the plugin-trace builder, the session-type settings layer, and the offering-pricing cost wiring. A budget by
cost (`maxCostUsd`) now needs priced offerings: a model with no pricing records `costUsd: null`.

Not cut: the `idle` session state. Its guards sit in `SessionBranching.ts`, which the branching work owns; removing
`SessionState.Idle` needs a one-line edit in two guards there, after that work lands.
