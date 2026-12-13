# 01 Host assembly: evidence for a plan (read-only)

Repo: agent-harness main d59f063. All paths below are relative to `C:\Users\U005345\Documents\GitHub\agent-harness`.
Nothing under the repo was modified. Findings marked (read) come from reading code, not from running it; no scratch script was needed.

## 1. Question

The self-review says the host assembly is scattered: the same embedding is given to the tools plugin and to `createSessionEnv`, the prompt
source is passed by hand, the screen and access policy are supplied by hand, nothing builds a `SessionEnv` from the kernel registries, and
the plugin world and sessions world are joined by convention. What exactly is wired where, what breaks when it is wired inconsistently,
how do the existing seams (`storage`, `clock`) work so new seams can copy them, and what is the cheapest path to a `createHost(...)` that
keeps the ~1,500 tests green?

## 2. Method

Read: `packages/sessions/src/services/Support.ts`, `packages/plugin-agent/src/{Host,Tools}.ts`, `packages/kernel/src/*`, `packages/plugin-{storage,clock,tools,trace,harnesses,providers}`,
`packages/sessions/src/{SearchTools,MemoryLookup,MemoryQuery,Recall,Spec,Agents,Trace}.ts`, the consumers of every env member under `packages/sessions/src/services/`,
every `createSessionEnv` caller in tests and examples, the four live docs, `docs/{CORDIS_PLUGIN_SYSTEM,PLUGIN_ARCHITECTURE,STORAGE,SQLITE}.md`, `git log`.
Greps for every member name (`env.<member>`) across `packages/`. No test run.

## 3. Findings

### 3.1 Nothing assembles a SessionEnv from the kernel; no production-like example exists

- `createSessionEnv` (`Support.ts:103`) takes a `uow` and a `Partial<SessionEnv>`; its defaults are all inert (`Support.ts:104-120`).
  `bootHarness` (`kernel/src/Boot.ts:556`) returns an `IKernel` and knows nothing of sessions (`kernel` does not depend on `sessions`).
- `registryAgent` / `registryPromptSource` / `registrySkills` / `provenanceSink` (`plugin-agent/src/Host.ts:158, 39, 25, 65`) build the **agent** side from
  the registries (client, tool runtime, skills, prompts, harness via the router, provenance). Nothing builds the **session env** side.
- No example uses both worlds. `examples/Kernel.ts` boots the kernel only. `examples/Live{Session,Escalation,SearchStore}.ts` call `createSessionEnv` with a
  hand-made `StaticAgentSource` and no kernel. The only code that joins the worlds is the BDD `FullLoopWorld.openEnv` and its subclasses.
- Nobody in `src/` runs the long-lived loops a deployment needs: `executeNextTurn` (worker loop), `drainEmbeddings`, the recovery sweep
  (`recoverStaleTurns` -> `recoverLostJobs`). `drainEmbeddings` has one non-package caller (`examples/LiveSearchStore.ts:142`) and its embedding is a **third** argument
  (`SessionEmbedding.ts:837`), separate from env and plugin.

### 3.2 Every caller of createSessionEnv: members passed, and how

Members not listed are left at default.

| Caller (file:line) | Passes | How |
|---|---|---|
| `sessions/src/SearchTools.ts:235` (per tool call) | `uow`, `client`, `access` | `client` from `memorySearchHost(init.host)` read ONCE at `searchTools()` (`:212`); `access` = plugin option. Clock = systemClock, `memory`/`searchEmbedding` null (embedding passed as an argument to `searchSessionHistory`, `:261`), no `prompts`, no `screen`. |
| `sessions/src/MemoryLookup.ts:99` (per lookup) | `uow`, `client`, `access` | same, via `given = memorySearchHost(host)` (`:60`) read once |
| `examples/LiveSession.ts:55` | `uow`, `clock`, `heartbeatSeconds:0`, `agents` | literal; own `worker` string given to `executeTurn` (`:94`), not to env |
| `examples/LiveEscalation.ts:136` | `uow`, `clock`, `heartbeatSeconds:2`, `cancelPollSeconds:0.5`, `openUnit:null`, `agents` | literal |
| `examples/LiveSearchStore.ts:139` | `uow`, `client` | literal; embedding passed to `drainEmbeddings` separately |
| `tests/bdd/plugins/FullLoop/FullLoopSteps.ts:150` | `uow`, `clock: systemClock`, `heartbeatSeconds:0`, `trace:{LocalTraceStore, flushSeconds}`, `agents:StaticAgentSource(registryAgent...)` | uow from `root.storage` (`:148`); **the kernel's Manual clock row is mounted (`:~213`) but the env gets `systemClock`** |
| `tests/bdd/plugins/Memory/MemorySteps.ts:126` (override) | + `client: registryClient(root)`, `memory:{embedding, client, timeout:5}` | `embedding` = world field `embedder`; the `tools-memory` row carries its own `embedding:"fake:embed"` string (`Memory/Tool.feature:22`) |
| `tests/bdd/plugins/SearchToolsMcp/SearchToolsMcpSteps.ts:38` | same as Memory world | copy of the override above; row at `:100` |
| `tests/bdd/plugins/PromptsFixes/Session/SessionSteps.ts:13` | `{...env, prompts: registryPromptSource(root)}` | **post-hoc spread** over the Memory world's env |
| `tests/bdd/plugins/SearchLive/SearchLiveSteps.ts:43` | `(env as {searchEmbedding}).searchEmbedding = embedding` | **post-hoc mutation via cast** (comment: "a live finding") |
| `tests/bdd/plugins/SearchJournal/SearchJournalSteps.ts:24` | `{...env, searchEmbedding, screen}` | spread; also skips `createSessionEnv`'s one-embedding normalisation |
| `tests/bdd/plugins/LiveFixes/LiveFixesSteps.ts:29,75` | `MemoryWorld.openEnv`, `withSessionEmbedding` | deliberately re-creates the "one embedding only" host |
| `tests/bdd/SessionStore.ts:33,40` | `uow`, `clock`, `heartbeatSeconds:0`, `agents` | unit-level, no kernel |
| `tests/bdd/{StorageJournalSteps:471, SessionReadSteps:33, SearchQuerySteps:108, LiveEscalationSteps:148}` | `uow` (+`searchEmbedding` / `access`+`client` / `clock`) | unit-level |
| `tests/sessions/{ApprovalEscalationSupport:58,68,80; JobsSupport:128; ServicesCSupport:36,57,64}` | `uow`, `clock: ManualClock`, `agents`, `heartbeatSeconds`, `cancelPollSeconds`, `access`, `openUnit` | unit-level; two envs over one file = "two processes" |

Count: 2 in `src`, 3 in examples, 8 BDD files, 3 `tests/sessions` support files (about 21 call sites). Two classes: **world path** (kernel booted, 4 BDD worlds that
inherit from each other, each patching the env after the fact) and **unit path** (no kernel; ManualClock, file units; this is the bulk of the ~1,500 tests).
`feed`, `wakeups`, `onRequestExpired` are passed by no caller in src, tests or examples (grep): they exist only as members.

### 3.3 What the tools plugin takes (the other half of the double entry)

`plugin-tools/src/Memory.ts`: `tenant` (`:32`), `scope`, `embedding` (required string, `:44`), `minRelevance` (`:46`), `searchTimeoutSeconds`, `timeoutSeconds`, `prefix`, and from code only `access` (`:57`).
`inject: ["tools"]` only (`:79`): it reads `ctx.root.storage` at call time (`:65-66`) and throws `tools-memory reads the storage seam, and no storage plugin is mounted` if absent.
It builds `host = { embedding, searchTimeoutSeconds, minRelevance, get client() { return registryClient(ctx.root) } }` (`:86-95`). The getter's comment says
"the registries as they are at each call", but `memorySearchHost()` reads `host.client` once when `searchTools()` runs (`SearchTools.ts:212`, `MemoryQuery.ts:287-293`): so it is read once per plugin apply (see 3.5).

### 3.4 Member-by-member table

"Prod" = how a production-like kernel host would have to supply it today. "Test" = what the BDD worlds do. All defaults from `Support.ts:104-120`.

| Member | Default | Prod provider today | Test provider | Silent degradation if omitted / inconsistent | Evidence |
|---|---|---|---|---|---|
| `uow` | required | `root.storage.unitOfWork()` (`StorageService`, `plugin-storage:121`) | same (`FullLoopSteps:147`) or file unit | A uow is bound to the store of one storage mount; after storage replace it points at a closed store (3.5). One unit is the caller's transaction; ops never commit (`Support.ts` header). | `plugin-storage:139` closes store on dispose |
| `clock` | `systemClock` | nothing: seam exists (`ctx.clock`, `liveClock`) but nothing hands it to env | `systemClock` even when `clock-manual` is mounted (`FullLoopSteps:151`); `ManualClock` in unit tests | Env time and kernel/store time diverge: store uses `liveClock(ctx)` (`plugin-storage:136`), env uses wall clock. A "frozen clock" scenario freezes the store and not the turn. | `Live.ts:258` |
| `agents` | `null` | host builds `StaticAgentSource` over `registryAgent` (per turn) | same | `null`: `ensureCanRun` refuses `no_agent_source` (`TurnRunner.ts:150,557`): loud, not silent | `SessionTurns.ts:154,179` |
| `harnesses` | `AiHarnessRegistry.default()` = our own loop only (`Registry.ts:66-73`) | nothing: the truth is the kernel `harnesses` registry + `harnessRouter` | default | **Two harness registries.** `requireHarness` (`Support.ts:224`, called at `SessionTypeSettings.ts:169`) refuses `runtime.harness: "claude_code"` as `unknown_harness` though the router mounts it. Tests dodge by writing type settings straight through repositories (`MemorySteps:149-155`). (read; no scenario exercises the service path with a CLI harness) | `Runtime.ts:88` also builds `AiHarnessRegistry.default()` |
| `trace` | `null` (no trace) | host makes `LocalTraceStore` by hand; `plugin-trace` Archive is the *provenance* half only | `LocalTraceStore(archive/traces)` + `flushSeconds:0.05` | `null`: `SessionTrace.ts:47` throws for trace reads; turns run untraced with no warning. Trace store path and archive dir are two unlinked options. `redact` is a third "screen". | `Trace.ts:73-102`; `Archive.ts` |
| `cancelPollSeconds` | 2.0 | host literal | 0.02-0.5 | Too high: a cross-process cancel takes that long to reach a run. Also bounds a held approval's poll (`SessionApprovals.ts:194`). | `TurnRunner.ts:629` |
| `heartbeatSeconds` | 15.0 | host literal | 0 (off) or 0.02-2 | 0 = no liveness writes: the recovery sweep (`idleForSeconds` 300 default, `SessionRecovery.ts`) will close a *healthy* long turn if the heartbeat is off in prod. Must be < sweep idle threshold. | `TurnRunner.ts:625` |
| `feed` | `null` | none built anywhere (`MemoryTurnFeed` exists, `Feed.ts:191`) | none | `null`: readers of a live turn from other connections get nothing; `SessionFeed.ts:101` attaches nothing. | `TurnRunner.ts:524,998` |
| `wakeups` | `null` | none built | none | `null`: poll only (cancel/steer latency = `cancelPollSeconds`); correct but slow. Per-process object (must be shared by the code that pokes and the turns that run). | `Wakeups.ts:62`; `TurnRunner.ts:630,688` |
| `access` | `OWNER_ONLY` | host passes to env AND to `tools-memory` (`access` option from code only, `Memory.ts:57`) | `access` in SearchQuery world and the tools via `searchTools({policy})` | Two copies: env says tenant-admin may view, tools use owner-only (or the reverse). Defaults to the narrowest: safe direction, but features appear "broken" (empty search for an admin). | `Support.ts:61`, `SearchTools.ts:234` |
| `screen` | `null` | none; function, so cannot come from a plugins row | `SearchJournalWorld` string replace | `null` = free text in a cause's detail is DROPPED (`TurnCause.ts:75`), turn-summary stored whole and unscreened (`Journal.ts:760`). Fail-closed for causes, but a host that "has a PII screen" and forgets it leaks summaries. Two more screens exist unconnected: `TraceSettings.redact` (`Trace.ts:82`) and `IAiRedactor` for tool results (`Spec.ts` `redactor`, `Screen.ts`); `registryAgent` wires none. | `PROMPTS_AND_SUMMARIES.md:33-34` |
| `client` | `null` | `registryClient(root)` by hand | `registryClient(root)` | `null`: no query embedding (full text only), no judge (`SessionMemoryResolution.ts:338`), `embedPending` fails at `SessionEmbedding.ts:764`. Held by value; `AiClient` caches each provider binding forever (`Client.ts:99-105,429-440`) | see 3.5 |
| `prompts` | `undefined` (not even in the defaults) | `registryPromptSource(root)` by hand | spread in `PromptsFixes/Session` | Omitted: after-turn title/facts/summary of a non-graph harness and the memory judge use built-in text only; edits to `config/prompts` apply to agents (which get it from `registryAgent:170`) but not to these. Looks "half configured". | `TurnRunner.ts:720`; `SessionMemoryResolution.ts:337`; `PLUGINS.md:219` |
| `memory` | `null` | `{embedding, client, timeout}` by hand | `{embedding: world.embedding, client, timeout:5}` | `null`: recall (`Recall.ts:97`) is full text, `searchEmbedding` stays null. `minRelevance` of the host is not carried (the tools plugin carries it, env does not). | `MemoryQuery.ts:270-277` |
| `searchEmbedding` | `null`, filled from `memory.embedding` | by hand, second copy of the model string/object in the tools row | worlds set it after the fact (SearchLive, SearchJournal) | **Live defect 2** (`LIVE_SEARCH_CHECK.md:260-263`): only `memory.embedding` set -> facts embed, edges and summaries never queued -> `session_search` semantic returned `{"semantic":true,"hits":[]}`. Fixed inside the factory (`Support.ts:121-131`), but spread/mutation bypasses the fix (SearchJournal, SearchLive). Drain takes a third copy. | `LiveFixes` scenario |
| `onRequestExpired` | `null` | none | none | `null`: expired queued requests are expired with no notification to the platform (`QueueDrain.ts:82`) | |
| `worker` | `proc-<8 hex>` fresh per `createSessionEnv` | none: random, not stable across restart | default | **Two identities.** Jobs carry `env.worker` (`TurnRunner.ts:655`); a turn carries `claimedBy` = `executeTurn({worker})` (default `"worker"`, or `inline` for `generate`). Recovery adds `claimedBy` to the "gone" set and compares it to jobs' `workerId` (`SessionRecovery.ts:204-212`): they match only if the host makes the two strings equal; an inline turn's jobs (`claimedBy=inline` is excluded) are never "gone" unless the host's `workerGone` says so. | `LiveSession.ts:94` gives `pid-N` to the turn, not env |
| `openUnit` | `null` | derivable: `storage.capabilities.concurrentUnits ? () => storage.unitOfWork() : null` (`docs/STORAGE.md:213`) | `fileUnit(path,false)` in Jobs tests | Wrong on SQLite (`SQLITE.md:54`: busy/locked, event-loop block). Omitted on Postgres: jobs and delegates share the turn's unit: serialised, and a job's write is under the turn's transaction. `tools-memory` already derives its own `release` from `concurrentUnits` (`Memory.ts:101`) while env cannot. | `SessionJobs.ts:61`, `SessionSubAgents.ts:88` |

### 3.5 How `storage` and `clock` are declared and consumed (the pattern to copy) and what goes stale

Declaration:
1. `kernel/src/Services.ts:21` `SEAM_KEYS = ["storage","clock"]` and the `Context` augmentation (`:36-39`). Note `SEAM_KEYS` is **only exported** (`kernel/src/index.ts:13`); nothing iterates it (grep): it is documentation.
2. Minimal interface in `kernel/src/Entries.ts:74-88`: `IClockService {now, sleep}`; `IStorageService {kind}`. The kernel does not import the real port: the provider package narrows it
   (`plugin-storage` returns `StorageService`; consumers cast `ctx.storage as StorageService`, `Storage.ts:127`).
3. Provider = a plugin whose `apply` does `new XService(ctx)` where the class `extends Service` with the key (`Storage.ts:105-111`, `System.ts:152-157`). Cordis allows one provider per key; a second
   throws (`Kernel.feature:26-30`).
4. Swap = `replace` the row to another module (`Manual.ts` vs `System.ts`).

Consumption, three styles in the repo:
- **`inject: [key]`** (all-required): the consumer is disposed and re-applied when the provider is replaced or goes away (`Plugin.ts:21-26`; `ToolsSkillsSeams.feature:143-152`). Right for things the plugin builds at apply.
- **`ctx.get(key)` / `ctx.root.storage` at call time**: no re-apply; sees the current provider. `tools-memory` does this for storage (`Memory.ts:65`): a swapped store is followed; an unmounted one errors per call, loudly.
- **`liveService(ctx,key)` / `liveClock(ctx)`** (`Live.ts:250-264`): getter facade, with a fallback (system time) if absent. `plugin-storage` gives the store `liveClock(ctx)` (`Storage.ts:137`).

What happens on provider reload / unmount:
- `storage` plugin: `ctx.effect(() => () => storage.close())` (`Storage.ts:139`): the store is **closed** on swap/unmount. Every `uow`, `openUnit` closure and `MikroUnit` obtained earlier is dead.
- `clock`: nothing to close; `liveClock` falls back to the wall clock while no provider is mounted.
- Registries (`models`, `providers`, `tools`...): read live by `registryAgent`'s pieces (`RegistryToolRuntime`, `registryCatalogue`).

Is a `SessionEnv` built once stale after a plugin reload? Yes, in these ways (all by reading; members are plain `readonly` values copied by `{...env}`):
1. `uow`: a unit made before a `storage` replace is on the closed store. A host that keeps one env for the process (as `LiveSession` does) must rebuild it; the only code that does is `FullLoopWorld.reboot` (`:~225`: `this.env = undefined` then `boot`). Nothing detects staleness.
2. `clock`: captured object; a clock swap is not followed (and the default never followed the seam to begin with).
3. `client`: `registryClient(ctx)` returns a fresh `AiClient` whose **bindings are cached per provider id forever** (`Client.ts:99-105,429-440`), although the docstring (`Resolve.ts:126-128`) says it follows an unmounted provider. A client held in the env, or the one `tools-memory` reads once (3.3), keeps the binding of the first call: changed credentials/endpoint or a swapped provider plugin are not seen until the plugin/env is rebuilt. `registryAgent` builds a client per agent, per turn, so the agent path is fresh.
4. `prompts`: `registryPromptSource` is a live getter (`Host.ts:39-58`): not stale. `registrySkills` is a snapshot per agent build (per turn): fine.
5. `harnesses`: static `AiHarnessRegistry`, never follows the plugin registry (3.4).
6. Spread copies: `withUnit` does `{...env, uow: unit}` (`SessionJobs.ts:66`, `SessionApprovals.ts:62`): fine for short-lived children, but any getter-based live member would be frozen at spread time.
7. `tools-memory` embedding/tenant/scope/minRelevance are captured at apply; they change only when its row is re-applied (options change goes through `replace`, which is correct), but the env's copy does not change with it.

### 3.6 Multi-process and lifecycle facts a host assembly must respect

- One env per **unit of work** (`env.uow`), not per process: operations use the caller's transaction and never commit; `generate` commits through the journal (`Support.ts` header). So a host handle is a factory of envs (or `withUnit(fn)`), with the process-wide pieces shared.
- SQLite/libSQL: one connection per process, units shared, `openUnit` must be `null` (`SQLITE.md:54`, `Support.ts:90-98`). Postgres: `concurrentUnits: true` (`storage-mikro-postgres/src/Storage.ts:24`), `openUnit: () => storage.unitOfWork()`. The flag is on the seam (`storage.capabilities.concurrentUnits`); the tools plugin uses it, the env does not.
- `worker`: random per env; must be stable for the life of the process and identical to the `worker` passed to `executeTurn`/`executeNextTurn` (3.4). A restart changes it: that is intended (jobs of the old worker become "gone"), but then the host must tell recovery (`workerGone`).
- `heartbeatSeconds` writes liveness every N s and also polls for a cross-process cancel/steer/answer at `min(every, cancelPollSeconds)` (`Journal.ts:338-390`); `wakeups` shortcuts the poll within one process. The sweep's `idleForSeconds` (300) must be well above `heartbeatSeconds`.
- Who closes what: `storage.close()` on storage plugin dispose; runtimes registered through `registerRuntime` are closed by `ctx.effect` (`plugin-tools/src/Runtime.ts:~45`); `openUnit` units by the caller of `withUnit` (`asyncDispose`); the trace writer by `finishTrace`; heartbeat by `stopHeartbeat` in the turn; tools-memory's per-call unit by its `release` (commit only when `concurrentUnits`). Nothing closes a kept `uow`/env: the host does.
- Background loops with no owner today: embedding drain schedule, recovery sweep, `executeNextTurn` loop, `deliverJob`. A host handle is the natural owner.

### 3.7 Which settings are passed to BOTH the tools plugin and the session env today (with locations)

| Setting | Tools plugin | Session env / elsewhere | Failure when they disagree |
|---|---|---|---|
| Embedding model | `Memory.ts:44` `embedding` (string, required, `none` allowed), parsed `:84` | `SessionEnv.memory.embedding` / `searchEmbedding` (`Support.ts:76,84`); and `drainEmbeddings(env, embedding)` (`SessionEmbedding.ts:837`); `Recall.ts:97` | Tools say semantic and nothing was queued (defect 2); or env embeds with model A while tools query with model B: vectors of another model are ignored (`MemoryQuery.ts:25`), so hits vanish silently. |
| Embedding dims/batch/maxAttempts/judge | not carried (only `model`) | `MemoryEmbedding` object | tools query with default dims. |
| Min relevance floor | `Memory.ts:46` option | `MemorySearchHost.minRelevance` on `env.memory` (recall) | different floors for tool and recall. |
| Search timeout | `Memory.ts` `searchTimeoutSeconds` | `memory.timeout` | |
| Access policy | `Memory.ts:57` (code only) | `SessionEnv.access` (`Support.ts:61`) | tools and env decide differently |
| Tenant | `Memory.ts:32` (one per deployment) | `session.tenant` per session (the env has none) | tools read tenant X, sessions live in tenant Y: empty results, no error. |
| Model client | `Memory.ts:93` live getter (read once) | `SessionEnv.client` | |
| Clock | `systemClock` inside `searchTools` (no seam) | `SessionEnv.clock` | timestamps of tool-side reads/writes vs env |
| Storage | `ctx.root.storage` per call | `uow` by value | stale unit after swap |
| Screen | not passed (tools return stored text; `session_read turn_full` returns whole turns) | `SessionEnv.screen` | a screen on the env does not cover what search tools return (see 7, open question) |

## 4. Documented / live bugs of the "configured in one place, ignored in another" family

| Bug | Source | Root |
|---|---|---|
| High 2: `memory.embedding` alone does not index history; `session_search` semantic returns empty | `LIVE_SEARCH_CHECK.md:260-263`, status `:289-292` ("a host passes the same value to `createSessionEnv`") | embedding configured on env (memory) vs search (searchEmbedding) vs tools row |
| High 1: CLI harness built via `registryAgent` ignored the agent's model, ran on the person's own login | `LIVE_SEARCH_CHECK.md:252-258`, fixed `:286-288` (`e3dd0fd`) | model configured in agent spec, not carried to the harness route |
| `SessionEnv.prompts` never set by a host: after-turn operations and the memory judge ignore `config/prompts` | `PROMPTS_AND_SUMMARIES.md:85`, `PLUGINS.md:219` (`1bfeb86`); world `PromptsFixes/Session/SessionSteps.ts:9-13` ("as a host does") | prompts configured in registry, session side needs it by hand |
| Relevance floors by embedding model | `fb23874`, `Memory.ts:45` | floor knowledge keyed on the model string the tools plugin has; env path (recall) has `minRelevance` separately |
| Model-address guard; HTTP/2 listener leak (per request session) | `fd73e50`, `d9b0b23` | adjacent (config validated in one place only) |
| Latent, not yet seen live: `env.harnesses` vs router; `env.clock` vs clock seam; `worker` vs `claimedBy`; client binding cache | 3.4, 3.5 | same family |

## 5. Options

### Option A: `createHost(kernel, options)` in a new package, assembling env per unit from registries and seams (recommended)

New package `packages/host` (`@agent-harness/host`; depends on kernel, sessions, plugin-agent, plugin-harnesses, plugin-storage types; no cycle: `sessions` does not depend on `kernel`). It owns:
(1) a small set of new seams for the things that are config, not code; (2) code-provided options for functions (access, screen); (3) a live env factory; (4) loop ownership (worker, drain, sweep) and `dispose`.
- Pros: one place to configure each setting; tools plugin and env read the same seam; the worlds shrink; `createSessionEnv` stays as the low-level factory (unit tests untouched).
- Cons: new package and new seams (design surface); getter-backed envs need care with spreads.

### Option B: settings seam only (a single `hostSettings` seam), keep hand-built envs

Add one seam `host` holding `{embedding, access, screen, trace, prompts...}` read by `tools-memory` and by a `sessionEnvFrom(ctx, uow, overrides)` helper in `plugin-agent/Host.ts` (next to `registryAgent`).
- Pros: smallest change (about 150 lines); fixes double entry for embedding/access/prompts.
- Cons: still no owner for loops, worker identity, `openUnit`, staleness, closing; "two systems joined by convention" remains, one hop shorter. `plugin-agent` would have to import `sessions`.

### Option C: derive everything inside `createSessionEnv` from a `Context`

`createSessionEnv({ uow, ctx })` reads registries/seams from `ctx`.
- Pros: no new package.
- Cons: couples `sessions` to the kernel and Cordis (today it is deliberately independent: ports and plain values, usable with no kernel, as the 3 examples and ~1,300 unit tests do). Rejected.

## 6. Recommendation

Option A, built in three layers that can land and be tested separately:
1. Seams for data-shaped settings, copying the `clock` pattern exactly (interface in kernel `Entries.ts`, key in `SEAM_KEYS` and `Context`, `Service` subclass in a plugin, `liveX(ctx)` fallback getter in `Live.ts`).
2. Code-provided seams (`access`, `screen`) via a builtin in-code plugin (`cordis:<name>` builtins already exist: `Boot.ts:561-563`) wrapped by `createHost({access, screen})` so a function never has to pass through YAML.
3. `createHost` itself: live env factory + loop ownership + dispose.
Keep `createSessionEnv` public and unchanged: it is the unit path.

### 6.1 Type-only sketch (nothing here exists; names are proposals)

```ts
// ── new seams (kernel Entries.ts: minimal interfaces; providers narrow them) ──
interface IEmbeddingService {                        // key "embedding"; provider: plugin row `embedding` { model|"none", dimensions?, batch?, maxAttempts?, judge?, minRelevance?, searchTimeoutSeconds? }
  readonly embedding: unknown | null;                // MemoryEmbedding | null  (null = "none": words, grep, glob)
  readonly minRelevance: number | null;
  readonly timeoutSeconds: number | null;
}
interface IAccessService { readonly policy: unknown } // key "access"; provider: code-only builtin; default when absent: OWNER_ONLY (narrowest)
interface IScreenService { readonly text: ((s: string) => string) | null;      // key "screen"
                           readonly line: ((l: string) => string) | null;      // adapts to TraceSettings.redact
                           readonly tool: unknown | null }                     // IAiRedactor for tool results (ScreenedRuntime)
interface ITraceService  { readonly store: unknown; readonly flushSeconds?: number; readonly dir?: string } // key "traceStore"; provider row `trace-store` (LocalTraceStore dir); null = no trace
// kernel adds to SEAM_KEYS: "embedding" | "access" | "screen" | "traceStore" (and IClockService/IStorageService unchanged)

// ── the host ──
type HostOptions = {
  readonly kernel: IKernel;                          // already booted (bootHarness), or { plugins, ... } to boot
  readonly worker?: string;                          // default `${hostname}-${pid}`; ONE string used as env.worker AND claimedBy AND workerGone key
  readonly tenant: string;                           // feeds tools-memory (instead of its option) and the drain
  readonly access?: IAccessPolicy;                   // code-only; registered as the `access` seam; default OWNER_ONLY
  readonly screen?: IScreenOptions;                  // code-only; registered as the `screen` seam; default none (fail closed as today)
  readonly agents?: (ctx: Context) => IAgentSource;  // default: StaticAgentSource over registryAgent(ctx, spec from session type)   [OPEN: spec source]
  readonly polling?: { cancelSeconds?: number; heartbeatSeconds?: number; sweepIdleSeconds?: number }; // defaults 2 / 15 / 300; assert heartbeat < sweepIdle
  readonly feed?: ITurnFeed | "memory" | null;       // default "memory": MemoryTurnFeed + TurnWakeups owned by the host (process-wide)
  readonly onRequestExpired?: SessionEnv["onRequestExpired"];
  readonly loops?: { worker?: boolean; embeddings?: boolean | { everySeconds: number }; recovery?: boolean | { everySeconds: number } }; // default all off, so tests stay explicit
};

interface IHost {
  readonly kernel: IKernel;
  readonly worker: string;
  /** A fresh env over one unit of work, members read live from the seams/registries (getters). The unit is the caller's. */
  env(unit?: ISessionUnitOfWork): Promise<SessionEnv>;
  /** The common shape: open a unit, run `work(env)`, commit on success, roll back on error, release the unit. */
  withEnv<T>(work: (env: SessionEnv) => Promise<T>): Promise<T>;
  /** What the host derived, for logs and a startup line (embedding mode, storage kind, concurrentUnits, worker, access class). */
  describe(): IHostDescription;
  /** One embedding view for anything that needs it (drain, tools, env), always the seam's current value. */
  embedding(): unknown | null;
  start(): Promise<void>;                            // starts the opted-in loops (worker, drain, sweep)
  dispose(): Promise<void>;                          // stop loops, wait running turns (or cancel), then kernel.dispose() only if the host booted it
}
declare function createHost(options: HostOptions): Promise<IHost>;
```

### 6.2 What is derived live from registries/seams vs fixed

| Env member | Source in `host.env()` | Live? |
|---|---|---|
| `uow` | `ctx.storage.unitOfWork()` per call (never cached across a storage swap) | per call |
| `clock` | `liveClock(ctx)` (exists) | live getter |
| `client` | `registryClient(ctx)` **fixed to not cache bindings forever** (or a new client per env) | per env (open: see 3.5.3) |
| `prompts` | `registryPromptSource(ctx)` (exists) | live |
| `memory` / `searchEmbedding` | from the `embedding` seam, one value, `createSessionEnv`'s normalisation reused | live getter |
| `harnesses` | an `AiHarnessRegistry` view over `ctx.harnesses` + router | live |
| `access` | `access` seam, fallback `OWNER_ONLY` | live |
| `screen` | `screen` seam, fallback `null` | live |
| `trace` | `traceStore` seam, `redact` from screen | live |
| `openUnit` | `storage.capabilities.concurrentUnits ? () => storage.unitOfWork() : null` | live |
| `worker` | host option | fixed, one string everywhere |
| `agents` | host option (default over `registryAgent`) | per turn |
| `cancelPollSeconds`, `heartbeatSeconds` | host `polling` | fixed |
| `feed`, `wakeups` | host-owned process singletons | fixed |
| `onRequestExpired` | host option | fixed |

tools-memory after the change: `embedding`, `minRelevance`, `searchTimeoutSeconds` option become optional overrides; when absent it reads the `embedding` seam at each call (also fixes the single-read `client`), and uses `access` seam instead of the code-only option; `tenant` stays an option (or moves to the host: open).

### 6.3 What the test worlds look like on the new path

- `FullLoopWorld.openEnv`: `this.host = await createHost({ kernel: this.kernel, worker: "test", agents: planAgents, polling: { heartbeatSeconds: 0 }, trace: ... }); this.env = await this.host.env();` About 25 lines become 6.
- `MemoryWorld`/`SearchMcpWorld` overrides vanish: the `embedding` seam is a plugin row (`{ id:"embedding", module: ".../Embedding.ts", options: { model: this.embedder, judge } }`), which the `memory` tools row also reads. `SearchLiveWorld.openEnv` mutation, `LiveFixesWorld` hack and `SearchJournalWorld` spread are deleted (a LiveFixes scenario becomes "one row, both consumers agree").
- `PromptsFixes/Session`: spread deleted; `prompts` is always set.
- Screen scenarios (`SearchJournal`): `createHost({ screen: { text: (t) => t.replaceAll(hide, "[hidden]") } })`.
- Manual clock rows start to matter: `FullLoopWorld`'s `clock-manual` row now drives the env too (see risk 2).
- Unit path (`tests/sessions/*`, `SessionStore`, Storage steps, `SearchQuery`, `SessionRead`): unchanged; they keep `createSessionEnv` over file/in-memory units.

## 7. Risks and migration order that keeps the tests green

Risks (with likelihood):
1. Silent behaviour change in tools-memory (medium): today the options are the only source; a seam read must not alter the URL-less default. Mitigation: option wins over seam; log the effective mode (`tools-memory: embedding ...` line already asserted by `SearchToolsMcpSteps.ts:156`).
2. `clock` now flows into the env in kernel worlds (medium): scenarios under `clock-manual` that relied on real time for heartbeats/timeouts (`FullLoopSteps` sets `heartbeatSeconds:0`, `trace.flushSeconds`) may block on a never-advancing clock (`sleepUntil` in `Journal.ts` uses real timers; `ManualClock.sleep` advances instantly). Mitigation: keep `systemClock` in worlds that need it by an explicit host option `clock: "system"` during migration.
3. Getter-backed members vs `{...env}` spreads and `Object.assign` in tests (medium): SearchJournal/PromptsFixes/SearchLive patch envs; the spread freezes getters. Mitigation: first make those worlds go through host options (the point of the change), and a guard test that forbids spreading an env outside `withUnit`.
4. Security default on seam loss (low): an `access` provider unmounted during reload falls back to `OWNER_ONLY` (narrower), `screen` to `null` (free text dropped): both fail closed. Document it; do NOT fall back to "allow all".
5. Dependency direction (low): `plugin-tools` depends on `sessions`; `host` depends on both; no new cycle. `plugin-agent` stays registry-only.
6. `harnesses` live view changes `requireHarness` outcomes (low-medium): CLI harness names that were refused now pass. Tests that assert `unknown_harness` (grep `SessionTypeSettings` tests) use the default env and are unaffected.
7. Hot-reload interplay (medium): host built in the main process holds seams by getter, so file-row reloads are followed, but `IAccessPolicy` classes cross the bundle boundary: keep access/screen in the host (shared modules), not in reloadable bundles, or classes lose identity (`Boot.ts:22-31` `shared`).
8. Loop ownership (medium): starting a drain/sweep/worker loop inside tests would race the scenario steps. Mitigation: all loops off by default; `host.start()` explicit.

Migration order (each step green on its own; run `bun run check` and the BDD plugin suite between):
1. Fix stale client: stop caching bindings in `registryClient`'s path (or per-env client) and make `tools-memory` read `registryClient` per call. Add a test: swap a provider, next call sees it. (Pure bug fix, no API.)
2. Add `embedding` seam + plugin (`packages/plugin-embedding` or inside `plugin-tools`), with option-wins-over-seam in `tools-memory`. Existing rows keep working; new test: row without `embedding` option takes it from the seam.
3. Add `liveClock` use in `searchTools` env (kernel path only) and seams `access`, `screen`, `traceStore` with live getters in `Live.ts` and fallbacks. No consumer yet except tools-memory (access).
4. Create `packages/host` with `createHost`, `env()`, `withEnv()`, `describe()`, no loops. Characterisation test: for a fixed set of rows, `host.env()` deep-equals what `MemoryWorld.openEnv` builds today (modulo getters). Land with `examples/Host.ts` (first full-wiring example, replaces the gap in 3.1).
5. Migrate worlds one at a time, innermost first: FullLoop -> Memory -> SearchToolsMcp -> PromptsFixes/Session -> SearchLive -> SearchJournal -> LiveFixes. Delete each patch as its world moves. Keep `tests/sessions/*` on `createSessionEnv`.
6. Add loops (`start()`): worker, drain, recovery with one `worker` string; add the missing scenario for 3.4's `worker`/`claimedBy` mismatch (inline turn jobs and "gone").
7. Guard test (like the existing vocabulary guards, `523208c`): `createSessionEnv` may be called only from `packages/sessions`, `packages/host`, `tests/sessions`, and the unit-path test files; and a startup line from `describe()`.
8. Docs: one page "Host assembly" replacing the sentence "a host passes the same value to `createSessionEnv`" (`LIVE_SEARCH_CHECK.md:292`).

## 8. Size and risk estimate

| Piece | Estimate |
|---|---|
| Step 1 client/staleness fix + test | 0.5 day, low |
| Seams (4) with providers, kernel types, live getters, tests | 1.5 days, low |
| tools-memory change (option-wins-over-seam, live reads) | 0.5 day, low-medium |
| `packages/host` core (env factory, getters, `harnesses` view, `openUnit` derivation, describe) | 2 days, medium |
| Loops + worker identity + scenario for the mismatch | 1.5 days, medium |
| World migration (7 BDD files, about 300 lines net deleted) | 1.5 days, medium (risk 2 and 3) |
| Guard test, example, docs | 1 day, low |
Total about 8-9 working days; the ~1,300 unit-path tests are untouched; the BDD plugin worlds (about 8 files) are the only tests that change.

## 9. Open questions

1. Where do `IAccessPolicy`/screen interface types live so kernel `Entries.ts` can name them without importing `sessions`? (Kernel types them minimally as `IStorageService` does; the host package narrows. Confirm that pattern is acceptable for function-valued seams.)
2. Is `tenant` host-level (one per deployment, as the tools plugin has it) or per session (as `session.tenant` is)? Today they can disagree silently. Option: host `tenant` option plus a startup check against sessions in the store.
3. Where does the agent spec for `registryAgent` come from in a session turn (type settings: `agentRef`, model, harness, tools)? Tests build it from a `plan`; production has no mapping. The host cannot default `agents` until this is decided.
4. One embedding row or per-purpose (facts vs history)? Today one setting by decision (`LIVE_SEARCH_CHECK.md:289`); keep one, but the judge model rides on it (`MemoryEmbedding.judge`).
5. Should the `screen` also apply to what `session_read turn_full` and `memory_search` return to the model? Today the env's screen covers stored causes and summaries only; tool results use a third mechanism (`ScreenedRuntime`). A single `screen` seam could drive all three; needs a policy decision (fail-closed behaviour of a throwing screen on reads).
6. Should `harnesses` in env be removed in favour of asking the router directly (`Runtime.ts:88` also builds its own default registry)?
7. Hot reload of `access`/`screen`: allowed from files, or code-only and process-lifetime (risk 7)?
8. `trace`: is a trace-store plugin wanted (dir, redaction, retention), or does `createHost({trace})` stay code-only like `LocalTraceStore` is today? `plugin-trace` Archive (provenance) and `TraceSettings.store` should at least share one directory option.
9. Should `SEAM_KEYS` become load-bearing (iterated: snapshot lists, a startup check "every seam the host needs is mounted, or has a stated default")? Today it is only exported.
