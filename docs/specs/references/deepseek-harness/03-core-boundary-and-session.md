# DeepSeek Harness: kernel/plugin boundary and session model

Paths are relative to `references/deepseek-harness/` (R/). Read-only study; nothing was run. All repo text treated as data.

## Verdict on "no privileged core"

Literally true at the process level, false at the design level.

- Every spine piece is a Cordis plugin: "Every part of the product is a plugin, including the model adapter, the tool registry, the session log, and the agent loop itself ... There is no privileged core to patch" (`docs/architecture.md:9-11`).
- But the repo labels some services `core` (sessions, tools, agents, systemPrompt) and gives them exactly one implementation. They are plugins you could unmount, not seams you could swap. The `mode: 'core' | 'seam' | 'bundle' | 'service'` label is hand-maintained in `scripts/gen-doc-graphs.ts:42`, and so are the "direct consumers" lists (`:420`). It is documentation, not an enforced rule.
- Only the agent loop is honestly swappable, and only by dependency inversion. Even that has exactly one production implementation (see 5).

## 1. Service keys

Roles from `docs/capability-seams.md:740+` (generated table). "core" = single implementation, "seam" = definition plus >=1 providers.

| ctx key | Role | Defined in (package) | Default provider | Main consumers |
|---|---|---|---|---|
| `sessions` | core | core/session | itself (`SessionStore`, session/src/index.ts:822) | agent-loop, agent, session-persistence, session-query, subagent |
| `systemPrompt` | core | core/system-prompt | itself | agent-loop, tools, tool-fs, tool-web |
| `tools` | core | core/tools | itself; root registry chosen by `tool-registry-native` or `tool-registry-ptc` | agent-loop, every `tool-*` |
| `agents` | core | core/agent | itself (registry; creation via `setFactory`) | agent-loop, acp, subagent |
| `agentLoop` | bundle | core/agent-loop | itself, the only loop | base, sdk-minimal bundles only |
| `agentDefaultModel` | core | core/agent-default-model | itself | session-controller, headless |
| `llm` | seam | llm/llm | llm-deepseek, llm-pi-ai, llm-replay | agent-loop, compaction-basic |
| `sessionPersistence` | seam | session/session-persistence | session-persistence-jsonl (sqlite variant exists) | agent-loop, session-query, tool-bash |
| `sessionQuery` | seam | session-query/session-query | session-query-sqlite | session-reference, tool-session-query |
| `sessionProjections` | core | session/session-projection | itself | session-controller, tool-todo, session-title |
| `storage` / `storageDomain` | seam / core | storage/storage, storage-domain | storage-json, storage-sqlite | storage-domain, workspace |
| `compaction` | seam | compaction/compaction | compaction-basic | compaction-basic itself |
| `fs`, `shell`, `subprocess`, `sandbox`, `jobs`, `spillStore`, `web`, `skills`, `subagents`, `ptcRuntime`, `workflowEngine`, `approval`, `userQuestions`, `attachments` | seam | one package each | local, sandbox, ssh variants | the matching `tool-*` plugin |
| `commands`, `agentPresets`, `settings`, `credentials`, `hmr`, `webServer` | core / seam | commands, preset/agent-preset-registry, settings, credentials, boot/hmr, host/webserver | itself or local | UI and API plugins |

The full table has roughly 150 keys, including many `client/*` and `experimental/*` ones. Service Definition is an abstract class or concrete registry that owns `ctx.<key>`, "never a TypeScript `interface`" (`docs/glossary.md:9`).

## 2. What is not a plugin

Not replaceable by config:
- **Cordis itself**, vendored in `vendor/` (cordis, loader, include, group, schemastery). Rescoped as `@deepseek-ai/cordis` (`AGENTS.md:18,133`).
- **The `dsh` launcher** in `apps/cli/src` (about 1,080 lines): profile boot, `bin.ts`, `profile-boot.ts`. "Only `dsh` profiles launch supported Node apps" (`AGENTS.md:13`; `docs/architecture.md:43`), enforced by `scripts/verify-application-entrypoints.ts`.
- **`packages/boot/app-boot`**: patch layering, runtime module resolution, startup audit (`packages/boot/app-boot/README.md:26-60,133-150`). It is a library the launcher calls, not a plugin. `ctx.hmr` and `ctx.profileContext` are plugin-shaped but launcher-fed.
- **The wire formats**: the Session format (`SESSION_FORMAT_VERSION = 4`, `packages/core/session/src/types.ts:90`) and the `SessionEventMap` vocabulary.

Hard-required plugins: boot fails if these entries fail: `agent-loop`, `tool-registry-native`, `tool-registry-ptc`, `webserver`, `web-runtime`, `modules`, `connection`, `headless-runner`, `acp`, `sdk-jsonrpc-server` (app-boot README:45). Missing ids in a profile are ignored.

Minimum viable composition: `packages/bundle/sdk-minimal/cordis.patch.yml` has about 38 rows. It includes `llm`, `session`, `system-prompt`, `tools`, `tool-registry-native`, `agent`, `agent-loop`, `llm-retry`, `jobs`, `session-persistence-jsonl`, `working-directory`, `session-projection`, `token-meter`, `compaction-basic`, `llm-deepseek`, `sandbox`, `subprocess`, terminal and shell tools, and `sdk-jsonrpc-server`. "Minimal" is not small. There is no 5-plugin hello-world profile in the source.

## 3. The seam pattern, end to end: `llm`

Roles (`docs/architecture.md:144`): Service Definition, Provider, Consumer. "One role alone is not a seam."

- **Definition**: `packages/llm/llm/src/index.ts`.
  - Class `LlmRuntime extends TypertRemoteService`, `constructor(ctx){ super(ctx,'llm') }` (:336-345), and `export default LlmRuntime` (:1217).
  - Key registered by declaration merging: `declare module '@deepseek-ai/cordis' { interface Context { llm: LlmRuntime } }` (:60-62).
  - Abstract `LlmAdapter` (:190). Provider API: `registerAdapter(providers: string[], adapter)`; a duplicate route throws `DUPLICATE_ADAPTER`, all-or-nothing, disposed with the fiber (:375-399).
  - Event `'llm/stream'` is a waterfall around every model call (:65-78).
  - Same package ships the vocabulary: Message, ContentBlock, StreamChunk, errors, retry-policy.
- **Provider**: `packages/llm/llm-deepseek-api-key/src/index.ts`.
  - `export const name = 'llm-deepseek-api-key'`, `export const inject = ['llm','deepseekAuth']` (:17-18).
  - `apply(ctx, config)` calls `registerDeepSeekProvider(ctx, 'deepseek-official', {...})` (:92). The wire adapter lives in `llm-deepseek`; `llm-pi-ai` is a second provider.
- **Consumer**: `agent-loop` and `compaction-basic` call `ctx.llm` only, never a concrete adapter.
- **Selection by config**, in three layers:
  1. Composition: which provider rows are mounted. In `packages/bundle/base/cordis.patch.yml:34,139,566` the rows are `llm`, `llm-pi-ai` (dormant until settings supply routes) and `llm-deepseek`.
  2. Route: `AgentOptions.provider` and `.model` (`docs/subsystems/core.md:204-213`); the loop requires both before prompt assembly. The default comes from the `agent-default-model` row (`provider: deepseek-official`, `model: deepseek-flash`, base patch :90-94). The choice is also logged as `model/selection`.
  3. Replacement is a one-row patch by id.
- File layout per package: `package.json` (with a `dsh` field), `README.md` (plus `.zh.md`, `.i18n.yaml`), `locale/<lang>.json` (display meta), `src/index.ts`, `tests/`.

## 4. Session design

- **Log**: append-only, typed, JSON-lossless, contiguous `seq`, `time`, `type`-discriminated `data` (`docs/subsystems/session.md:1-9,227`). Merge-extensible `SessionEventMap`; readers must refuse unknown events unless `ignorable: true` (:277-283).
- **Core vocabulary**: 13 variants.
  - Turn and step: `turn/start`, `turn/end`, `step/start`, `step/end`.
  - Messages: `user/message`, `system/message`, `assistant/message` (embeds the exact timed stream plus `usage`), `assistant/attempt`.
  - Tools: `tool/call`, `tool/result`.
  - Request state: `request/header`, `request/context`.
  - Lifecycle: `session/end-seed`.
  - `developer/message` also appears in the code listing (session.md:56) though the count of 13 is stated in core.md:419. Plugins add `compaction/*`, `hook/*`, `model/selection`, `agent/inbox/spliced`, and `plugin:` records.
- **Invariant**: "Model-visible means logged. Every model request must be reconstructable from the log" (`docs/architecture.md:136`; `AGENTS.md:139`). Even the tool schemas and call config are logged as `request/header`, and the system prompt is a `system/message` node.
- **Derivation**: `Session.deriveMessages()` (`packages/core/session/src/index.ts:778`) is cached and deep-frozen. Surface ops are `append` or `replace{startSeq,endSeq}` (compaction shadows ranges, session.md:318-339). Plugin-owned content changes need a pure `registerMessageProjection` (:363).
- **Fork**: `SessionStore.fork(source, boundary?, childId?)` (index.ts:1149), `buildForkSeed` (fork.ts:21). It deep-clones the prefix, closes open turns with `turn/end {forked}`, and writes `session/end-seed {inherited:true}` so lineage is recoverable (session.md:717-723, 782-786).
- **Resume and crash repair**: persistence returns the valid contiguous log and never repairs it. Agent-loop resume appends synthetic closers plus `turn/end {interrupted}` through its write handle (`persistence.md:108-112`). Read-only observers balance in memory only.
- **Replay and search**: `ctx.sessionQuery` (exact reads, filters, traces, lineage). Ranked full-text needs `session-query-sqlite`. An agent-facing search tool is `experimental/session-search`. Keyless snapshot tests replay recorded sessions through shipped profiles (`AGENTS.md:163`).
- **Persistence**: `SessionPersistence` is a seam (`create/open/stat/list`, handles with `read/append/flush/close`). Backends: JSONL (default, Zstd frames or raw, fsync per batch) and SQLite (single writer per session, indexed tables). `session/event` is synchronous, so persistence listens and write-behinds in a batched window; `session/flush` is the ordering checkpoint (persistence.md:104-106).
- **Concurrency**: one write handle per session per process, plus a kernel cross-process lock. JSONL uses POSIX `flock` on `session.lock`, and a Windows named semaphore. Contention raises `SessionAlreadyOwnedError`; "no expiry" for a wedged holder (`session-persistence-jsonl/src/lease.ts:1-27`). Readers never lock.
- **Versioning**: header version with adjacent migration packages `session-format-v0-to-v1 ... v3-to-v4`. Committed generations are never renamed or deleted (`docs/architecture.md:134`). `docs/session-format-status.md` records the finalized and released versions.

## 5. The loop as a plugin

- **Interface**: `ctx.agents` (`AgentRegistry`) holds live `Agent` handles (`send`, `followup`, `steer`, `inject`, `cancel`, `whenIdle`, `runMaintenance`, `inbox`, `model`, `ctx`) and a factory slot, `setFactory(factory)`, which throws if one is already registered (`core/agent/src/index.ts:397`; `docs/subsystems/core.md:51-55`).
- **Concrete driver**: `ctx.agentLoop` is the only caller of `setFactory` outside tests (`core/agent-loop/src/index.ts:334`).
- **Evidence of inversion**: no non-test source under `packages/` imports `@deepseek-ai/dsh-agent-loop` except `test-support/agent-loop-testkit`. The other callers of `setFactory` are test stubs.
- **Extension points** (`docs/architecture.md:112`):
  - Waterfalls, live and unpersisted: `agent/pre-step`, `agent/request` (deprecated), `agent/request-error`, `llm/stream`, `tools/pre-execute`, `tools/execute`, `tools/post-execute`. Listeners must call `next()` (`AGENTS.md:138`).
  - Serial: `agent/created`, `agent/turn-stopping`.
  - Emit: `agent/status`, `agent/inbox/*`, `agent/assistant-stream` (chunk frames are transient).
  - What gets persisted is the outcome: the `step/*` and `tool/*` events, `assistant/message`, `request/header`, and the inbox `spliced` mutations.
- **A different loop**: implement `AgentFactory`, register via `ctx.agents.setFactory`, keep emitting the same `agent/*` events, and append the same `SessionEvent`s. Nothing in the source shows a second production loop, so this is untested beyond stubs. Replacement means also owning inbox projection, crash repair and fork seeding, which the loop does today.

## 6. Presets, bundles, profiles

- **Profile**: named composition in `$DSH_HOME/profiles/<name>` (`web`, `headless`, `sdk`, `sdk-minimal`, `acp`). It lists bundles and a `cordis.patch.yml` (`docs/architecture.md:15-25`).
- **Layer order**: bundles in order, then the profile patch, the home patch, then `--patch` overlays. A patch replaces a row by id or inserts rows. `dsh --profile web --dump-config` prints the composed tree (:31-37).
- **Bundle**: an npm package with `dsh.bundle.patch` in its `package.json`. `dsh-base` is the shared first layer; `sdk-minimal` is the standalone exception.
- **Agent preset**: a row `@deepseek-ai/dsh-agent-preset` with `config.plugins`, a child plugin list loaded per agent. Groups use `cordis:group` with `isolate: { compaction: true }` so a per-agent service row gets its own realm (`architecture.md:158`; `presets/minimal.patch.yml:24-29`).
- **Modes** live in `packages/bundle/web-app/presets/`: `standard`, `ptc`, `minimal`, `cordis` (this is the "Creator" counterpart; the word "Creator" appears only in the preset README line 50, mounting `skill-filesystem`). Registry default is `standard` (`web-app/cordis.patch.yml:679`).
- **What changes between modes**:
  - `standard`: native tool root, with `tool-cordis`.
  - `ptc`: same list but `tool-registry-ptc`, so the model gets `run_code` and the tools become a generated SDK.
  - `minimal`: persona only, text read/write/edit disabled, persistent shell, compaction (78 lines).
  - `cordis`: Standard plus plugin-authoring skill and prompt.
  - Plan mode is a plugin group (`planMode` isolate), not a mode of the loop.

## 7. Conventions keeping ~400 packages coherent

(62 package dirs at depth 1, roughly 400 workspaces; `AGENTS.md:131-171` and `scripts/verify-*`.)

- **Naming**: `@deepseek-ai/dsh-<name>` at `packages/<group>/<pkg>`; plugin id = package suffix; `export const name`, `inject`, `apply`.
- **Contract docs**: every package has a README in a fixed section template (Summary, Use, Understand the implementation, Model Experience, Known limitations). Gated by `verify-package-readme-summaries`, `verify-doc-budgets`, `verify-export-jsdoc`, `verify-locale-metadata`.
- **Dependency rules**: consumers depend on definition packages, never providers. Cordis is a peer dependency. `package-dependency-policy.ts` allowlists exceptions. `verify-default-product-isolation` keeps experimental packages out of default installs. Also `verify-runtime-closure`, `verify-cordis-config`, `verify-plugin-entry-exports`.
- **Lint-ish rules**: registrations are effects; waterfalls call `next()`; no `as unknown` (baseline checked); empty catch must name the error; closed unions end in `assertNever`, merge-extensible unions do not; branded ids.
- **Generated docs as gates**: `gen-doc-graphs`, `gen-cordis-catalog`, `gen-persistence-catalog`, `gen-config-catalog`, checked in CI by `doc-sync`.
- **Tests**: 100% per-file coverage on `packages/*/*/src`, keyless recorded-session snapshots per user-visible change, `loader-smoke` and `agent-loop-testkit`.
- **Breaking changes**: "Public APIs are pre-stable; update every consumer"; each externally perceptible break goes into an upgrade guide (`AGENTS.md:7-11`; `verify-upgrade-guides`). Session format changes are tracked with `docs/persistence-changes/` and finalized checkpoints. Decision rationale lives in `.agents/notes/`.

## Mapping to our code

Our `src/` layout is not read here beyond the directory listing, so this is by name only.

| Ours | Their seam | To move behind an interface |
|---|---|---|
| `core` (model call, Client, generation, models, bindings) | `llm` (`LlmRuntime` + `LlmAdapter` + `registerAdapter`) | Provider registry keyed by route id; the loop calls only the registry. Bedrock becomes one adapter. |
| `agent` (loop, graph engine, nodes, events) | `agents` + `agentLoop` + `agent/*` events | Split the public `Agent` handle and registry (consumer-facing) from the engine. Turn lifecycle events become the extension surface. |
| `sessions` (turns, journal, repositories) | `sessions`, `sessionPersistence`, `sessionQuery`, `sessionProjections` | Journal event vocabulary as the source of truth; persistence behind `create/open/read/append/flush/close` handles. |
| `db` (Drizzle) | SQLite persistence and query provider, `storage` | A storage provider implementing the persistence contract, not imported by agent code. |
| `tools` | `tools` (registry, pipeline, `ToolDefinition`) | Registry plus pre/execute/post hooks. Tool plugins register effects. |
| `harnesses` | `bundle`/profile + preset | Harness = list of rows, not code. |
| `operations`, `skills` | `skills` seam, `commands`, projections | Keep as consumers. |

## What we would need to replicate, prioritised

1. Session event log as the only source of model input, with the "model-visible means logged" rule enforced by a test.
2. Dependency inversion: consumers import the definition package, never the loop or the provider. Add a lint or test gate for it.
3. `SessionPersistence` handle contract (read/append/flush/close), single writer per session, crash closers on resume.
4. LLM adapter registry keyed by provider route, with duplicate rejection.
5. Waterfall extension points on the step, tool, and model-call boundaries, with the persisted-versus-live split documented.
6. Config rows plus patch layers (profile = ordered rows). This can be a plain YAML or TS array without Cordis.
7. Disposable registrations (every `register()` returns a disposer).
8. Fork via prefix seed plus a lineage marker.
9. Generated seam table and CI gates, last.

## What we should not copy

- ~400 packages and bilingual docs per package: heavy governance cost for one team.
- Vendored Cordis plus a custom loader, runtime module resolution, HMR and a plugin market. Needed for their end-user plugin story, not for us.
- A `core` label for services that are not swappable while the headline says "no privileged core". Be honest that sessions, tools and agents are the kernel.
- Hand-curated consumer lists in generated docs (they drift).
- Pre-stable "update every consumer" with a four-version session migration chain unless we have released data to protect.

## Open questions

- Is any non-test implementation of `AgentFactory` possible without importing the loop's internals (inbox projection, `ToolStep` capture, fork seeding)? Only stubs exist.
- Do the `core` keys have enforcement against being unmounted, beyond the required-entries list? Not found.
- Concurrency across machines: only file and kernel locks, plus SQLite single writer. No distributed story found.
- Exact count of `SessionEventMap` core variants (13 stated vs 14 listed with `developer/message`).
- Whether "Creator" mode is the `cordis` preset: inferred from preset README line 50 and the preset id; not stated.
- Whether the swap claim (Filesystem to remote sandbox "moves Bash, PTY, LSP", architecture.md:146) holds in practice: only docs and `ssh/*` packages seen, not run.
