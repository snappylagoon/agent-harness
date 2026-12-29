# Configuration

A value comes from one of five layers. A higher layer that sets it wins; a layer that leaves it out inherits the one below.

| # | Layer | Where it is written | Who changes it | When it is read |
|---|---|---|---|---|
| 1 | **Code default** | `*_DEFAULTS` tables and constants in the source (`AI_*_DEFAULTS`, `RECALL_DEFAULTS`, `RESOLVE_DEFAULTS`, `DEFAULT_QUEUE_*`, `agent/default/Defaults.ts`); the host's own options (`createHost({ embedding, agent, ... })`) and the agent definition | a developer, in code | at each use |
| 2 | **Deployment files** | the plugins file (`config/plugins.*.yaml`: one row per plugin, its `options`), `config/prompts/op_*.md`, the model files (`config/model_labs.yaml`, `config/model_providers.yaml`) | the deployment, in git; the user layer (`models.user.yaml`, `AGENT_HARNESS_MODELS_USER`) is the person's own, laid over the model files and written by `model_catalogue.apply` or the agent's `model_edit` (docs/MODELS.md) | plugin options at boot (a row remounts when its file changes); prompts and the catalogue live, with `kernel.watch()` |
| 3 | **Session-type settings** | the database: `SessionConfig` of the latest version of a session type (`updateSessionTypeSettings`); `chat`, `evaluation` and `operation` are seeded from `sessions/Seed.ts` when the host opens | an operator, through the settings service; every change is a new version | at each turn (the turn records its `typeSettingsVersion`) |
| 3b | **Agent layer** (only for a session bound to an agent) | the snapshot of the session's active binding (`session_agents`, docs/AGENTS.md): `model`, `reasoning`, `limits`, `approvals.autoApprove`, `tools.enabled` | whoever binds the session; it narrows only | at each turn (the turn records `agent_revision`) |
| 4 | **Session settings** | the database: the `SessionConfig` of the latest version of a session's own layer (`updateSessionSettings`, table `session_settings`), laid over its type's | whoever may change the session (`sessions.update`'s right); a key that makes it more permissive than its type needs an operator; every change is a new version | at each turn (the turn records its `sessionSettingsVersion`) |
| 5 | **Per-call narrowing** | the `settings` of `generate` / `startTurn`, an `AiAgentConfig` | the caller of one turn | for that turn only |

The shipped desktop model is `deepseek:deepseek-flash`; the other enabled choices are `deepseek:deepseek-v4-pro` and `openrouter:openai/gpt-6-luna`. The provider rows resolve `secret:env:DEEPSEEK_API_KEY` and `secret:env:OPENROUTER_API_KEY` through the secrets seam, or the sidecar process environment. On Windows, User environment changes do not update a process that is already running: restart the desktop from a refreshed environment after setting the keys. Do not copy Pi command resolvers or key values into YAML. See [models](MODELS.md) and [verification](specs/reports/DEEPSEEK_OPENROUTER_DEFAULTS.md).

The existing operation chain inherits the selected chat model. Embedding defaults to `none`, so word search remains available while semantic/hybrid search requires an explicitly configured embedding provider. No default operation requires AWS credentials.

Rules that cut across the layers:

- **Where a layer can say something.** Layer 2 sets plugin options, prompts and models; it does not set session settings.
  Layer 3 sets the session settings (`operations`, `limits`, `queue`, `feedback`, `instructions`) and the loop's own settings under `agent.*`; layer 4 sets the same keys for one session.
  Layer 5 can set only `agent.*` keys.
- **A call narrows, never widens.** The loop refuses a call that raises `budget`, `approvals.autoApprove`, `routing.mode` or `tools.enabled`
  over what the layers below allow, and a session's `limits.maxOutputTokens` caps each call's output.
- **Limits: the type sets them, a call only lowers them.** `agent.budget` (`maxSteps`, `maxTotalTokens`, `maxSeconds`, `maxCostUsd`,
  `maxOperationTokens`) of a session type is laid over the agent's own limits (the code default: **none, every limit is unlimited**), so a type can
  set a limit or go back to unlimited with `null`. Risk: a stuck agent now loops until a person presses Stop; the Stop button and the per-session limits (Settings > Sessions > Limits, shown as "Unlimited" until set) are the controls. A call's `settings.budget` is then narrowed
  against that: the smaller of the two, and a call's `null` changes nothing. The seeded `chat` type has **no step limit** (`maxSteps: null`);
  `evaluation` and `operation` have no step limit either. A host given its own `agents` source (`StaticAgentSource`) builds the agent
  itself: its agent's limits stay a ceiling the type cannot raise (the host's `agent` option and the `SessionAgentSource` apply the type's).
- **Seeded types follow the seed, never over an edit.** `seedSessionTypes` (run when the host opens) gives a type its seed settings as a new
  version only when the stored latest version is exactly one an earlier seed wrote (`SessionTypeDefinition.supersedes`, `sessions/Seed.ts`); a type
  someone changed is reported as drifted and left alone. So a database that holds the old `chat` seed gets the no-limit version on the next start
  (version N+1, the old one kept), and one whose chat settings were edited keeps them: set `agent.budget.maxSteps` to `null` there in Settings > Sessions.
- **Settings the desktop app writes** (Settings > Sessions, in the Automations and Memory sections of a type's layer, and the same sections of a
  session's own settings): `operations.title.enabled` (the model titles a session after its first turn; a title a person set is never replaced; the
  `chat` type is seeded with it on, a layer that says nothing leaves it off) and `operations.memory.options.labels.mode` (`off`, `existing` or `create`,
  default `create`: what the model may do with the labels of its facts, and what a person's write may use; the label registry,
  [MEMORY.md](MEMORY.md)). The earlier `graph.memory.tags` is gone (the product has no users, so nothing migrates it); `config.explain` answers the new keys. The host's own agent (`agent: { model }`) runs the
  session graph of the type's runtime, so these settings take effect there too.
- **Sparse and field by field.** A layer sets only what it names; `null` is "left out", so a layer never clears a value by naming it.
- **A session inherits its type's settings and may override them (layer 4).** Both layers are one shape: the sparse `SessionConfig` (`SettingsLayer` in `sessions/records/Settings.ts`: `harness`, `agent`, `graph`, `instructions`, `limits`, `feedback`, `queue`, `files`, `assignment`). A type's layer adds only its `runtime` (which session graph and harness its sessions run); a session's layer is the base alone, so a session cannot change the session graph, which decides how its history was made. A session **may** set `harness` (a name in the harness registry, for example `claude_code`): the harness a turn runs on is the session's, then the type's `runtime.harness`, then the agent definition's, then `internal` (`effectiveRuntime`, `SessionAgentSource.agentFor`). It may change at any time, with or without turns: a harness keeps its own CLI session id, and a resume option is only taken up for the same cwd and harness. A name this deployment lacks is refused on write (`unknown_harness`, also on restore and on a branch copy); a name that is gone later fails the turn with `no harness '<name>'`, never a fallback. A type's own layer does not carry `harness` (`type_harness_in_runtime`: use `runtime.harness`). It is not a widening of tool access, so any caller who may change the session may set it; a harness that runs our tools still uses the approver rules. `diffConfigs` shows it as `/harness`. Test: `tests/sessions/SessionHarness.test.ts`. A turn runs with `effectiveSessionConfig` = the type's latest layer with the session's latest layer laid over it, field by field (`sessionConfigOverriddenBy`), then the call's settings narrowed against that. **Absent inherits; `null` is a value where the schema allows it** (`agent.budget.maxSteps: null` is no limit, and a session may set it to switch off a limit its type sets). A key is reset by leaving it out of a `replace` write or by naming it in `unset` (`sessions.settings.update`, `agent.budget.maxSteps`; a group resets all it holds); `replace` with nothing else resets the whole layer. A session's budget is laid over the agent exactly as a type's is (`withTypeLimits`), so a session may raise or remove `agent.budget.maxSteps` while its type limits it. A write is a new version, with `expectedVersion` as for a type (`settings_version_conflict`). Other sessions of the type are not affected. A branch into a new session (`sessions.branch_from_message`) copies the source's layer as the new session's version 1; `regenerate` and `edit` stay in the same session and keep its layer.

- **A settings version can be put back (restore) and two versions compared (diff).** The versions of a type's layer and of a session's own layer are listed newest first (`listSessionTypeSettingsVersions`, `listSessionSettingsVersions`), and `getSessionSettings` takes an optional `version` (`settings_version_not_found` when there is none; 0 is the empty layer in a diff). `restoreSessionTypeSettings` and `restoreSessionSettings` are thin wrappers over the update path: they write a **new** version (the old one is never touched or moved) whose content is the old version's (a type's `runtime` too), as a `replace` write, so **every guard of an update runs again**: the right to configure types (`type_settings_forbidden`), the schema (a key the schema no longer accepts is refused and nothing is written), the type's session graph and harness (`session_graph_required`, `graph_setting_not_allowed`, `unknown_harness`), `session_graph_fixed` when a type with sessions would change its graph, the widening guard for a session (`session_settings_forbidden` unless the caller is an operator), a stale `expectedVersion` (`settings_version_conflict`) and the model-switch hooks. Putting back the content the latest version already has writes nothing (`changed: false`). `config_change` then carries `restored_from`, the number of the version put back: it is set only by a restore, never inferred from the content, and is `null` on a plain update. `diffSessionTypeSettings` and `diffSessionSettings` return the common diff shape of version history (`identical`, `changes[{path, op, before, after}]`, `text`) over the layer flattened to dotted keys (`/agent.budget.maxSteps`) and, for a type, `runtime.graph` and `runtime.harness` (`diffConfigs` in `sessions/SettingsLadder.ts`); `from` defaults to the version before `to`, and `to` to the latest. Tests: `tests/sessions/SettingsVersions.test.ts`.
- **A session may not widen what its type allows, unless the caller is an operator.** The loop refuses a *call* that widens the settings it runs with, and the settings it runs with are the agent's own with the **permissions of the session's settings laid over them** (`withLayerPermissions`, `sessions/Runtime.ts`, used by the host's agent source too): the mode and the `allow` rules are the layer's when it sets them, and the `deny`, `ask` and `denyCommands` of the agent and of the layer are both kept. So a session an operator set to `bypass_permissions` really runs without asking, and a call (`turns.start` settings) can still only go stricter than that. Before this the agent's own mode was a ceiling no session could leave, and a wider choice failed the turn with `permissions_not_allowed`; the session layer sits between the type and the call, so without a rule a person who may rename a session could undo the type's narrowing. The rule (`widenings`, `sessions/SettingsGuard.ts`): a write that makes the session more permissive than its type is refused `session_settings_forbidden` (403) unless the caller holds the right to write a type's own layer (`canConfigureTypes`; the `config:admin` operator). More permissive means: `agent.permissions` (a looser mode, an `allow` the type does not have, autonomous), `agent.approvals.autoApprove` (a higher level), `agent.tools.enabled` (a tool the type does not enable), `agent.routing.mode`, a number of `limits` above the type's, `operations.memory.options.visibility` and `operations.memory.operations.recall.options.sources` wider than the type's, a tool or a budget that an operation's settings raise above the session's own, and `operations.memory.options.labels.mode` allowing more than the type's (`off`, then `existing`, then `create`) (an absent key in the type is the agent's own, read as the strictest). Narrowing is always allowed. Free for whoever may change the session: `agent.budget` (steps, seconds, tokens, cost), the model and its knobs, `agent.wait`, `operations.title`, the other operation settings (summaries, catalogue, the rest of memory), queue and feedback. `files` only ever narrows, as for a call (a larger value reads as the type's). Only a *write* is checked: a type that later narrows does not rewrite its sessions' layers, and `sessions.settings.get` shows what a layer holds (`can_widen` says whether the caller is an operator).
- **A bound agent has a layer of its own, between the type's and the session's** (code default < type < **agent** < session < call). `effectiveSessionConfig(type, session, agentLayer)` lays the agent's sparse settings (from `agentLayerOf`: the agent's `model`, `reasoning`, `limits` as `agent.budget`, `approvals.autoApprove`, `tools.enabled`) over the type's, then the session's own over both. An agent only **narrows**: bind refuses one wider than the type (`session_settings_forbidden`, `agentLayerWidenings` in `SettingsGuard.ts`, for an operator too), and a turn leaves out any key a type that narrowed later would now refuse (`narrowedAgentLayer`). The agent's instructions, skills and MCP servers are not settings: they are the overlay of `boundAgentSource`. `sessions.settings.get` and `config.explain` show a value from this layer as `agent`; `inherited` (what a reset gives) includes it. With no binding the layer is empty and nothing changes.
- **Subagent cap and reference folders.** `limits.maxRunningSubagents` (wire `max_running_subagents`, a positive integer, legacy field `maxRunningDelegates`) defaults to the live tree limit unless the process overrides it. Explicit session settings win. Above the chat limit, child turns wait FIFO with an additional allowance of 20 jobs. Tree admission includes pending children. At 128 live children per tree by default, `delegate_tree_full` refuses further creation. Detached starts have a separate FIFO limit of 8. Configure these with `createHost({ limits: { maxLiveSubagentsPerTree, maxConcurrentStarts } })`. A stress plugin can use `raiseHostLimits({ runningSubagents: 3, modelStreams: 4 })` for the previous fixed limits. Calling it without arguments restores defaults.
- **Model admission.** The process allows 16 model calls across sessions. Each model address prefix before the first `:` starts with four places. Unqualified models share a pool. While calls wait, a healthy 100 ms sample adds one place. Two consecutive samples over 50 ms late halve capacity with a one-second recovery period. Throttling pauses new calls for the reported retry delay (at least 100 ms, one second for a terminal throttle) and reduces the window. Active calls finish normally. A positive `setMaxModelStreams` override selects fixed global admission.
- **Session limit permissions and references.** A session may lower the subagent cap, and raising it above its type's is a widening only an operator may write (`session_settings_forbidden`). `references.paths` (a list of absolute paths, default none) is a layer 4 group: folders the session may read, never write, with the file tools and the `bash` `workdir`; child sessions get them copied in. Whoever may write the session's settings may set it; the global "Folders you add" list is separate and unchanged (docs/PROJECTS.md).
- **Compatibility.** Saved `delegation.review` settings and `max_running_delegates` limits remain readable through the compatibility layer. New configuration uses `assignment.review` and `max_running_subagents`; restoring an older version must preserve its effective review mode and cap. The stress provider option is `limits.runningSubagents` (the wide mock profile sets it to 64).
- **Review of a finished task.** `assignment.review` (`off` or `reviewer`, default `off`) says who reviews a task a subagent has finished: `off` leaves it in `in_review` for a person (today's behaviour, so the default); `reviewer` makes the reviewer agent run on it (step s4 of docs/specs/2026-12-17-orchestrator-delegation-review-plan.md; the default flips after the benchmark). It is a layer 3 and 4 group, free for whoever may write the layer (no widening), read by `delegationReviewOf` (`sessions/SettingsLadder.ts`); `config.explain("assignment.review")` shows the layers and the default. The app has a switch for it in Settings > Sessions (Automations). Tests: `tests/sessions/DelegationReview.test.ts`.
- **Browser access profile.** `agent.browser.profile` names a browser access profile (docs/BROWSER_PROFILES.md) in the settings of a session type or of a session; an agent file sets it as `browser_profile`. The ladder keeps the winning name, but the host applies the profile each layer names, all together (deny wins, allow lists intersect), so a layer never widens another's. A name with no profile is `missing` and adds nothing.
- **Computer profile.** `agent.computer.profile` names a computer profile (docs/COMPUTER.md, "Application profiles (c7)") in the agent layer only; an agent file sets it as `computer_profile`. It narrows which window `computer_attach` accepts. A name with no profile is `missing` and adds nothing.
- **Shell rules from an agent file.** An agent definition (docs/AGENTS.md) may carry `deny_commands` (a list of globs) and `shell_profile` (`default` or `read_only`); they reach the permission settings as `permissions.denyCommands` and `permissions.shellProfile` (`AiShellProfile`). Rules only add up across layers (a project or session adds, never removes), and a request may set `read_only`, never clear it. `read_only` refuses, in every mode and with no ask, a shell command that is not safe; it is a guardrail, not a guarantee (docs/AGENTS.md).
- **Where the agent's own settings sit.** The agent definition (the host's `agent`, or what the `agents` source returns) is part of layer 1;
  layer 3 is merged over it, then layer 4, then layer 5.
- **Prompts.** An operation's prompt is the first of: the operation's `prompt` setting (`operations.<aspect>.prompt`, or `operations.<aspect>.operations.<operation>.prompt`; layer 3 or 4),
  the `prompts` registry (a file `config/prompts/op_<aspect>_<operation>.md`, which wins over an inline `prompts` row of the same plugin), the built-in text.
  `withSourcePrompt` (`agent/prompts/Source.ts`) is the one place this is decided. In the app: Settings > Sessions > Operations, the prompt rows of an aspect's card (Edit for this type writes the setting, Edit global writes the file).
- **File limits only narrow.** `files.maxBytes` (default 33554432), `files.maxPerSession` (20), `files.ingest` (true; false skips reading attached documents into searchable text units, docs/FILES.md) and `files.allowedTypes` (media types or prefixes such as `image/*`;
  default every type): a session type may narrow what the code default allows, a call may narrow what the type allows, and a layer that asks for more
  is read as the layer below (`filesPolicy`). `host.explain("files.max_bytes")` (or `files.maxBytes`) shows the layers; a wider value is listed and not applied.
  The store itself is the `files` seam: the host option `files` (an `IFileStore`, or `{ kind: local | s3 | memory, ... }`) or a `plugin-seams/Files` row, never both.
  An `s3` row may hold secret references in `accessKeyId` and `secretAccessKey`, or name environment variables for its credentials (`accessKeyIdEnv`, `secretAccessKeyEnv`: aliases of `secret:env:NAME`), so no secret is in the file (docs/SECRETS.md).
  Who is calling is the `auth` seam: the host option `auth` (an `IAuth`, or `{ database?, static?, launch?, pepperRef?, lockout? }`) or a `plugin-auth/Auth` row, never both (docs/AUTH.md). The pepper of the token hashes is a reference (`pepperRef`, default `secret:env:AGENT_HARNESS_TOKEN_PEPPER`), never a value in the file, and a static row holds a hash, never a token.
  The extractors that read documents are the `extractors` seam: the host option `extractors` (`true`, or a `FileExtractors`) or a `plugin-seams/Extractors` row (`{ defaults: true, limits }`), never both (docs/EXTRACTION.md).
- **The embedding model has one home**: the `embedding` seam. Set it with the host option `embedding` or a `plugin-seams/Embedding` row, never both
  (the host refuses). Tools, recall, the journal's queue and the drain all read the seam. That is the **default**: a person can change it at run time
  (Settings, Embeddings; `embedding.set`, scope `config:admin`) and the host keeps the choice in `embedding-choice.json` beside the plugin overrides
  file (the data folder). At start the kept choice lies over the plugins file or the host option, and `config.doctor` and `config.explain` show the
  model in force. The shipped file is never edited. See "Choosing the embedding model" in docs/MEMORY.md.

## Operations: the model calls around the conversation

Every model call that is not the turn's own is an **operation**, named `<aspect>.<operation>` in snake_case. There are twelve, in seven aspects, and one
table in `packages/core/src/operations/Names.ts` (`OPERATIONS`, with `ASPECTS`, `OperationId`, `operationPromptId`, `isOperationId`) is the only place
that spells them; every other file imports it.

| Aspect | Operation id | Prompt id | Endpoints it may use | On by default | Text defaults (`*_DEFAULTS` values) |
|---|---|---|---|---|---|
| `title` | `title.generate` | `op_title_generate` | chat, extraction | no | `maxOutputTokens` 512 |
| `memory` | `memory.extract` | `op_memory_extract` | chat, extraction | no | `maxOutputTokens` 2048 |
| | `memory.recall` | `op_memory_recall` | rerank, embedding, decision, chat | no | `maxOutputTokens` 512, `temperature` 0.1 |
| | `memory.resolve` | `op_memory_resolve` | decision, chat | yes | `maxOutputTokens` 512, `temperature` 0.1 |
| `decisions` | `decisions.decide` | `op_decisions_decide` | decision, chat | yes | `maxOutputTokens` 512, `temperature` 0.1 |
| | `decisions.classify` | `op_decisions_classify` | decision, chat | yes | `maxOutputTokens` 512, `temperature` 0.1 |
| `permission` | `permission.check` | `op_decide` (named by the table: the same prompt as `decisions.decide`) | decision, chat | yes (it runs only under `auto` approvals) | `maxOutputTokens` 512, `temperature` 0.1 |
| `summaries` | `summaries.session` | `op_summaries_session` (and `op_summaries_session_update`, the update rule) | chat | no | none: the output cap follows the summary's budget |
| `compaction` | `compaction.context` | `op_summaries_session` | chat | no | none: the output cap follows `block_max_tokens` |
| `summaries` | `summaries.turn` | `op_summaries_turn` | chat | yes (it runs only at compaction) | none |
| | `summaries.commit` | `op_summaries_commit` | chat | yes | `maxOutputTokens` 512, `temperature` 0.1 |
| `catalogue` | `catalogue.select` | `op_catalogue_select` | rerank, decision, chat | yes | `maxOutputTokens` 512, `temperature` 0.1; option `skip_when_at_most` (0 = off) |

**The kinds table is the home of the endpoint ids.** An executor's `endpoint` is the id of a row of `KINDS` in `packages/core/src/ai/Kinds.ts` (the table of model-call kinds
served under `/api/v1/ai`): `chat`, `decision`, `extraction`, `embedding`, `rerank`. `ENDPOINT_KINDS`, `ENDPOINT_KIND_LIST` and `IMPLEMENTED_ENDPOINTS` of `Names.ts` read their values
from it (`IMPLEMENTED_ENDPOINTS` are the rows that are implemented and that an executor serves; `embedding` is declared but not wired). The model-card output kinds
(`text`, `image`, `audio`, `video`, `embeddings`, `decisions`, `rerank`, the `AiOutputModality` of the model catalogue files) are the distinct `settings_kind` of the rows, so a catalogue file
keeps its spellings. Settings stored with the old endpoint values (`systemone`, `extractions`, `embeddings`) are no longer read: write `decision`, `extraction`, `embedding`.

Option defaults in the table: `memory` `kinds` (fact, preference, decision, procedure), `visibility` session, `labels.mode` create; `memory.recall` `judge` true, `sources` session,
`candidates` 20, `max_items` 8, `max_tokens` 1500; `memory.resolve` `same_above` 0.96, `ask_above` 0.5, `candidates` 5; `compaction.context` `enabled` on, `replay_history` false (same-harness replay is off; a required harness-switch handoff still warms the new native session), `trigger_mode` window (or `every_tokens`, which needs `trigger_tokens`), `trigger_ratio` 0.95 (0.3 to 0.95), `recent_tokens` 8000, `long_turn_tokens` 8000, `block_max_tokens` 4000, `over_ratio` 0.7,
`keep_recent_turns` 2, `keep_recent_batches` 3, `apply_checkpoints` `on_threshold` (or `on_cadence`: bind a ready checkpoint at turn start after at least 6 more turns, one cold turn per step). Set `summarize_over_tokens` to apply an additional fixed cap to summarized chat history. `catalogue.select` defaults are `recent` 6, `recent_chars` 500, `skip_when_at_most` 0 (off; a number N above 0 makes no model call when at most N tools plus on-demand skills are unloaded: all are loaded or shown, and the `catalog_selected` record carries `skipped: few_entries`; a pick that ran records its duration in `durationMs`), `max_picks` 5 (the most a reranker loads in a turn; a rerank entry's own `max_picks` wins).

The default chain is one `chat` entry, on the session's
model. `memory.resolve` used to be configured in the embedding plugin row (`embedding.judge`); its home is now here. The permission check keeps its behaviour:
it only ever answers allow or ask, and an error, a timeout, an abstention, an unknown label, a confidence below the entry's floor (a decision model must also reach 0.97) or a spent allowance for the LLM leg asks the person: the run is reported as `operation.failed` with status `escalated` (a spent allowance is `operation.skipped`). A `shadow` entry never decides. The earlier verdicts on the same tool and input shape on the record are told to the call, bounded.

**Executor entries by endpoint.** An entry of `executors` is one of five shapes, told apart by `endpoint`; an aspect or operation may name only the endpoints the table allows. A wrong field, a threshold outside 0 to 1, `high` not above `low`, or `max_age_days` without `calibrated_at` is refused when the settings are read.

| `endpoint` | Fields besides `endpoint`, `model` (required but for `chat`, which defaults to `inherit`) and `provider` | Notes |
|---|---|---|
| `chat` | `request` (the text knobs), `min_confidence`, `shadow` | the LLM leg: its answer needs no confidence |
| `decision` | `request.question` (`noul`, `choice` or `score`: the kind of question; default the operation's own), `request.json_mode` (`auto`, `structured` or `plain`; default `auto`: the model card decides), `calibration`, `min_confidence`, `shadow` | a decision model; no default floor, but an answer with no confidence never decides |
| `rerank` | `high`, `low` (0 to 1, `high` above `low`; required), `max_picks` (cap of picks per run), `precision_target` (0 to 1, the precision the thresholds were chosen for), `calibration`, `min_confidence`, `shadow` | a candidate at or above `high` is picked, at or below `low` dropped, between is uncertain and goes on to the next entry |
| `embedding` | `min_confidence`, `shadow` | declared; the operations that use them come later |
| `extraction` | `min_confidence`, `shadow` | a text-field and a list-field extraction: `title.generate` reads one `text` field, `memory.extract` one `list` of statements (`extractionExecutor`, [operations/Extractions.ts](../packages/agent/src/operations/Extractions.ts)); an incomplete or invalid answer hands over to the next entry |

`calibration` is `{ id, expires_at? , calibrated_at?, max_age_days? }` (ISO 8601 dates): the id is recorded on each attempt, and past `expires_at` (or `calibrated_at` plus `max_age_days`) the entry is not called and its attempt is `stale_calibration`. `shadow: true` runs the entry beside the live chain, recorded and never used, under at most 5 seconds. Example, a decision model in front of the LLM for the permission check:

```yaml
operations:
  permission:
    executors:
      - { endpoint: decision, model: decider:one, min_confidence: 0.97, calibration: { id: cal-2026-12, expires_at: "2027-03-01T00:00:00Z" } }
      - { endpoint: chat }
  catalogue:
    executors:
      - { endpoint: rerank, model: ranker:one, high: 0.8, low: 0.2, max_picks: 5, min_confidence: 0.9 }
      - { endpoint: chat }
```

One shape holds them all, per aspect, under the top-level `operations` of a session type's or a session's layer (the agent's own `operations` and the
`graph.title`, `graph.memory` switches, `graph.turnSummary`, `graph.catalogCheck`, `graph.compaction` and `graph.history` keys are removed):

```yaml
operations:
  model: anthropic/claude-haiku-5-5     # the model of every operation that names none (else the agent's own)
  title:
    enabled: true                       # the same switch on every aspect
    executors:                          # ordered chain; one { endpoint: chat, model: inherit } by default
      - { endpoint: chat, model: inherit }
    prompt: { guidance: "..." }         # text replacement or guidance, checked against the operation's parameters
    budget: { max_tokens: 4000 }        # the side-call allowance (the agent's maxOperationTokens)
    options: { guidance: "a coding chat" }          # typed per aspect, no free record: an unknown key is refused
  memory:
    enabled: true
    options: { kinds: [fact, preference], max_items: 8, visibility: session, timing: after_turn, labels: { mode: create } }
    operations:                         # a per-operation override of the same shape
      recall:  { enabled: true, options: { sources: session, candidates: 20, min_relevance: 0.3, max_items: 8, max_tokens: 1500, judge: true } }
      resolve: { options: { same_above: 0.96, ask_above: 0.5, candidates: 5 } }
  summaries:
    enabled: true                       # the summary call that the loop still makes for compaction
  compaction:                           # old fields under summaries are still read
    enabled: true
    options: { trigger_mode: every_tokens, trigger_tokens: 60000 }
  catalogue:
    enabled: true                       # false leaves loading to the model
    options: { recent: 6, recent_chars: 500, max_picks: 5, skip_when_at_most: 0 }
```

`operations.memory.options.timing` sets when fact extraction runs (after every turn: docs/MEMORY.md). Turn summaries run only when history does not fit: at compaction, or before history is sent to an external harness. `after_turn` (the default): once the turn reaches `final_answer` and is saved, the host runs the enabled post-turn operations in parallel with no database unit held during the model calls, so the turn completes at the answer and its duration stops there. A failure never fails the turn. Deleting the session or stopping the host abandons the job silently. A new turn does not wait for it. `in_turn`: runs inside the turn graph before the turn ends, and the turn waits for it. Automatic session title generation (`title.generate`) likewise runs in parallel with turn generation (`SessionTitleJob`, after `FirstTitle` sets the 0 ms first-sentence stand-in) without holding a database unit or delaying turn completion. The state table of the post-turn job is in docs/MEMORY.md.

Three more names of the turn-latency work: the profile key `operation_models` (operation id to model address; docs/MODELS.md) reaches the engine in the environment variable `AGENT_HARNESS_OPERATION_MODELS` (a JSON map) and the host option `operationModels`; the skill field `hidden_when_tools_loaded` (a list of tool names; `config/skills/README.md`) leaves a skill out of the on-demand listing while all those tools are loaded; and `grep` and `glob` drop foreign argument names with an `ignored input:` notice (docs/PLUGINS.md). The shell options (`shell`, `AGENT_HARNESS_SHELL`) are in the `tools-builtin` row below.

An aspect's `options` also reach its operations unless the table marks them as their own (`memory.recall` and `memory.resolve` take only
`operations.memory.operations.<operation>.options`; `summaries.turn` takes `options.timing`; `summaries.commit` has none). `maxOperationTokens` of the agent's limits still caps the side calls.

`operationRetention` (host setting of the sessions environment, `SessionEnv.operationRetention`) is the number of days an operation attempt keeps its `features` (the redacted input kept for replay); the default is 30 and `0` stores none. Old features are set to null by `purgeOperationFeatures`; the attempt rows stay.

#### Older compaction settings

Settings stored with the older names still load (`compactionFromLegacy`, applied to every layer when it is parsed):

| Stored | Read also as |
|---|---|
| `summaries.operations.session.enabled: false`, or `summaries.enabled: false` | `compaction.enabled: false` |
| `summaries.operations.session.enabled: true` | `compaction.enabled: true` |
| `executors` or `prompt` on `summaries.operations.session`, else on `summaries` | the same field on `compaction.operations.context` |
| `summarize_over_tokens: N` | `trigger_mode: every_tokens`, `trigger_tokens: N` |

A value already set under `compaction` in the same layer wins. A higher layer still overrides a lower one. The old values are copied, not removed, because the loop still reads
them. For the same reason, a copied model or prompt comes back if you reset it under `compaction` while the old value is stored. `N` is not copied when it is not over
`recent_tokens` plus `block_max_tokens` of the same options. The names `keep_recent_turns`, `keep_recent_batches`, `apply_checkpoints`, `prune_tool_outputs`,
`strategy`, `every_turns`, `every_messages` and `every_tokens` (the checkpoint option) are still accepted.

The `chat` seed no longer sets `keep_recent_turns` (2 is the default). The `evaluation` seed sets `trigger_mode: every_tokens` with `trigger_tokens: 32000`, and keeps
`strategy: window` with `window_tokens: 32000`, which the loop reads today. A stored type that still holds an earlier seed is updated when the host opens.

`enabled` means the same on every aspect (it replaces `graph.title.enabled`, `graph.memory.enabled`, `graph.turnSummary.enabled`, `graph.catalogCheck`,
`graph.compaction.enabled` and `graph.history.strategy`). `options` is validated per aspect by Zod. The agent reads the effective merged settings of one
operation with `operationSettings(settings, id)` (`packages/agent/src/records/Settings.ts`; the schema is `OperationsSettingsSchema`).

## Version history: retention and the settings kinds

Two names set how much history the file-backed documents (agents, prompts, skills, MCP servers) keep: `versions.keep` (default 100: the newest versions kept per key) and `versions.max_age_days` (default 90: anything younger stays). The latest version and a version a surviving one `restored_from` are never pruned. The names are `VERSION_CONFIG_KEYS` and the defaults `VERSION_RETENTION` in `@agent-harness/core`; the history service takes them as its `retention` option, and the host does not read the two keys from the settings yet, so it runs with the defaults. The settings of a session type and of a session are not in that table: each has its own append-only table (`session_type_settings`, `session_settings`) and its own history (`versions`, `get` with `--version`, `diff`, `restore`; a restore appends a new version through the update path; no new table, no pruning). See [STORAGE.md](STORAGE.md#version-history-document_versions-and-document_blobs), [PROTOCOL.md](PROTOCOL.md#version-history) and [CLI.md](CLI.md).

## The queue's settings

`commands.enabled` (`["*"]`), `commands.disabled` (`[]`) and `commands.workspace` (false) are session settings (layers 3 and 4) that say which `/name` commands a session offers and whether it reads the commands of its working folder; a session may not enable what its type disabled unless the caller configures types (docs/COMMANDS.md, "Settings"). `createHost({ commands })`, `agha serve --commands <dir>` and `AGENT_HARNESS_COMMANDS_DIR` name the user's command folder, the `directory` of every `commands-directory` row that names none; it is also where `commands.save` writes (without it the write methods answer `commands_not_configured`).

`queue.maxDepth` (20), `queue.ttlSeconds` (a day), `queue.coalesce` (false: each queued message is its own turn, sent one at a time in queue order; true merges consecutive messages of one author into one turn) and `queue.editLeaseSeconds` (120) are session settings (layers 3 and 4). `editLeaseSeconds` is how long the edit lease of a queued message lasts without a renewal (`turns.queue.edit.begin` with the lease id renews it): while a lease lives the session's queue is held, so a short value bounds how long an abandoned edit can pause the queue. The one home is `SessionQueueSettingsSchema` (`packages/sessions/src/records/Settings.ts`).

`notes.enabled` (`["environment", "git"]`) is a session setting (layers 3 and 4) that names the optional sections of the `system_reminder` note the session gets (`environment`, `git`, `user`, `meter`); `user` and `meter` are never on unless named, and the folders and project sections are not controlled by it. The one home is `SessionNotesSettingsSchema` (`packages/sessions/src/records/Settings.ts`) and the default is `DEFAULT_NOTES_ENABLED` (`packages/host/src/NoteName.ts`). `environment` and `git` are built; `user` is built too and off unless named: it adds the `user` key with the person's `name` and `email`, which go to the model provider like any message. Both come from `git config user.name` and `user.email` in the session's folder, or from the session setting `notes.user` (`{ name?, email? }`, layers 3 and 4), where each field set wins over git config for that field; a line is left out when unknown and with neither there is no note. `git` turns on the git note: per repo, the branch, default branch, git user name, working-tree status (at most 20 lines) and the last 5 commits, told on the first turn and again only when a repo's branch or HEAD changes (docs/AGENT_SESSIONS.md). `meter` is built and off unless named (the default list is unchanged): it adds the `meter` key, one line such as `[meter] turn 7 | context 79k / 200k tokens (40%) | cost $0.42 | 12 min elapsed`, left out on turn one. The context size and cost are those of the previous model call, as `measureContext` reports them; an unknown window prints `context 79k tokens`, an unpriced cost prints `cost n/a` (never `$0`).

## The working folders of the built-in tools

The `tools-builtin` row (`@agent-harness/plugin-tools/Builtin`) takes `workspaces` (a folder, or `{ base }`: the base of the sessions' working folders, `<base>/<session id>`), `root` (one fixed folder for every session, instead), and `tools` (which built-in tools to serve; the default is `bash` alone: the file tools, `http_get` and `current_time` are served only when listed, `tools: [bash, file_read, grep]`). The shell `bash` runs is the platform's: bash on Linux and macOS; on Windows, Git Bash when it is installed (`<ProgramFiles>\Git\bin\bash.exe`, the same under `ProgramFiles(x86)`, or the Git install found through `git` on PATH; the WSL launcher `System32\bash.exe` is never used), then `pwsh`, `powershell.exe`, `cmd`. The row option `shell` (a value of `ShellKind`: `git_bash`, `pwsh`, `powershell`, `cmd`; any other value is an error that names the allowed ones) or the environment variable `AGENT_HARNESS_SHELL` (the same values; the option wins) asks for one; if it is not installed, the default order is used, the spec carries a `note` that says so and one warning goes to the console. The lookup is done once per process and checked again only when the found executable is gone (`resetShellCache` is for tests). Its folder is the session's working folder; the environment variables the commands do not get are listed in `SECRET_ENV_NAMES` (`packages/agent/src/tools/ShellRules.ts`). Without `workspaces` the environment variable `AGENT_HARNESS_WORKSPACES_DIR` is read, else `workspaces` in the working directory; `createHost({ workspaces })` and the API program's `--workspaces <dir>` fill the row's `workspaces` when it names neither it nor `root`. docs/PLUGINS.md, "The built-in tools and the working folder", has the rest.

## Terminals

| Key | Default | What |
|---|---|---|
| `terminals.enabled` (host option `terminals: { enabled }`) | off | The host runs terminals (`terminals.*`, a shell on a pty). Off: `terminals_not_configured` (503) and `meta.info` `features.terminals` false. The desktop sidecar turns it on (it is started with the launch token); `AGENT_HARNESS_TERMINALS=1` or `0` overrides that. It is part of `describe()` (`terminals`). Turn it on only for a host reachable by its operator alone: a terminal is a shell with the user's own rights. |
| `terminals.driver`, `terminals.probe`, `terminals.registry` | real | For tests: the pty driver, the machine the shell detection reads, and the registry's limits and timings. |

A terminal with no chat or project starts in the first workspace folder, else the workspaces base (docs/HOST.md, "Terminals (methods)").

## The projects base

A project (docs/PROJECTS.md) has a folder `<base>/<slug>` under one projects base. The base is, first that is set: the host's `projects` option (`createHost({ projects })`, the API program's `--projects <dir>`), the environment variable `AGENT_HARNESS_PROJECTS_DIR`, else `projects` in the working directory. It is resolved to an absolute path when the host is made, and a project's folder is made when the project is (`projects.create`, `projects.add`). A repo of a project is a folder that stays where it is: it is linked, and given to the file tools through the list of workspace folders when the host keeps one (`workspaceFolders`).

## Outbound webhooks

A webhook (docs/WEBHOOKS.md) is `https` to public addresses only. The host option `webhooks: { allowHttpLoopback: true }` (`createHost`; default false) also lets a subscription use `http://` to a loopback address (`127.0.0.1`, `::1`) for development and tests; every other private or reserved address stays refused. The signing secrets are kept in the encrypted secret store, so webhooks need the `secrets` option and a master key (docs/SECRETS_STORE.md).

## Asking the host

```ts
const why = await host.explain("operations.memory.operations.recall.options.max_items");
// { key, value: 8, layer: "code", origin: "default in the source", offered: [{ layer: "code", value: 8, applied: true }] }

await host.explain("agent.generation.text.temperature", { sessionType: "evaluation", call: { generation: { text: { temperature: 0.2 } } } });
// value 0.2, layer "call"; offered: type evaluation v1 = 0 (not applied), call = 0.2 (applied)

await host.explain("operations.title.prompt");   // the built-in and the config-folder prompt, and which won
await host.explain("embedding");                        // a host key: embedding, tenant, storage, worker
await host.explain("operations.memory.operations.recall.options.min_relevence"); // throws UnknownSettingError: did you mean '...min_relevance'?
```

`key` is a dotted path of `SessionConfig` (read from its schema, so a new setting is a key at once) or one of the host's own keys.
`scope.sessionType` (default `chat`) picks the type read for layer 3; `scope.sessionId` (with the `caller`, who must be able to view it) reads the session's own layer 4 and takes the session's type for layer 3 (`config.explain` has `session_id`). `sessions.settings.get` answers the whole picture for one session: its own layer and version, `effective` (every setting some layer or the code sets), `inherited` (the same without the session's layer: what a reset gives) and `sources` (the layer of each key: `session`, `type`, `file`, `code`). A key no layer sets has `layer: "unset"`: the code reads it as off or inherit.
Not shown: the agent definition's own values (layer 1, in code) and the values the models' files offer.

`host.doctor()` reports what the host is made of, with no network and no write: the seams and who provides each (a plugins row, `host option`, `default`),
required seams that are missing (`storage`), the embedding mode (none, or model and dimensions), the storage kind, the file store (kind or `none`) and its limits, the extractors and the files by ingestion state, the secrets seam, its schemes and every secret reference in the plugin rows (whether it resolves, never the value), the auth seam (the authenticators, whether the pepper is set, the tenant's tokens by status), the models without a price,
where each operation prompt comes from (config folder or built-in, and which session types carry a prompt setting of their own), and warnings
(for example the embedding loop switched off, no agent). From a terminal:

```
bun run doctor [plugins.yaml]                    # the report (default config/plugins.consumer.yaml)
bun run doctor -- --explain operations.compaction.options.keep_recent_turns --type chat
```

The CLI knows only the file; host options of your program (`agent`, `embedding`) are not in it, so it warns of no agent.
