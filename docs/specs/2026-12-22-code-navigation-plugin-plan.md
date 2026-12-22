# Code-navigation plugin (`plugin-code-graph`): plan

Status: Built (`cg0` to `cg4` and documentation in [CODE_GRAPH.md](../CODE_GRAPH.md), 2026-12-22): `packages/plugin-code-graph` (`@agent-harness/plugin-code-graph`, plugin id `code-graph`) with the three pure state machines, proportional `<22,000`-char `<line>\t<code>` `explore` spine + off-spine skeletons, Tier-0 TS/JS and polyglot extractors with `surface_sha` early cutoff, `bun:sqlite` WAL+FTS5 per-family store with content-addressed worktree sharing, `impact` blast radius with `rg` lexical residual cross-check and `unknown` zero-caller risk protection, Cordis/EventBus/HTTP framework synthesizers, and deployment/module registration. Open: `cg5` (live model benchmark report in `docs/specs/reports/`) and `cg6` (optional sidecar Tree-sitter `.wasm` pack and SCIP protobuf overlay). Evidence base: [the eight-repository comparison](research/2026-12-22-code-graph-navigation-comparison.md).

---

## 1. Goal and non-goals

### Goal
Give `agent-harness` agents a fast, deterministic, zero-API-cost code-navigation tool (`code_graph`) that answers structural, flow, and change-impact questions in **1–2 calls** instead of 10–25 `grep` + `file_read` round-trips—while respecting `agent-harness` folder boundaries, secret-path guards, git worktrees, multi-repo projects, compiled sidecar bundling (`docs/BUNDLE_CONTRACT.md`), and SQLite lease rules (`docs/SQLITE.md`).

### Non-goals
- **No source-code mutation (`rename`, `edit`):** `agent-harness` already owns file edits (`file_write`), approvals, and per-turn workspace snapshots + Undo (`docs/CHANGES.md`). `plugin-code-graph` is strictly read-only.
- **No LLM or embedding pass required to index:** Local indexing must work offline in milliseconds-to-seconds with zero provider credentials. Optional SCIP overlays upgrade edge precision without blocking cold starts.
- **No raw Cypher or SQL exposed to the model:** Prevents combinatorial variable-length traversal blowups and schema hallucinations.
- **No bulk AST rows inside `agent.db`:** Indexing a 5,000-file repository produces ~60k nodes and ~150k edges. Writing derived AST bursts into `ctx.data` (`agent.db`) would contend with `turn.execute` write leases (`docs/FREEZE.md`), hit the 600/min plugin-data rate limit, and flood `plugin_events`.

---

## 2. Where it fits in `agent-harness`

| Concern | `agent-harness` seam / primitive reused | Why |
|---|---|---|
| Plugin package & manifest | `packages/plugin-code-graph` (`plugin.json`, `id: "code-graph"`, `category: "other"`, `capabilities: ["contribute_tools", "events_subscribe:turn.*", "events_publish"]`) | Matches core-plugin-as-repo layout (`docs/PLUGINS.md`); bundled entry registered in `apps/agent-harness-api/src/Modules.ts` |
| Agent tool surface | One read tool `code_graph` (`access: "read"`, `op`: `explore` default, `impact`, `outline`, `status`) registered in `ctx.tools` | Follows the merged-`op` convention of `file_read`, `issue_read`, `skill_read` and `review`; keeps schema tokens <700 |
| Folder & secret security | Reads reachable session folders via sibling `tools-builtin` `workspace`/`folders` callbacks (same pattern as `plugin-script-tools`); filters every path with `holdsSecrets` and `SKIPPED` (`FilePaths.ts`) | Never indexes or serves `.env`, `.ssh`, `.git`, keys, or paths outside the session's authorized folders (`sessionReach`) |
| Background parsing & CPU isolation | Dedicated `WorkerId.CodeGraph` in `packages/core/src/Workers.ts` (`packages/plugin-code-graph/src/IndexWorker.ts`), built with `BuildSidecar.ts --registered-workers` | Keeps AST extraction and initial graph build off the main host event loop and satisfies `BundleGuards.test.ts` |
| Derived graph storage | Built-in `bun:sqlite` under `<data>/code-graph/families/<family_id>.sqlite` (WAL mode, `synchronous = NORMAL`, FTS5, 1 writer in `IndexWorker` + 1 `{ readonly: true }` reader in host) | Zero new npm dependencies (`NoNewDependency.test.ts` stays green); 100% compatible with `bun build --compile`; zero contention with `agent.db` |
| Post-turn freshness | Subscribes to `turn.*` completion events via `ctx.pluginEvents` + fast query-time `(size, mtime_ms)` → `sha256` drift checks (optional `fs.watch` where supported) | Reuses `@agent-harness/event-bus` instead of polling loops; guarantees dirty files are detected even before a background refresh finishes |
| Multi-repo & worktrees | Groups checkouts by `git rev-parse --git-common-dir` (`RepoFamily`); routes `repo` across reachable folders / project repos (`docs/PROJECTS.md`) | Linked Orca/council/issue worktrees share 99% of content-addressed file extracts without re-indexing trunk |

---

## 3. State machines, events and invariants

Following `AGENTS.md`, every lifecycle is owned by a pure reducer over a discriminated union (`as const` enum kinds, exhaustive `switch` ending in `assertNever`, no loose `isLoading`/`isReady`/`isStale` boolean bags).

### 3.1 Checkout index lifecycle (`RepoIndexState`, `reduceRepoIndex`)

```mermaid
stateDiagram-v2
    [*] --> Unindexed
    Unindexed --> Building: build_requested
    Building --> Ready: build_succeeded (matching generation)
    Building --> Contended: lock_contended
    Building --> Failed: build_failed
    Contended --> Building: retry_scheduled
    Ready --> Refreshing: dirty_detected / refresh_requested
    Refreshing --> Ready: refresh_succeeded (matching generation)
    Refreshing --> Ready: refresh_failed (keeps last good snapshot + records warning)
    Ready --> Rebuilding: corruption_detected / schema_upgraded
    Rebuilding --> Ready: build_succeeded
    Rebuilding --> Failed: build_failed
    Failed --> Building: build_requested
```

```ts
export const RepoIndexPhase = {
  Unindexed: "unindexed",
  Building: "building",
  Ready: "ready",
  Refreshing: "refreshing",
  Rebuilding: "rebuilding",
  Contended: "contended",
  Failed: "failed",
} as const;
export type RepoIndexPhase = (typeof RepoIndexPhase)[keyof typeof RepoIndexPhase];
```

| State (`RepoIndexState`) | State-specific fields | Event (`RepoIndexEvent`) | Guard | Next state | Notes / invariants |
|---|---|---|---|---|---|
| `unindexed` | `checkoutRoot` | `build_requested(gen, at)` | — | `building` | Lazy: triggered on first `code_graph` call or explicit warmup, never scans `$HOME` or `/` |
| `building` | `generation`, `startedAt`, `filesDone`, `filesTotal` | `build_progress(gen, done, total)` | `gen === state.generation` | `building` | Stale generations (`gen < state.generation`) return `{ state, applied: false }` |
| `building` | same | `build_succeeded(gen, snapshot)` | `gen === state.generation` | `ready` | `snapshot` carries `headSha`, `fileCount`, `nodeCount`, `edgeCount`, `builtAt` |
| `building` | same | `lock_contended(gen, holderPid)` | `gen === state.generation` | `contended` | Non-blocking lock check; queries degrade gracefully instead of hanging |
| `building` | same | `build_failed(gen, reason)` | `gen === state.generation` | `failed` | Records bounded error summary |
| `ready` | `generation`, `snapshot`, `lastWarning?` | `dirty_detected(nextGen, paths)` | `paths.length > 0` | `refreshing` | Keeps `snapshot` readable throughout `refreshing` (readers never block!) |
| `refreshing` | `generation`, `snapshot`, `dirtyCount`, `startedAt` | `refresh_succeeded(gen, nextSnapshot)` | `gen === state.generation` | `ready` | Clears `lastWarning` |
| `refreshing` | same | `refresh_failed(gen, warning)` | `gen === state.generation` | `ready` | Preserves last good `snapshot` with `lastWarning` attached |
| `ready`, `refreshing` | `snapshot` | `corruption_detected(nextGen)` | — | `rebuilding` | Quarantines/deletes corrupt SQLite file in worker and rebuilds from disk |
| `contended`, `failed` | `reason` | `build_requested(nextGen, at)` | `nextGen > state.generation` | `building` | Explicit or backoff retry |

**Derived UI/tool flags (pure projections, never stored):**
- `canServeGraph(state)`: `state.phase === "ready" || state.phase === "refreshing"`
- `isBusy(state)`: `state.phase === "building" || state.phase === "refreshing" || state.phase === "rebuilding"`

### 3.2 Per-file query freshness (`FileFreshness`, `classifyFileFreshness`)

Evaluated per contributing file at query time within a bounded `200ms` stat/hash budget (`validateAnswerFiles`):

```ts
export const FileFreshnessKind = {
  Fresh: "fresh",
  DriftedOnDisk: "drifted_on_disk",
  DeletedOnDisk: "deleted_on_disk",
  ExcludedSecret: "excluded_secret",
  Unindexed: "unindexed",
} as const;
```

- **`fresh`**: `{ kind: "fresh", contentSha256, lineCount }` — `(size, mtimeMs)` matches indexed row, or recomputed SHA-256 matches `content_sha256`. **Only `fresh` permits indexed `[startLine, endLine]` slicing.**
- **`drifted_on_disk`**: `{ kind: "drifted_on_disk", indexedSha256, diskSha256, diskText }` — file was edited after the last index sync. **Invariant (anti-mis-slicing rule):** `explore` never slices `diskText` using stale index line numbers; if the file fits its byte share, it serves the whole current file with `<line>\t<code>` and a `drifted_on_disk` note; otherwise it withholds the slice and emits a 1-line banner telling the agent to call `file_read` on that path.
- **`deleted_on_disk` / `excluded_secret` / `unindexed`**: omitted from code slices (`excluded_secret` never leaks file existence or contents).

### 3.3 Caller & blast-radius epistemic certainty (`CallerCertainty`, `classifyCallerCertainty`)

Prevents the #1 static-graph failure mode where an agent sees `0 callers` and falsely concludes code is dead or safe to break:

```ts
export const EpistemicTier = {
  ExactZero: "exact_zero",
  Exact: "exact",
  LowerBound: "lower_bound",
  Unverified: "unverified",
} as const;
```

| Condition | Verdict (`EpistemicTier`) | Derived `ImpactRisk` when `callers === 0` | Compact note (`<=140` chars) |
|---|---|---|---|
| Target not in index or repo `phase !== ready` | `unverified` | `unknown` | `"Target not indexed or index refreshing; fall back to grep/file_read."` |
| Static callers = 0, `rg` residual = 0, 0 dynamic/unresolved boundaries, target file `fresh` | `exact_zero` | `low` | `"Confirmed 0 static callers and 0 rg lexical references across indexed scope."` |
| Static callers = 0, but `rg` found `K` unlinked occurrences OR unresolved receiver/dynamic boundary exists | `lower_bound` | `unknown` | `"0 static edges, but K lexical/dynamic boundary sites exist (see rg_residual / boundaries)."` |
| Static callers > 0, 0 unresolved boundaries & `rg` residual = 0 | `exact` | thresholded (`low`/`medium`/`high`/`critical`) | `"Static callers and rg lexical check agree."` |
| Static callers > 0, `rg` residual > 0 or dynamic dispatch boundary hit | `lower_bound` | max(thresholded, `medium`) | `"Static callers are a lower bound; K unlinked lexical/dynamic sites attached."` |

---

## 4. Storage schema (`bun:sqlite` per repo family)

All SQLite identifiers follow `AGENTS.md` `snake_case`. Checkouts sharing a normalized `git rev-parse --git-common-dir` (or standalone non-git folder realpath) map to `<data>/code-graph/families/<sha256_16>.sqlite`:

| Table | Primary Key & Indexes | Purpose |
|---|---|---|
| `schema_meta` | `(key)` | `schema_version`, `extractor_version`, `created_at` |
| `file_blobs` | `(content_sha256)` | Content-addressed parse cache shared across all worktrees of the repo family: `language`, `line_count`, `byte_size`, `surface_sha` (SHA-256 of exported symbol signatures), `ref_bloom` (64-bit/256-bit bloom filter of referenced identifiers), `parse_status` (`ok`, `partial`, `skipped_large`, `unsupported`), `extracted_json` (compact serialized defs + local refs) |
| `checkouts` | `(checkout_id)` | One row per worktree / folder root: `root_path`, `common_git_dir`, `head_sha`, `indexed_at`, `file_count`, `node_count`, `edge_count` |
| `checkout_files` | `(checkout_id, rel_path)`, idx `(content_sha256)` | Maps a worktree's relative path to `(content_sha256, size_bytes, mtime_ms, is_generated, is_test)` |
| `symbol_nodes` | `(checkout_id, node_id)`, idx `(checkout_id, name_lower)`, `(checkout_id, rel_path, start_line)` | Materialized symbols for active checkouts: `kind` (`function`, `method`, `class`, `interface`, `type_alias`, `enum`, `constant`, `route`, `heading`, `sql_table`), `name`, `name_lower`, `qualified_name`, `rel_path`, `language`, `start_line`, `end_line`, `signature`, `docstring`, `return_type`, `is_exported` |
| `symbol_fts` | FTS5 virtual table (`tokenize='unicode61'`) | Indexes `name`, `name_tokens` (camelCase/snake_case split), `qualified_name`, `signature`, `docstring`, `rel_path` |
| `name_segments` | `(checkout_id, segment, name_lower)` `WITHOUT ROWID` | Maps lowercase sub-words (`token`, `bucket`) to exact symbol names (`TokenBucket`) for zero-embedding prose-to-code bridging |
| `symbol_edges` | `(checkout_id, source_id, target_id, kind, call_line)`, idx `(checkout_id, target_id, kind)` | Directed edges: `kind` (`calls`, `imports`, `re_exports`, `extends`, `implements`, `references`, `routes_to`, `reads_table`, `writes_table`, `mentions`), `provenance` (`scip`, `ast`, `framework`, `heuristic`), `confidence` (`0.0–1.0`), `call_line` |
| `unresolved_refs` | `(checkout_id, from_node_id, ref_name, call_line)`, idx `(checkout_id, name_tail)` | Unbound references & parked `receiver.method` tuples (`ref_kind`, `receiver_hint`, `name_tail`) used for incremental resurrection, cross-repo linking and drop-census epistemic warnings |
| `missed_files` | `(checkout_id, rel_path)` | Coverage honesty ledger: `reason` (`parse_error`, `too_large`, `binary`, `unsupported_language`, `dynamic_eval`) |

### Why worktree sync is sub-second with this schema
1. **New worktree spin-up (Orca worker, Council member, issue task folder):** 99%+ of files in the new worktree have the exact same `content_sha256` as trunk's `file_blobs`. `IndexWorker` hashes only files whose `(rel_path, size, mtime)` differs from trunk (or reads `git status --porcelain` + `git diff --name-only <trunk_sha>`), reuses `file_blobs.extracted_json` without re-parsing, and resolves edges in one bulk `BEGIN IMMEDIATE` SQLite transaction.
2. **Body-local edit early cutoff (`surface_sha`):** When an agent edits lines inside `foo()` without changing exported signatures in `a.ts`, `a.ts` gets re-parsed and its outgoing edges update, while `surface_sha` stays identical—skipping reverse caller re-resolution across the rest of the repository.

---

## 5. Parser & precision ladder (bundle-safe, zero new npm dependencies in Phase 1)

`tests/guards/NoNewDependency.test.ts` forbids unapproved third-party npm dependencies, and `docs/BUNDLE_CONTRACT.md` forbids native `.node` addons or `import.meta.url` WASM paths inside the compiled binary. Therefore extraction sits behind one pure `LanguageExtractor` interface in a three-tier ladder:

1. **Tier 0 — Built-in zero-dependency extractors (Phase `cg1`, 100% compiled-bundle safe):**
   - **TypeScript / JavaScript / TSX / JSX**: Uses Bun's native `Bun.Transpiler` (`scanImports`) for exact ESM/CJS import/export edges paired with a fast deterministic lexical/brace CST scanner extracting functions, arrow functions, classes, methods, interfaces, type aliases, JSDoc comments, call sites (`fn()`, `obj.method()`, `new Cls()`), Express/Hono/Fetch routes, and `tsconfig.json` `paths` / workspace package aliases (`packages/*/package.json`).
   - **Multi-language structural scanners**: Deterministic comment/string-stripping declaration + import + call extractors for **Python** (indentation + `def`/`class`/`import`/`@decorator`), **Rust** (`fn`/`struct`/`enum`/`trait`/`impl`/`use`), **Go** (`func` with receiver types, `type struct/interface`, `import`), **Java / Kotlin / C#**, **SQL** (`CREATE TABLE`, `SELECT/INSERT/UPDATE` table edges), and **Markdown** (ATX headings + backtick symbol mentions).
2. **Tier 1 — Sidecar Tree-sitter WASM grammar pack (Phase `cg6`, optional resource folder):**
   - Loads `.wasm` grammars from an explicit resource directory (`AGENT_HARNESS_CODE_GRAPH_GRAMMARS_DIR`, packaged beside the sidecar like `speech-engine/` per `BUNDLE_CONTRACT.md` Rule 5) to expand deep AST coverage to 30+ languages without breaking `bun build --compile`.
3. **Tier 2 — Zero-dependency SCIP compiler overlay (Phase `cg6`, ~120 lines):**
   - Pure TypeScript proto3 `WireReader` (modeled on `spannercg`'s `scip-adapter.ts`, zero protobuf npm dep) that ingests `.scip` / `index.scip` artifacts when present, upgrading cross-file edges to `provenance: "scip"` (`confidence: 1.0`) and deleting covered `unresolved_refs`.

### Edge confidence & partitioning
Every `symbol_edges` row carries `provenance` and `confidence`:
- `scip` (`1.00`) → compiler-verified symbol occurrence.
- `ast` (`0.85–0.95`) → explicit import-bound symbol, same-file lexical target, or typed `this`/`self` member.
- `framework` (`0.75–0.85`) → synthesized route (`fetch('/api/x')` ↔ route handler), Cordis service (`ctx.<service>`, `definePlugin`), EventBus `EventType` publisher↔subscriber.
- `heuristic` (`0.25–0.60`) → unique bare-name fallback or multi-candidate receiver match. **Excluded from `impact` blast-radius walks above depth 1 unless `include_heuristic: true` is requested.**

---

## 6. The single agent tool: `code_graph`

### Tool contract (`snake_case` wire arguments)

Registered as `code_graph` (`access: "read"`, no user approval prompt required because paths are strictly intersected with the session's authorized `sessionReach` folders and filtered by `holdsSecrets`):

| `op` | Arguments | Purpose |
|---|---|---|
| `explore` *(default when `op` omitted)* | `query` (required: natural-language question, bag of symbols/files, or `"startSym endSym"`), `repo?`, `max_files?` (`1..15`, default tiered `4..8`), `include_tests?` (default `false` unless query mentions tests) | Returns YAML provenance header + branch/call flow spine + dynamic-dispatch boundaries + blast-radius summary + **verbatim `<line>\t<code>` slices** on-spine and **signature skeletons** off-spine, capped `<22,000` chars |
| `impact` | `target` (symbol name, `path::symbol`, or file path; optional when `diff_scope` is set), `diff_scope?` (`"unstaged" \| "staged" \| "head"`), `repo?`, `depth?` (`1..4`, default `2`), `include_heuristic?` (default `false`) | Depth-decayed blast radius grouped into `production`, `routes_and_events`, `direct_tests`, `indirect_tests`, plus `risk` (`low \| medium \| high \| critical \| unknown`), **`rg` lexical residual cross-check**, dynamic boundaries, and a `<=140`-char epistemic certainty note |
| `outline` | `path` (file or directory prefix), `repo?`, `max_depth?` | Compact structural skeleton: files, exported symbols, signatures, `[startLine..endLine]`, and incoming file importer counts (~150–400 tokens) |
| `status` | `repo?`, `check_paths?` (`string[]`) | Index lifecycle state, `built_at_sha` vs `head_sha`, worktree family cache hit ratio, and `missed_files` coverage check for `check_paths` |

### How `op: "explore"` turns a query into `<22 KB` of edit-ready context

1. **Query parsing & file pinning:** Extracts explicit file/line anchors (`packages/host/src/Host.ts:100-140`), `path::symbol` pins, `CamelCase` / `snake_case` / `SCREAMING_SNAKE` identifiers, and normalized prose tokens.
2. **Corroborated seeding + FTS5 BM25 + `name_segments`:**
   - Queries `symbol_fts` with BM25 column weights (`name=20, name_tokens=10, qualified_name=6, signature=2, docstring=1.5, rel_path=1`).
   - Expands prose tokens through `name_segments`.
   - Applies the **NL-stopword co-naming guard**: bare lowercase English words (`check`, `run`, `start`, `read`) only seed the top tier if another query token resolves to a symbol in that same file.
   - Pulls **1-hop in-file glue** (callers/callees of root hits living in already-selected files) so private bridging helpers appear automatically.
3. **25-step undirected Random Walk with Restart ($\alpha = 0.25$):**
   - Concentrates score onto symbols/files structurally connected to the query seeds and demotes isolated lexical collisions, generated files (`0.3x`), and test files (`0.4x` unless `include_tests` or test terms in query).
4. **Call spine + query-time dynamic-boundary scan:**
   - Finds shortest/longest high-confidence paths connecting named symbols (up to 7 hops).
   - If named endpoints fail to connect statically, scans comment/string-stripped endpoint bodies for dynamic boundaries (`obj[key]()`, `import(expr)`, `ctx.emit(...)`, `bus.publish(...)`, `Reflect.apply`) and emits the exact `file:line` + static key instead of fabricating an edge.
5. **Score-proportional byte budget (`MAX_EXPLORE_CHARS = 22_000`):**
   - Sized by repo tier (`12,000` chars for `<150` files; `17,000` for `<500`; `22,000` for `500+`), staying well below `MAX_OUTPUT_CHARS` (`100,000` in `Content.ts`) and MCP/CLI spill thresholds.
   - **On-spine symbols**: verbatim `<line>\t<code>` clusters merged across gaps `<= 10` lines, with named gap markers (`... (gap: helperFn (File.ts:88)) ...`).
   - **Off-spine containers & polymorphic siblings (`>=3` implementors of one interface)**: signature + line-range skeletons.
   - **Tail files (`<15%` of top RWR weight)**: 1-line `symbol (path:line)` pointers consuming zero slice budget.
   - **Anti-mis-slicing freshness check**: `drifted_on_disk` files are never sliced by stale line numbers.

### Output shape (YAML metadata header + Markdown code blocks)

Consistent with `agent-harness`'s YAML tool-result benchmark (`docs/specs/reports/2026-12-22-tool-result-yaml-benchmark.md`), metadata headers use `yamlText` followed by line-numbered code sections:

```text
status: ready
repo: agent-harness
head_sha: 2ade9cad (fresh)
epistemic: exact
files_shown: 4
files_omitted: 3
stale_files: []
spine:
  - bootHarness (packages/kernel/src/Boot.ts:42) --calls[ast,0.95]--> mountRegistries (packages/kernel/src/Boot.ts:118)
  - PluginTurnTools.tools (packages/host/src/PluginTurnTools.ts:74) --calls[ast,0.92]--> mayOffer (packages/host/src/PluginTurnTools.ts:40)
blast_radius:
  production_callers: 6
  direct_tests: [tests/kernel/Boot.test.ts, tests/host/PluginTurnTools.test.ts]

**`packages/host/src/PluginTurnTools.ts`** — mayOffer(function), PluggedRuntime.tools(method) [Read-equivalent]
40	export function mayOffer(row: { readonly status: string; readonly capabilities: readonly string[]; readonly trust: string } | undefined, enabled: boolean): boolean {
41	  if (row === undefined || row.status !== PluginStatus.Active || !row.capabilities.includes(PluginCapability.TurnTools)) {
...
```

### Error & fallback doctrine
- **Unindexed / building / contended / unknown `repo` name:** Returns a normal completed tool response (`status: building` or `status: unknown_repo` with `available_repos: [...]` and `"Use file_read or grep for this step"`), **never** throwing `AiToolFailure` (`isError: true`) so the model does not mark `code_graph` broken for the rest of the session.
- **Outside authorized folders or secret path (`holdsSecrets`):** Refuses closed with `outside_root` / `secret_path`.

---

## 7. `agent-harness`-specific synthesizers (eating our own dogfood)

In addition to standard TS/JS/Python/Go/Rust imports and calls, a small modular `Synthesizer` list (`packages/plugin-code-graph/src/synthesizers/`) adds high-value edges tailored to `agent-harness` and modern TS stacks:
1. **Cordis & Kernel Plugins (`cordis.ts`):** Links `definePlugin({ name, inject })` consumers to `new Service(ctx, "<service>")` providers and `ctx.<registry>.register("<id>", ...)` contributors! Asking *"who provides or consumes `turnTools`?"* traces across `packages/kernel`, `packages/host`, and `packages/plugin-*` in one hop.
2. **EventBus & Hooks (`events.ts`):** Links `bus.publish` / `EventType.<X>` producers to `bus.subscribe` / `useBusInvalidation` consumers, and `HookEvent.<X>` emitters to `registerHook` handlers.
3. **Protocol Catalogue ↔ Host Bindings ↔ SDK (`protocol.ts`):** Links protocol method ids (`"sessions.create"`, `"turns.start"`) across `packages/protocol`, `HOST_BINDINGS` in `apps/agent-harness-api`, and `client.<domain>.<method>` in `apps/agent-harness-client-sdk`.

---

## 8. Vertical slices and build order (`cg0` to `cg6`)

Each step is one self-contained, testable vertical slice:

| Slice | Scope | Proof / Tests |
|---|---|---|
| **`cg0` — Pure core & state machines** | Create `packages/plugin-code-graph` (`package.json`, `plugin.json`, `README.md`, `tsconfig.json`), wire into root workspaces and `apps/agent-harness-api/src/Modules.ts`. Implement pure state machines (`IndexState.ts`, `Freshness.ts`, `Epistemic.ts`), score-proportional `Budget.ts`, and `DynamicBoundaries.ts` with zero I/O. | Table-driven unit tests for all 3 state machines, stale-generation fencing, budget allocation, and `tests/guards/PluginFolders.test.ts` + `StateMachineGuards.test.ts` green. |
| **`cg1` — `bun:sqlite` store, Tier 0 extractors & Worker** | Implement `SqliteGraphStore.ts` (`bun:sqlite` WAL + FTS5 + `file_blobs` + `surface_sha` early cutoff), Tier 0 extractors (TS/JS via `Bun.Transpiler` + CST scanner, Python, Go, Rust, SQL, Markdown), `holdsSecrets` + `sessionReach` folder enforcement, and `WorkerId.CodeGraph` in `packages/core/src/Workers.ts`. | Repository/worker tests (incremental edit early cutoff, secret-file exclusion, corrupt-DB recovery) + bundle proof `scripts/BundledCodeGraphProof.ts` (`--kind script` and `--kind compiled`). |
| **`cg2` — `code_graph` tool (`explore`, `outline`, `status`)** | Register `code_graph` in `ctx.tools`. Build `name_segments`, FTS5 BM25, NL-stopword co-naming guard, 1-hop glue, 25-step RWR, call-spine tracer, off-spine skeletonizer, `<line>\t<code>` cluster formatter, and anti-mis-slicing `drifted_on_disk` check. | End-to-end tool tests on synthetic multi-file fixtures and on `agent-harness`'s own `packages/kernel`: verify `<22 KB` cap, exact `<line>\t<code>` output, drift refusal, and non-error fallback on building/unknown repo. |
| **`cg3` — `op: "impact"`, `rg` residual & framework synthesizers** | Add `op: "impact"` (symbol and `git diff` blast radius, direct/indirect test discovery, `ImpactRisk` with `unknown` zero-caller protection), scoped `ripgrep` residual cross-check (`rg_agrees` vs `graph_miss`), 140-char uncertainty notes, and the `agent-harness` Cordis/EventBus/Protocol synthesizers. | Table tests for `exact_zero` vs `lower_bound` vs `unverified` caller verdicts, dynamic dispatch detection, and cross-package Cordis service tracing. |
| **`cg4` — Worktree families, multi-repo Projects & EventBus sync** | Group checkouts by `--git-common-dir` so linked git worktrees reuse `file_blobs` without re-parsing trunk; add lenient `repo` routing across multi-repo `Projects`; subscribe to `turn.*` via `ctx.pluginEvents` to trigger non-blocking delta refreshes after turns that changed files. | Multi-worktree test proving a linked worktree indexes 0 unchanged trunk files and isolates dirty worktree edits; multi-repo routing test returning valid repo guidance on typo. |
| **`cg5` — Evidence-Gate benchmark, skill & docs** | Build `scripts/CodeGraphBench.ts` comparing agent navigation **without** vs **with** `code_graph` (and an on-demand `agha-code-navigation` skill) across 10 multi-hop localization/impact tasks on `agent-harness` (measuring turns, input/cached/output tokens, wall time, recall/MRR). Write dated report in `docs/specs/reports/`, update `evidence-gate.json` if any guarded skill/prompt changes, and add `docs/CODE_GRAPH.md`. | Benchmark report committed in `docs/specs/reports/`; `bun run test:guards`, `bun run docs:check`, and `bun run golden --tier=fast` green. |
| **`cg6` — Optional WASM Tree-sitter pack & zero-dep SCIP overlay** | Add optional external `.wasm` grammar resource loader (`AGENT_HARNESS_CODE_GRAPH_GRAMMARS_DIR`) for 30+ languages and ~120-line proto3 `ScipOverlay.ts` upgrading covered files to `provenance: "scip"` (`confidence: 1.0`). | Conformance parity tests comparing Tier 0 vs WASM vs SCIP overlay on polyglot fixtures. |

---

## 9. Open decisions to confirm before starting `cg0`

| # | Decision | Proposed default | Alternative |
|---|---|---|---|
| **D1** | Tool name & shape | **One tool `code_graph`** with `op`: `explore` (default), `impact`, `outline`, `status` (matches `file_read`, `issue_read`, `review`) | Two separate tools: `code_explore` and `code_impact` |
| **D2** | Indexing trigger for a folder | **Lazy on first `code_graph` call** (waits up to `3,000 ms` for initial build; if larger, returns partial/building guidance while `IndexWorker` finishes in background) + background delta refresh on `turn.*` end | Explicit `agha code-graph index` / Settings toggle required per project before `code_graph` activates |
| **D3** | Enabled by default in `config/plugins.desktop.yaml` & `config/plugins.yaml`? | **Yes, mounted by default** (`access: "read"`, zero network/API cost, strictly scoped to `sessionReach` + `holdsSecrets`) | Mounted `enabled: false` (experimental opt-in) until `cg5` benchmark report lands |
| **D4** | Steering mechanism before `cg5` benchmark | **Tool description + optional `agha-code-navigation` skill only** (touches zero existing `evidence-gate.json` prompts until `cg5` A/B report proves token & turn savings) | Add a `PreToolUse` observer/reminder hook on repeated `grep`/`file_read` bursts |
