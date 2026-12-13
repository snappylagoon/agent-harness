# 02 - The configuration matrix

Read-only investigation of `agent-harness` at main `d59f063`. Nothing under `C:\Users\U005345\Documents\GitHub` was modified.
Companion files, same folder: `matrix.csv` (the matrix, 142 rows, 10 columns), `matrix.psv` (same, pipe-separated source),
`ladder-probe.ts` and `ladder-probe2.ts` (scratch scripts that import the repo and exercise the ladder), `psv2csv.ts`.

Path shorthand used in the matrix and below: `Settings.ts` = `packages/sessions/src/records/Settings.ts` unless a package is named;
`Support.ts` = `packages/sessions/src/services/Support.ts`; `Boot.ts`, `Config.ts`, `Provenance.ts` = `packages/kernel/src/`.

## 1. Question

The self-review says: "Config has too many layers for one idea. Prompts resolve from a session setting, then the config folder,
then the built-in. Embedding is set in three places. Settings run through a ladder of layers. Each rule is defensible, but
together a newcomer cannot predict what a value will be."

This report is the evidence base for centralising configuration: every configurable setting, where it can be set, who reads it,
what wins, what is duplicated, what is dead; then a proposal over four layers, an `explain(setting)` and `doctor` design, and a
one-page precedence table.

## 2. Method

- Read the declarations: `config/*.yaml`, `config/prompts/*`, `docs/specs/MODEL_CATALOGUE_PLAN.md` (new model files, described from the
  plan only), every `definePlugin` options type in `packages/plugin-*`, the session ladder (`SettingsLadder.ts`,
  `records/Settings.ts`, `services/SessionSettings.ts`, `SessionTypeSettings.ts`, `SessionTypeTenantSettings.ts`, `Seed.ts`),
  the agent config (`agent/src/records/AgentConfig.ts`, `Settings.ts`, `Context.ts`, `Request.ts`, `Turn.ts`), `AgentSpec`
  (`Spec.ts`), `SessionEnv` (`Support.ts:44-100`), harness plugin options, storage options, kernel `Boot.ts`/`Config.ts`.
- Grepped `process.env` / `Bun.env` over `packages/` (9 non-test files, 5 read variables that matter).
- For every ladder and agent key I grepped its readers outside the declaring file. "Dead" means: declared, never read anywhere in
  this repo. A host application outside the repo could still read a key (flagged "host-read at most").
- Ran two scratch scripts against the real `combined`, `tenantRefusals`, `effectiveConfig`, `setLeaves`, `memoryRecall` to check
  behaviour claims (output quoted in 4.4).
- Did not run the model-config worktree; the new files are described from the plan.

## 3. The matrix

Full table: `matrix.csv`. Columns: id, area, setting, layers where it can be set (file:line), readers (file:line), default,
validation, precedence when set in several places, duplicated, dead. Rows group closely related keys (a 9-knob block is one row);
the leaf-key estimate is in the right-hand column.

| Area | Rows | Leaf keys (est.) | Notes |
|---|---|---|---|
| Deploy files (`plugins.yaml`, prompts, skills, models.yaml, planned labs/providers) | 11 | ~13 (+~35 planned card fields) | models.yaml is replaced by M3 |
| Plugin options (`definePlugin`) | 25 | ~58 | zod-checked in 7 of 17 plugins; 4 storage options unreachable from YAML |
| Environment variables | 8 | 10 read by code (+44 allowlisted pass-through names for CLIs) | 5 matter: `AGENT_HARNESS_MODELS`, `AGENT_HARNESS_STORAGE_URL`, `OLLAMA_BASE_URL`, `OLLAMA_CONTEXT_LENGTH`, `MODEL_GATEWAY_DEBUG` |
| Session ladder (`SessionConfig`) | 47 | 54 | 9 groups; only 15 keys carry a `SettingKind` |
| Agent config (`AiAgentConfig`) | 20 | ~80 | 9 groups; operations x9 is 37 of them |
| `SessionEnv` members and what they carry | 15 | ~31 | includes `TraceSettings` (9) and `MemoryEmbedding` (5) |
| `AgentSpec`, `SpecAgentSourceOptions` | 5 | ~24 | |
| Per call (`TurnRequest`, request options, tool arguments, delegates) | 4 | ~15 | |
| Harness options, kernel boot/reload/watch | 7 | ~25 | |
| **Total** | **142** | **~300** | |

Counts the caller asked for:

- **Settings found:** 142 matrix rows, about 300 leaf keys.
- **Duplicated:** 88 rows touch an idea that has a second home or name, in 27 distinct duplicate groups (section 5).
- **Dead:** 10 rows, 16 leaf keys declared and never read (`LAD-04, 06, 11, 17-20, 27`, `AGT-02`, `AGT-07` memoryResolve), plus 1
  "maybe" (`runtime.runtime`, which the doc says the host resolves).

Dead keys, with evidence (grep for readers outside the declaring file returned nothing):

| Key | Evidence |
|---|---|
| `promptId` / `promptVersion` pins on type and session layers, and `effectivePrompt()` | `SettingsLadder.ts:228` has no caller; the pin is written (`SessionTypeSettings.ts:154`, `SessionSettings.ts:149`) and never rendered |
| `prompt.inputs` | `Settings.ts:211`; no reader |
| `limits.maxActivePerOwner` | `Settings.ts:224`; no reader |
| `codeSandbox.allowed, sources, outputs, maxTurnsPerTenant, maxSeconds, maxActivePerOwner, idleSeconds, defaultHarness, summarizePrompt` (9) | `Settings.ts:258-277`; `sessionConfigAllowsCodeSandbox` (`Settings.ts:327`) has no caller. The whole group is declared, merged, tenant-combined and tested for narrowing, and read by nothing |
| `graph.title.retitleEveryTurns` | `Seed.ts:23` admits "not read until the title cadence is built" |
| `generation.embedding` (agent config) | `AgentConfig.ts:162`; no `generation?.embedding` access anywhere |
| `operations.memoryResolve` | `agent/records/Settings.ts:83`; doc says it is resolution's judge, but the resolver reads `embedding.judge` (`SessionMemoryResolution.ts:337`) |
| `graph.memory.inject` | Not dead (read at `SettingsLadder.ts:300`) but deprecated, and `Seed.ts:56` still seeds `chat` with it |

## 4. The settings ladder in one page

### 4.1 Layers, lowest to highest

| # | Layer | Where it lives | Who writes it | Versioned |
|---|---|---|---|---|
| 0 | Code defaults | `AI_*_DEFAULTS` (`agent/records/*`), `RECALL_DEFAULTS`/`RESOLVE_DEFAULTS` (`SettingsLadder.ts:282,330`), `DEFAULT_QUEUE_*` (`Settings.ts:239`), constants in graph builders | developers | git |
| 0' | Seeded types | `Seed.ts` (`chat`, `evaluation`, `operation`), written to the DB by a seed run (`services/SessionSeed.ts`; the referenced `scripts/seeds/SeedSessionTypes.ts` is not in this repo) | developers/deploy | a new type version per seed change |
| 1 | Agent definition | the client's `AgentSpec` (`Spec.ts:251`: `settings` is an `AiAgentConfig`, `model`, `instructions`, `harness`), or `AiAgentOptions.settings` in code; "agent version" is the client's opaque `AgentSpec.revision` | the client of the session service | the client's own revision; the turn keeps a `definition` snapshot |
| 2 | Session-type layer | DB, `SessionTypeSettings` (`Settings.ts:412`): sparse `SessionConfig` + prompt pin + `runtime {graph, harness, runtime}` | platform admin (the controller decides who) | append-only `version`; `expectedVersion` gives optimistic locking; `replace:true` resets |
| 3 | Tenant layer over a type | DB, `SessionTypeTenantSettings` (`Settings.ts:429`), keyed by `(type, tenant)` | the tenant's admins | append-only `version`; `revertTenantTypeSettings` writes an old version again as the newest |
| 4 | Session layer | DB, `SessionSettings` (`Settings.ts:442`) | the session's owner or admin (`SessionAction.Admin`, `SessionSettings.ts:127`) | append-only `version`; records `typeSettingsVersion` it was written over (informational: reads always use the latest type) |
| 5 | Request | `TurnRequest.settings` (`TurnRunner.ts:215`), `AiRequestOptions` | the caller of one turn | stored on the turn's `request` |

What a turn runs with (`TurnRunner.ts:133-140, 185-205`, `Runtime.ts:94-122`):

1. `typeLayerFor(env, type, tenant)` = `forTenant(latest type layer, latest tenant layer)` (`Support.ts:261`).
2. `effectiveConfig(typeLayer, sessionLayer)` = `sessionConfigOverriddenBy` (`SettingsLadder.ts:219`).
3. Only `effective.agent` goes to the loop: `aiAgentConfigOverriddenBy(effective.agent, request.settings)` is the request's
   settings over the agent's own; the loop (`Agent.ts:816-868`, `Turn.ts:140-215`) merges that over the agent definition and
   enforces narrowing. The rest of `effective` (history, memory, queue, feedback ...) is read by the session flow directly.
4. Output tokens are capped by `limits.maxOutputTokens` (`cappedOutput`); the turn's cost budget is capped by what is left of
   `limits.maxCostUsd` (`turnSettings`, `TurnRunner.ts:189-203`).

### 4.2 Merge rule

Sparse, field by field. `merged()` (`core/Base.ts:45`): a field the upper layer sets (`!== undefined`) replaces the lower one; a
group named in `MergeRules.groups` merges field by field, down to each operation; `prompt.inputs` merges key by key; **arrays and
other records replace whole** (`kinds`, `tools.enabled`, `operations.<op>.options`). `null` is never a value in a layer, only
"left out", so a layer cannot clear a setting by naming it: it resets by `replace: true` (and `null` is a real value only in
`budget`, `approvals`, `wait`).

### 4.3 Permission kinds (`SettingKind`, `Settings.ts:356`; `SETTING_KINDS`, `Settings.ts:372`)

Only a tenant's layer is combined by kind (`combined`, `SettingsLadder.ts:118`); session over type is plain override except where
the key is type-only.

| Kind | Rule when the tenant sets it | Keys (15) |
|---|---|---|
| Ceiling | the lower of type and tenant; a write above the type is refused `over_ceiling` | `limits.maxTurns/maxTotalTokens/maxCostUsd/maxOutputTokens`, `codeSandbox.maxTurnsPerTenant/maxSeconds`, `graph.memory.recall.candidates/maxItems/maxTokens`, `graph.memory.resolve.candidates` |
| Permission | the narrower (bool AND, list intersection, ordered scale); wider refused `wider_than_type` | `codeSandbox.allowed/sources/outputs`, `graph.memory.visibility` (session < owner < tenant), `graph.memory.recall.sources` (session < tenant) |
| Default | the tenant's value replaces the type's | everything else (39 of 54 ladder leaves, including all of `agent.*`) |

Unset means narrowest for `codeSandbox.allowed`, `visibility`, `recall.sources` (`UNSET_IS_NARROWEST`, `SettingsLadder.ts:58`); an
unset ceiling bounds nothing, so the tenant's stands.

### 4.4 Who may set which layer

- `TYPE_ONLY_SETTINGS` = `limits, feedback, retention, codeSandbox` (`Settings.ts:332`) and 9 `TYPE_ONLY_FIELDS` (`:338`:
  `visibility`, `recall.sources/candidates/maxItems/maxTokens`, `resolve.*`): a session write is refused
  `setting_not_session_settable` (`SessionSettings.ts:128-135`). The type's `runtime` is the type's alone.
- `TENANT_UNSETTABLE` = `retention` (`Settings.ts:353`), because the purge runs per type.
- A kind (`chat`, `evaluation`, `operation`) allows only some `graph` groups; a write outside its allow-list is refused
  (`requireGraphSettings`, `Support.ts:237`).
- Tenant writes are checked against the type at write time (`tenantRefusals`); a type lowered later is applied at read.
- **Narrowing the loop enforces, and what it does not** (`Turn.ts:146-215`): a request may only narrow `autoApprove`,
  `routing.mode`, `tools.enabled`, `permissions`, and may only turn `wait.suspend` off. It does **not** narrow `budget`: a
  request's budget replaces the agent's (`Turn.ts:143`, `Agent.ts:850`).

Probe results (`ladder-probe2.ts`, real code): type sets `agent.budget.maxCostUsd 1, maxSteps 5, approvals.autoApprove read,
queue.maxDepth 5, recall.minRelevance 0.5`; a tenant layer sets `1000, 500, delete, 5000, 0`. `tenantRefusals` returns `[]` and
`combined` gives `{maxSteps:500, maxCostUsd:1000, autoApprove:"delete", queue.maxDepth:5000, recall.minRelevance:0}`. The tenant
layer is "narrowing only" for 15 declared keys, and widening for the other 39. (`autoApprove: delete` is refused later, at turn
start, only if it exceeds the *agent definition's* level, not the type's.) `ladder-probe.ts`: `maxOutputTokens 32000` over a type
ceiling 16000 and `candidates 50` over 20 are refused; a tenant `visibility: owner` over `tenant` is accepted.

### 4.5 How a tenant's session-type settings are versioned

Three append-only series, each `(key, version)`: type `(code, version)`, tenant `(code, tenant, version)`, session `(sessionId,
version)`. A change writes version n+1 and never edits n (`SessionTypeSettings.ts:182-193`); a no-op write returns the latest
(`sameSets`); `expectedVersion` refuses a stale writer (`settings_version_conflict`). Reads always use the latest of each. A turn
records `typeSettingsVersion` (the type version only, `TurnRunner.ts:130,604`) and `settingsVersion` (the session layer's,
`:491`), and `snapshot.settings` = the effective merged config (`:600-603`). **The tenant layer's version is not recorded on the
turn** (the combined layer is, as values; its version is not), so "which tenant version did this turn run on" cannot be answered
except by comparing timestamps. A session layer records the type version it was written over but is not pinned to it.

## 5. Duplicates and conflicts (a)

27 groups. Evidence is file:line.

### 5.1 Embedding: five homes (the review said three)

| # | Home | Declared | Read |
|---|---|---|---|
| 1 | Tools plugin option `embedding` (string, required) | `plugin-tools/Memory.ts:44`, docs `MEMORY.md:198` | `Memory.ts:84` into `host.embedding`; `SearchTools.ts:213`, `MemoryLookup.ts:93` |
| 2 | `SessionEnv.memory.embedding` (`MemorySearchHost`) | `Support.ts:76`, `MemoryQuery.ts:279` | `Recall.ts:96,111`, `Support.ts:130-136` |
| 3 | `SessionEnv.searchEmbedding` | `Support.ts:84` | `Support.ts:137`, `SessionBranching.ts:229`, `SessionRecovery.ts:258`, `SessionSearchBackfill.ts:73` |
| 4 | `SpecAgentSourceOptions.memorySearch.embedding` | `Spec.ts:421` | `Spec.ts:456`, `memoryLookup` |
| 5 | `AiAgentConfig.generation.embedding` | `AgentConfig.ts:162` | none (dead) |

Conflicts in the evidence:
- 2 and 3 are reconciled by code (`createSessionEnv`, `Support.ts:123-132`: whichever is given feeds the other); 1 is not
  reconciled with them. A deployment names the model in `plugins.yaml` (queries) and again in host code that runs
  `drainEmbeddings` (indexing); nothing compares them. Vectors record their own model, so a mismatch is silent "no semantic hits".
- The plugin parses only `{ model }` (`Memory.ts:84`). `MemoryEmbedding.batch`, `maxAttempts`, `dimensions` and `judge`
  (`MemoryQuery.ts:244-263`) cannot be set from `plugins.yaml`. With the plugin alone, `judge` is null, so resolution never asks a
  model (`SessionMemoryResolution.ts:337-339`).
- The resolution judge has two declared homes: `operations.memoryResolve` (declared, unread) and `embedding.judge` (read).
- Nothing in a turn calls an embedding model (`docs/MEMORY.md:36`); the host schedules the drain, so "which embedding" is a
  host-code decision with no file home.

### 5.2 Prompts: three sources, plus four more places that carry a prompt

Operation prompt: `operations.<op>.prompt` in any ladder layer, request or agent (`agent/records/Settings.ts:56`), then the
`prompts` registry (file `config/prompts/op_*.md`, else inline plugin option; the file wins, `Directory.ts:92`), then the built-in
(`core/operations/Prompts`). The one place precedence is decided is `withSourcePrompt` (`agent/prompts/Source.ts:40`), but it is
called from 8 sites (`Agent.ts:541`, `Operations.ts:170,641,969`, `Approval.ts:329`, `Around.ts:61`,
`SessionMemoryResolution.ts:337`), and the source reaches them by three paths: `AiAgentOptions.prompts` (`Agent.ts:351`),
`SessionEnv.prompts` (`Support.ts:74`), and `registryPromptSource` (`plugin-agent/Host.ts:36-47`). Other prompt-like homes:
the session/type **pin** (`promptId/promptVersion`, dead), `prompt.inputs` (dead), `instructions.text` (read, `Runtime.ts:109`),
`AgentSpec.instructions`, request `instructions`, `title.guidance` and `op_*` `guidance` parameters, `codeSandbox.summarizePrompt`
(dead), `memory.embedding.judge.prompt`. Also `op_summarize_update` is read by a different call (`Agent.ts:553`).

### 5.3 Budgets, limits and output tokens

| Idea | Homes |
|---|---|
| tokens | `budget.maxTotalTokens` (per turn, 200000, input+output) `AgentConfig.ts:203`; `limits.maxTotalTokens` (per session) `Settings.ts:219` |
| cost | `budget.maxCostUsd` `AgentConfig.ts:205`; `limits.maxCostUsd` `Settings.ts:220`; the second caps the first at read (`TurnRunner.ts:189`) |
| seconds | `budget.maxSeconds` 300; `codeSandbox.maxSeconds` (dead); `AiDelegate.maxSeconds` 60 (`Delegates.ts:63`); `DEFAULT_JOB_SECONDS` 3600; `wait.deadlineSeconds` 86400; `approvals.approvalTimeout` 90 (default written twice: `AgentConfig.ts:76`, `Step.ts:240`) |
| output tokens | `generation.text.maxOutputTokens`; per-operation knob; `limits.maxOutputTokens` (ceiling, clamps); `recovery.maxOutputTokensCeiling`; model card maximum; `DEFAULT_OUTPUT_TOKENS 8192` (`SettingsLadder.ts:351`) |
| steps | `budget.maxSteps` 10; `AiDelegate.maxSteps` 8 |

Conflict: `budget` is documented as narrowed by a request ("the limits can only be narrowed", `AgentConfig.ts:36`) but only three
fields are, and `budget` is not among them (4.4).

### 5.4 Model choice

`AiAgentOptions.model` (`Agent.ts:169`) and `generation.text.model` (`AgentConfig.ts:161`) and `AgentSpec.model` (`Spec.ts:260`)
and request `model` (`Request.ts:118`) and harness option `model` (`Spec.ts:590`); per operation `operations.<op>.model` >
`operations.model` > main (`Settings.ts:100`); `routing.model`; `embedding.judge.model`; `operations.memoryResolve.model` (dead);
CLI harnesses map the model to `ANTHROPIC_DEFAULT_<slot>_MODEL` (`ClaudeCode.ts:248`) and CLIs read `ANTHROPIC_MODEL` from the
environment (`Environment.ts:36`). `docs/specs/MODEL_CATALOGUE_PLAN.md` addresses what a model *is*, not which model a role *uses*.

### 5.5 The rest

6. **Relevance floors (four):** tool call `min_relevance`; plugin `minRelevance` (`Memory.ts:46`); ladder `recall.minRelevance`
   default 0.3 (`SettingsLadder.ts:287`); a code table by embedding model (`RelevanceFloors.ts`, 0.12 to 0.42). `RelevanceFloors.ts:7`
   says "the model catalogue (M3) will carry a floor per model". Recall's 0.3 is a flat number over a measurement that varies 3x by model.
7. **Memory on/off and reach:** `graph.memory.enabled` is read in three places (`Chat.ts:31`/`Compaction.ts:104`, `Journal.ts:144`, after-turn policy `Around.ts`), plus `recall.enabled`, deprecated `inject`, and
   `AgentSpec.remembers`. Reach: plugin `scope` (`Memory.ts:34`), `AgentSpec.memoryAccess.scope`, `graph.memory.visibility`,
   `recall.sources`. A second memory system, `AgentSpec.memory{key,limit}` (`Spec.ts:222`), sits beside `graph.memory`.
8. **Harness (five):** type `runtime.harness`, `AgentParts.harness`, `AgentSpec.harness`, dead `codeSandbox.defaultHarness`, plugin rows. Code order
   is `runtime.harness ?? parts.harness ?? internal` (`Runtime.ts:98`); the `AgentSpec` comment says "None: the session type's"
   (`Spec.ts:281`), which reads as the reverse.
9. **Compaction/history:** `history.keepRecentTurns` and `compaction.keepRecentTurns` are one idea; the default 2 is written in 5
   files (`Chat.ts:8`, `Compaction.ts:25`, `Conversation.ts:86`, `Operations.ts:926`, plugin-agent `Host.ts:119`); `keepRecentBatches`
   defaults **3** in `Compaction.ts:24` and `Host.ts:122` but **2** in `Conversation.ts:87` and `Operations.ts:927`; `overRatio` 0.7 in 3
   files; `summarizeOver` 120000 in `Conversation.ts:84` and `Seed.ts:54`; the registry agent compacts by default, a session type only when switched on.
10. **Storage URL:** plugin `url`, env `AGENT_HARNESS_STORAGE_URL`, `DEFAULT_URL`. `plugins.yaml` says `libsql:./data/harness.db`; the library default is
    `libsql:./data/agent.db` (`storage/Storage.ts:113`). The plugin always passes its url, so the env var is read only by other
    callers of `openStorage`. `busyMs/immediate/poolSize/schema` cannot be set from the file (`plugin-storage/Storage.ts:51`).
11. **Catalogue path:** `Catalogue.path`, `Bedrock.catalogue`, `AGENT_HARNESS_MODELS`, cwd, source copy; `plugins.yaml` names it twice.
12. **Bedrock regions / Ollama:** regions are in `Defaults.ts:27-30`, the plugin default (`Bedrock.ts:12`) and the catalogue file; Ollama base URL in
    `Ollama.ts:31`, `Defaults.ts:40`, `OLLAMA_BASE_URL`, the plugin option; the context length likewise. AWS profile/region: plugin `profile`, ambient env, CLI allowlist.
13. **approvals.autoApprove vs permissions.mode:** two ways to say "what runs unasked".
14. **Tenant:** plugin `tenant` (one per deployment, `Memory.ts:32`) vs `session.tenant` everywhere else.
15. **Access policy:** given to the plugin (`Memory.ts:57`) and to `SessionEnv` separately.
16. **Trace destination:** `Archive.dir` plugin vs `SessionEnv.trace.store`.
17. **Clock, harness registry, client:** kernel seam/registry vs `SessionEnv.clock/harnesses/client`.
18. **Name clash:** `graph.memory.maxItems` (facts kept) vs `recall.maxItems` (facts injected).
19. **Search timeouts:** `searchTimeoutSeconds`, `MemorySearchHost.timeout`, `DEFAULT_SEARCH_TIMEOUT_SECONDS`.
20. **Tool/skill `prefix`** option in 5 plugins; **`debounceMs`** in reload and watch; **`MODEL_GATEWAY_DEBUG`** has an older twin.
21. **Instructions:** agent definition, `AgentSpec.instructions`, ladder `instructions.text`, request `instructions`.
22. **Screens:** `SessionEnv.screen` vs `AgentSpec.redactToolResults`.
23. **Validation inconsistency:** 7 of 17 plugin option sets are zod-strict; the rest ignore typos.
24-27. Resolve thresholds measured on one model kept as global defaults (like floors); `models.yaml` `providers` vs code regions; `maxActivePerOwner` in two groups; approval timeout defaults twice.

## 6. Proposal (b): where each setting should live

The four layers:

| Layer | Holds | Rule |
|---|---|---|
| L1 code default | properties of an algorithm; one constant, one file per package | never overridden by env; every default lives once |
| L2 deployment files (`config/`) | infrastructure and identity: plugins, storage, models and providers, prompt texts, skills, the embedding/operations model roles, trace dir | read at boot or live-reloaded; one reader (a `Config` service); the only place that may read env |
| L3 session-type settings in DB | tenant-visible behaviour: history, title, memory, recall, resolve, compaction, queue, limits, feedback, retention, instructions | every key declares a `SettingKind`; **undeclared = type-only**; tenant narrows only |
| L4 per call | what one turn or one tool call asks | may only narrow the layer below, including `budget` |

Assignment, by family (full detail per key is in the CSV):

| Setting family | Today | Should live | Change |
|---|---|---|---|
| plugin rows, `enabled` | L2 | L2 | zod-check every plugin's options (10 plugins lack it) |
| storage url, StorageOptions | plugin, env, library default | L2 `plugins.yaml` | drop env and `DEFAULT_URL` fallbacks; expose `busyMs, immediate, poolSize, schema` in the row |
| catalogue path, regions, Ollama url/context, AWS profile | 3-5 homes each | L2 model files (`model_providers.yaml` `connection`) | delete the plugin options `regions/catalogue/baseUrl/contextTokens` and `Defaults.ts` literals; one env var `AGENT_HARNESS_CONFIG` (the config directory) replaces `AGENT_HARNESS_MODELS` |
| model cards, pricing, per-model embedding floor/dimensions | code table + file | L2 `model_labs.yaml` `extensions` | move `RelevanceFloors` and Titan-calibrated resolve thresholds into the card's `extensions.embedding` (planned M3 per `RelevanceFloors.ts:7`) |
| model **roles**: `embedding`, `operations`, `judge`, `routing` | 5 homes for embedding, 3+ for operations | L2: a `roles:` block in `model_providers.yaml`, resolved once at boot into the kernel's model registry; L3 may only name a role, never an address | delete plugin `embedding`, `searchEmbedding`, `memory.embedding`, `memorySearch.embedding`, `generation.embedding`; one resolved `MemoryEmbedding` handed to env and tools |
| prompts | setting, file, inline, built-in, pin | L2 files + L1 built-in only | drop the plugin `prompts` inline option; drop `operations.<op>.prompt` from L3 (keep for L4/eval, documented as "test only"); tenant flavour goes through `instructions.text`/`title.guidance` (data, not templates); one `IPromptSource` (the kernel registry), not three injection paths |
| history, title, memory, recall, resolve, compaction, turnSummary | L3 | L3 | merge `history.keepRecentTurns` into `compaction.keepRecentTurns`; defaults in one `Defaults.ts`; give every key a kind (the 39 "Default" keys: ceiling or type-only) |
| limits, retention, feedback, queue | L3 | L3 | keep; `queue.*` become ceilings |
| per-turn `budget.*` | agent def + request (replace) | L1 default + agent definition (L2/client) + L4 narrowing | make `budget` narrow-only (a `budget` request that widens is refused like `autoApprove`) |
| `approvals`, `permissions`, `wait`, `routing`, `tools.*`, `recovery` | agent config | agent definition + L4 narrowing; **not** in L3 unless a reader needs it | merge `approvals.autoApprove` into `permissions.mode` or document one as sugar |
| session limits vs turn budget | two same-named families | L3 `limits.*` (session) vs `agent budget` (turn): rename (`sessionLimits`, `turnBudget`) | naming only |
| harness | 5 homes | L3 `runtime.harness`; the plugin row only registers | delete `codeSandbox.defaultHarness`; fix `Spec.ts:281` comment |
| memory reach | 4 homes | L3 `visibility`/`recall.sources` (tenant behaviour) + `AgentSpec.memoryAccess` (agent) | the plugin `scope` stays as deployment ceiling; document one rule: narrowest wins |
| tenant for search tools | plugin option | derive from caller | keep until multi-tenant deployments need it |
| `SessionEnv` members (`cancelPollSeconds`, `heartbeatSeconds`, `trace`, `worker`, ...) | host code | L1 defaults, L2 where a deployment needs a file knob (`trace.dir`) | host code keeps behaviour objects (`agents`, `uow`, `screen`, `access`); values come from `Config` |
| env vars | 5 that matter | `AGENT_HARNESS_CONFIG` only, plus ambient `AWS_*` for SDKs | the CLI allowlist stays (not settings) |

Delete or merge, in order of value:

1. Delete the dead: `codeSandbox` (9) unless a host proves it reads them, `limits.maxActivePerOwner`, `prompt.inputs`, the prompt pin and
   `effectivePrompt`, `retitleEveryTurns`, `generation.embedding`, `operations.memoryResolve`, `memory.inject` (and re-seed `chat`).
2. Merge five embedding homes into one role; merge four relevance floors into "model floor, narrowed by L3 `recall.minRelevance`, then call".
3. Collapse prompt injection to the registry; remove the inline option and L3 `operations.<op>.prompt`.
4. One `Defaults.ts` (or one table per package) for the 5 duplicated defaults (`keepRecentTurns`, `keepRecentBatches`, `overRatio`,
   `summarizeOver`, `approvalTimeout`) and the Ollama/Bedrock literals.
5. Make the tenant layer safe: unknown key = type-only; record the tenant version on the turn.
6. Make `budget` narrow-only; correct the three misleading comments (`AgentConfig.ts:36`, `Spec.ts:281`, `Support.ts:81`).
7. Validate every plugin's options with zod strictObject.

## 7. `explain(setting)` and `doctor` (c)

### 7.1 What the kernel's provenance records today

`kernel/src/Provenance.ts` records **who provides a registry entry**, not what a setting is: `ProvenanceService.of(registry, id)`
returns `{plugin (the config row), module, bundle, swaps, version}` for entries of `tools, models, providers, harnesses, skills,
prompts`; `record(subject)` announces `provenance/recorded` at a call (`:97-110`), and only `plugin-agent/Host.ts:90-96` calls it
(tool use). It has no value, no layer, no file path, no version of a setting. What does exist, in pieces:

- `SessionTypeTenantSettings.describe()` (`:60`) returns `setBy` (dotted path to `"type"` or `"tenant"`) and `capped` for two layers;
  `setLeaves()` (`SettingsLadder.ts:211`) flattens any layer to dotted paths.
- The turn row: `typeSettingsVersion`, `settingsVersion`, `snapshot.settings` (effective values), `snapshot.definition`.
- The kernel snapshot: each plugin row's `module`, `bundle`, `swaps`, `status`.

Missing: per-key origin for session/request/agent/file layers, the tenant version, the value of file-layer settings at turn time,
and a registry for file settings.

### 7.2 Design

```ts
type Layer = "code" | "file" | "agent" | "type" | "tenant" | "session" | "call";
interface Candidate { layer: Layer; origin: string; version?: number; value: unknown; applied: boolean; why?: string }
interface Explained<T> {
  key: string;            // "graph.memory.recall.minRelevance"
  value: T;               // effective
  layer: Layer;           // which layer decided
  origin: string;         // "tenant acme v2 of type chat" | "config/plugins.yaml:memory.options.embedding" | "default Defaults.ts:12"
  rule: "replace" | "ceiling" | "permission" | "narrow-only" | "type-only";
  trail: Candidate[];     // every layer that sets it, lowest first; applied=false rows say why ("capped by type 20", "type-only")
  readers: string[];      // from the descriptor
  warnings: string[];     // see doctor
}
explain(key: string, scope?: { tenant?; sessionType?; sessionId?; request? }): Promise<Explained<unknown>>
```

Build on what exists:
1. A **descriptor table** generated once from the schemas: `{ key, schema, kind (SettingKind or "narrow-only"), layersAllowed, default, readers }`.
   `SETTING_KINDS`, `TYPE_ONLY_*`, `TENANT_UNSETTABLE` become fields of it, so the table is the one list a newcomer reads.
2. **Read through one accessor**, `settings.get(key, ctx)` (sessions) and `config.get(key)` (kernel), so a test can assert that every
   descriptor has a reader and a lint can ban `process.env` and raw `config.graph?.x` reads. That is how the 16 dead keys would have
   failed CI.
3. Extend `describe()` to six layers: it already walks `setLeaves` per layer; add the agent definition (`AgentSpec.settings`), session,
   request, and for file settings a `settings` registry in the kernel (id = key, owner = plugin row) so `provenance.of("settings", key)`
   returns plugin row + module + bundle + swaps for free.
4. Record at the turn: `snapshot.origin = { key: "layer@version" }` for the keys a turn read, and `tenantSettingsVersion`
   (`TurnPrepared`, `Events.ts:152`). Then `explain --turn <id>` answers for the past, not only the present.
5. File layer origin: YAML gives file and key path, not line numbers (`Bun.YAML.parse`, `Config.ts:46`); use `file:key.path`.

### 7.3 Mock `doctor` output (10 real settings; values illustrative, structure real)

```
$ bun run doctor --tenant acme --type chat
SETTING                                   VALUE                       LAYER    ORIGIN
embedding.model                           bedrock-eu:amazon.titan-embed-text-v2:0
                                                                      file     config/model_providers.yaml:roles.embedding
  WARN  plugins.yaml:memory.options.embedding says nomic-embed-text; two models would index and query (today: no check)
graph.memory.recall.minRelevance          0.34                        type     chat v3 (tenant acme v2 raised 0.30 -> 0.34, allowed: raise-only)
  trail  code 0.30 | type chat v3 0.30 | tenant acme v2 0.34 applied | model floor cohere-v3 0.34 (info)
graph.memory.visibility                   owner                       tenant   tenant acme v2 (type chat v3: tenant; narrowing applied)
limits.maxOutputTokens                    16000                       type     chat v3 (tenant acme v2 asked 32000: capped, over_ceiling)
agent.budget.maxCostUsd                   5.00                        agent    AgentSpec support-bot rev v7
  WARN  tenant acme v2 sets agent.budget.maxCostUsd 1000: key has no kind, widening accepted (proposed: type-only)
operations.model                          claude-haiku-5-5 (role operations) file    config/model_providers.yaml:roles.operations
prompt op_title                           config/prompts/op_title.md  file     sha 1f3c... (3 sources considered: built-in, file *, setting none)
graph.history.keepRecentTurns             2                           code     Defaults.ts (5 duplicate literals today; doctor shows the single value)
storage.url                               libsql:./data/harness.db    file     config/plugins.yaml:storage.options.url
  WARN  AGENT_HARNESS_STORAGE_URL is set and ignored (plugin passes options.url)
catalogue.path                            config/model_providers.yaml file     AGENT_HARNESS_CONFIG=./config
unused keys in stored layers              type chat v3: memory.inject (deprecated), codeSandbox.* (no reader)
```

Per-key mode: `explain graph.memory.recall.minRelevance --tenant acme --type chat` prints the full trail and the `readers` list.
Existing code makes the layer/trail columns cheap (`combined`, `setLeaves`, `describe`); the new work is the descriptor table, the
file-layer registry, and the turn-time origin record.

## 8. One-page precedence table (d)

"Wins" runs left to right (leftmost wins). N = narrow-only (an upper layer may only restrict), R = replace, C = ceiling (lower of).

| What you want to know | Winner first ... last | Rule | Notes |
|---|---|---|---|
| Model of the main text call | request > session > type > `AgentSpec.settings` > `AgentSpec.model` / `options.model` | R | only the loop checks it exists |
| Model of an operation (title, summary, ...) | `operations.<op>.model` > `operations.model` > main model | R | `memoryResolve` ignored; resolution judge is `embedding.judge` |
| Prompt of an operation | `operations.<op>.prompt` > `config/prompts/op_*.md` > plugin inline > built-in | R | file wins over inline |
| System instructions | agent definition + `instructions.text` (session, then type) | append | request `instructions` replaces |
| Embedding model | none decides: tools plugin, `SessionEnv.searchEmbedding`/`memory`, `memorySearch`; `createSessionEnv` merges the two env ones | R | five homes; no check |
| Relevance floor (search) | call `min_relevance` > plugin `minRelevance` > model floor > 0.4 (words) | R | |
| Relevance floor (recall) | session > tenant > type > 0.3 | R | flat, not by model |
| Per-call output tokens | `limits.maxOutputTokens` clamps `generation.text.maxOutputTokens` (default 8192) | C | recovery may escalate to its own ceiling or the card maximum |
| Turn cost | `limits.maxCostUsd` caps `budget.maxCostUsd` | C | |
| Turn steps/seconds/tokens | request budget > agent budget > defaults (10, 300 s, 200000) | R | a request can widen |
| Auto-approve level | request (may lower) vs agent `approvals.autoApprove` | N | refused if raised |
| Tools enabled, permissions, routing | request narrows the agent | N | `wait.suspend`: request can only turn off; a type can turn on |
| Memory visibility, recall sources | type, then tenant narrows; session cannot set | permission | unset = narrowest |
| History, title, memory.enabled, turnSummary, compaction | session > tenant > type (tenant "Default" kind) | R | the kind must allow the group |
| Queue limits | session > tenant > type > 20 / 1 day | R | tenant can widen |
| Retention, feedback | type only | - | tenant cannot set retention |
| Harness | type `runtime.harness` > `AgentSpec.harness` > `AgentParts.harness` > internal | R | `Spec.ts:281` comment says otherwise |
| Storage url | plugin row > `AGENT_HARNESS_STORAGE_URL` > `libsql:./data/agent.db` | R | the plugin always passes its url |
| Model catalogue file | plugin `path` > `AGENT_HARNESS_MODELS` > `./config/models.yaml` > copy beside source | R | (M3 changes the files) |
| Ollama URL / context | plugin option > `OLLAMA_*` env > literal | R | |

## 9. Size and risk

Estimates (sizing by files touched and call sites seen, not by trial).

| Package | Change | Size | Risk |
|---|---|---|---|
| Delete dead keys and `inject` | 16 keys, schema + seed + tests | S (1-2 days) | low in repo; **unknown host readers** (open question 1); DB rows keep old keys: `SessionConfigSchema` is strict, so removal needs a read-tolerant migration or a one-off rewrite of stored layers |
| One defaults file | 5 duplicated defaults + literals | S | low; `keepRecentBatches` 2 vs 3 is a behaviour change to pick |
| Tenant kinds (unknown = type-only) + tenant version on turn | `SettingsLadder.ts`, `TurnRunner.ts`, event schema, tests | S-M | medium: tightens writes tenants may already have stored; need a report of stored layers that would now be refused |
| `budget` narrow-only | `Turn.ts`, tests | S | medium: callers that raise a budget per request break |
| Embedding role (one source) | plugin Memory, `Support.ts`, `Spec.ts`, config model files, host drain wiring | M | medium-high: touches the live search path; needs a boot-time consistency check before removing homes |
| Relevance floors into card | `RelevanceFloors`, `SessionMemory`, catalogue | S-M | depends on M3; keep the table as fallback |
| Prompts one source | `Agent`, `Operations`, `Around`, `SessionMemoryResolution`, plugin Host | M | medium: a type that relies on `operations.<op>.prompt` in DB changes |
| Descriptor table + `explain`/`doctor` | new module, `describe()` extended, kernel `settings` registry, snapshot origin | M-L (1-2 weeks) | low: additive; the accessor migration is the long part |
| Zod on all plugin options, storage options in file | 10 plugins | S | low; stricter files can reject today's `plugins.yaml` |
| Config dir env + file consolidation | `Models.ts`, `Defaults.ts`, `Storage.ts`, plugins | M | **collides with the `model-config` worktree** (M3 deletes `models.yaml`, `modelsFilePath`, `loadModelCatalogue`): sequence after M3 |

Ordering that avoids rework: (1) deletes and defaults (independent of M3); (2) tenant/budget safety; (3) wait for M3, then roles and
floors in the new files; (4) descriptor table and `explain` last, because it should describe the settled set.

## 10. Open questions

1. Does the host application (outside this repo; `apex` was named in the environment) read `codeSandbox.*`, `runtime.runtime`,
   `prompt.inputs` or the prompt pin? Dead here may be live there; ask before deleting.
2. Is `budget` meant to be widenable per request? The code allows it; the comments say narrowing.
3. Is the tenant layer meant to be able to widen "Default" keys (`queue.*`, all `agent.*`)? The doc says tenant narrowing only; the code
   enforces that for 15 of 54 keys.
4. Should a session type name a model *role* (`operations`, `judge`) or an address? Roles keep addresses in files (L2), but remove a
   tenant's ability to pick a cheaper or different model.
5. Who runs `drainEmbeddings`/`drainMemoryEmbedding`, and from what config? No code in this repo does; the embedding role needs a home
   there too.
6. `chat` still seeds `memory.inject: true`: do production DBs hold it, and may a migration rewrite stored layers (versions are append-only)?
7. Which wins, `runtime.harness` (code) or `AgentSpec.harness` (comment)? Pick one and fix the other.
8. `config/plugins.yaml` stores `libsql:./data/harness.db`; the library default is `agent.db`. Which file do existing deployments use?
9. Should file settings be hot-reloaded into the ladder (prompts and catalogue are; plugin options remount)? `explain` must say "live" or "boot".
10. The `model-config` worktree (`a1259f9`) and `integrate/m3`: confirm their timing before touching `Defaults.ts`, `Models.ts`, `plugins.yaml`.
