Status: Investigation (inventory for a rename plan), 2026-12-26, on `dev` at 6ef4be3e8.

# "delegate" → "agent": inventory of every name and mention

The tool names the model sees already say `agent_` (`agent_list`, `agent_start`, `agent_message`,
`agent_session`, `agent_stop`, `agent_ask_parent`), while the domain underneath still says **delegate**
(`AiDelegate`, `delegate_result`, `DelegateState`, `sessions.delegates`, `delegate-talk`, …). This page lists
every place the word appears, grouped by layer, so the rename can be planned slice by slice. Counts are
`git grep -i delegat` over tracked files (case-insensitive; a file may match several words).

## Size at a glance

| Area | Files | Occurrences |
|---|---|---|
| `packages/` | 121 | 1169 |
| `apps/` | 51 | 393 |
| `scripts/` | 13 | 61 |
| `config/` | 16 | 39 |
| `tests/` | 156 | 1193 |
| `docs/` (pages, not `docs/specs`) | 29 | 333 |
| `docs/specs/` (plans, reports; history, keep as written) | 87 | 698 |
| **Total** | **458** | **3886** |

Most dense files in `packages/`: `agent/src/Delegates.ts` (108), `sessions/src/services/SessionSubAgents.ts` (62),
`sessions/src/DelegateTalkTools.ts` (37), `protocol/src/DelegateState.ts` (25), `host/src/Host.ts` (25),
`sessions/src/services/DelegateIssues.ts` (21). The sibling word **subagent / sub-agent / SubAgent** is also
in use for the same concept (see section I).

## A. External contract (wire names — a rename here is a breaking change)

| Kind | Today | Where |
|---|---|---|
| Protocol method | `sessions.delegates` | `packages/protocol/src/methods/Sessions.ts:361`, scope `sessions:read` (`packages/protocol/src/Scopes.ts`) |
| REST route | `GET /api/v1/harness/delegates` | same method def (`HARNESS_PREFIX/delegates`); `packages/protocol/generated/openapi.json` |
| API binding | `"sessions.delegates"` | `apps/agent-harness-api/src/Bindings.ts:308`, `apps/agent-harness-app/src/slots/Mirror.generated.ts:220` |
| Client SDK | `sessions.delegates(scope)` | `apps/agent-harness-client-sdk/src/index.ts`, app `client/Query.ts` (`["delegates", …]`) |
| Host method | `listDelegateSessions` | `packages/host/src/Host.ts`, `methods/Sessions.ts` (`listDelegateSessionsOf`) |
| Wire type | `DelegateSession` (extends `SubAgentSession`: `task`, `agent_state`, `agent_state_cause`, `viewed_at`, …) | `packages/protocol/src/wire/Views.ts:128` |
| Wire type | `DelegateResult`, `DelegateResultStatus`, `DELEGATE_RESULT_STATUSES` (`done`, `failed`, `stopped`, `budget`, `lost`) | `packages/protocol/src/wire/Views.ts:1364` |
| Wire enum | `AgentRole`: `primary` / `delegate` (`role` of the agent rows, stored in `session_agents.role`) | `packages/core/src/agents/Names.ts:11` |
| Wire events | `delegate.started`, `delegate.finished` (`EventType.DelegateStarted`, `EventType.DelegateFinished`) | `packages/event-bus/src/Types.ts:53`, emitted in `packages/storage/src/orm/mikro/repositories/Jobs.ts:18` |
| Bus scope pattern | `delegate.*` | `packages/protocol/src/Scopes.ts:114` |
| Admin drain output | `delegates_cancelled` | `packages/protocol/src/methods/Admin.ts:75` |
| Error codes | `delegate_not_yours`, `delegate_not_found`, `delegate_stopped_by_person`, `not_a_delegate` | `packages/core/src/ErrorCodes.ts:144`, `packages/protocol/src/wire/Errors.ts` |
| Error codes (agent side) | `delegate_cap_reached`, `delegate_tree_full` | `packages/agent/src/Delegates.ts` (`DELEGATE_CAP_REACHED_CODE`, `DELEGATE_TREE_FULL_CODE`) |
| Generated files | openapi + ws schema + app slot mirror | `packages/protocol/generated/openapi.json`, `ws.schema.json`, `apps/agent-harness-app/src/slots/Mirror.generated.ts` (regenerate with `bun run protocol:generate` and `gen:ui-mirror`) |

Already `agent_` on the wire: `agent_state` and `agent_state_cause` (values `working, blocked, done, idle, unknown`; the
code is `DelegateState` in `packages/protocol/src/DelegateState.ts`), `turn.trigger = job_result`, and the six tool
names. Data-block attributes already use `agent_name`, `child_session_id`, `job_id`.

## B. Persisted data (needs a migration or a dual read)

| What | Today | Where |
|---|---|---|
| `session_agents.role` value | `delegate` (vs `primary`) | `packages/storage/src/orm/mikro/repositories/SessionAgents.ts`, `packages/storage/src/orm/mikro/repositories/Support.ts:51` |
| Session type | `subagent` (`SUBAGENT_SESSION_TYPE`) | `packages/sessions/src/services/SessionSubAgents.ts:32` |
| Turn metadata keys | `delegate`, `delegated_by_call`, `origin_session_id` | `packages/sessions/src/records/Turn.ts:57` (`DELEGATED_BY_CALL`), `SessionSubAgents.ts:362`, `packages/agent/src/Delegates.ts:444`; read in `selfedit/Usage.ts:150`, `services/DelegateMessages.ts:36` |
| Session label | `subagent_time_limit_reached` | `SessionSubAgents.ts` (`SUBAGENT_TIME_LIMIT_REACHED_LABEL`) |
| Stored message text | `<delegate_result …>` and `<delegate_question …>` blocks (LLM-facing XML, kept in the transcript) | written in `packages/agent/src/tools/Jobs.ts` (`jobResultText`) and `sessions/src/DelegateTalkTools.ts`; parsed in `sessions/src/AgentSessionRender.ts`, `protocol/src/DelegateResults.ts`, app `features/chat/AgentBlocks.ts` |
| Idempotency key | `delegate-reply:<turnId>` | `packages/sessions/src/services/DelegateMessages.ts` |
| Tables | no table or column is named `delegate*` (`session_jobs` holds `child_session_id`, the turn row holds `metadata`) | `packages/storage/src/orm/mikro/Entities*.ts` |

A rename of the XML tags must keep parsing the old `<delegate_result>` for stored chats, or migrate the text.

## C. Domain code, package by package

### `packages/core` (7 files)
- `DelegateTalk.ts`: tool wire constants `AGENT_LIST`, `AGENT_START`, `AGENT_START_MAX`, `SEND_MESSAGE`,
  `AGENT_SESSION`, `ASK_PARENT`, `AGENT_STOP`, `DELEGATE_TALK_TOOL_NAMES`, `CATALOG_DELEGATE_PREFIX = "agent_"`,
  the `AGENT_SESSION_*` caps.
- `DelegationReview.ts`: `DelegationReviewMode` (`off`, `reviewer`), `DEFAULT_DELEGATION_REVIEW`.
- `agents/Names.ts`: `AgentRole.Delegate`; `agents/Definition.ts` and `agents/Parse.ts`: the agent-yaml key
  `delegates: [...]`.
- `ErrorCodes.ts` (codes in A), `ToolGroups.ts` (the `Agents` topic row lists the six `agent_*` tool names),
  `index.ts` re-exports.

### `packages/agent` (19 files)
- Module `src/Delegates.ts`: `AiDelegate`, `AiDelegateRuntime`, `AiDelegateHost`, `AiDelegateRefused`,
  `AiDelegateRun`, `AiDelegateFinish`, `IAiDelegateRunner`, `delegateSchemaOf`, `checkDelegates`,
  `delegationDepthOf`, `MAX_DELEGATION_DEPTH`, `delegateOutcomeOf`, `DELEGATE_CAP_REACHED_CODE`,
  `DELEGATE_TREE_FULL_CODE`; fields `AiDelegate.grouped`, `background`, `maxRunning`.
- `tools/Jobs.ts`: `DELEGATE_RESULT_MAX_CHARS`, `DELEGATE_BUDGET_MARK`, `DELEGATE_REVIEW_ATTRIBUTE` (`review="requested"`),
  `DelegateResultStatus`, `delegateStatusOf`, `jobResultText` (builds `<delegate_result>`), `jobHandleText`.
- `Slots.ts`: `DEFAULT_MAX_RUNNING_DELEGATES`, `defaultRunningDelegates`, `setDefaultRunningDelegates`,
  `delegateSlotsOf` (slot key `` `delegates:${chatId}` ``), `logDelegateWait`, `logDelegateDone`,
  the log field `what: "delegate_slot"`.
- `index.ts` exports (including `HookDelegate`), `Agent.ts`, `default/nodes/ExitGuard.ts`, `tools/Execution.ts`,
  `hooks/TurnHooks.ts`, `engine/Step.ts` (internal wording).

### `packages/sessions` (31 files)
- `DelegateTalkTools.ts` (the four talk tools; `delegateTalkTools`, `delegateTalkToolSpecs`, `DelegateTalkToolsInit`,
  unit label `delegate_talk.<tool>`, `AGENT_STOP_REASON = "its lead stopped it with agent_stop"`, the
  `<delegate_question …>` block, "one of your own delegates" wording).
- `services/`: `DelegateMessages.ts` (`deliverAgentMessage`, `startAgentMessageTurn`, `reportDelegateFollowUp`,
  `delegate-reply:` key), `DelegateIssues.ts` (`delegateBrief`, `delegateActor`, `reviewRequiredFor`),
  `DelegateLifecycle.ts` (`IDelegateLifecycle`, `DelegatePreparedRun`, `DelegatePrepareInput`, `DelegateSettleInput`,
  `DelegateStartInput`, `DelegateResultNotes`, `delegateResultNotes`, `NO_DELEGATE_NOTES`), `SessionSubAgents.ts`
  (`SessionDelegateRunner`, `SUBAGENT_SESSION_TYPE`, `SUBAGENT_TIME_LIMIT_REACHED_LABEL`, `listSubAgentSessions`,
  `DelegateRunnerFactory`, `TrustedDelegateBinding`, `TrustedDelegateToolBoundary`), `ReviewRun.ts`, `SessionJobs.ts`
  (uses the notes), `TaskFolderMaker.ts` (`makeDelegateTaskFolder`), `SessionTurns.ts`, `TurnExecute.ts`.
- `records/`: `Settings.ts` (`SessionDelegationSettingsSchema`, config key `delegation: { review }`), `Turn.ts`
  (`DELEGATED_BY_CALL`), `SubAgentLife.ts`.
- `AgentSession*.ts` (`AgentSessionRead`, `AgentSessionRender`, `AgentSessionState`, `AgentSessionDetail`,
  `AGENT_SESSION_*` caps): already `agent`, but they render delegate text (a job's `<result>`, "delegate" wording in
  headers).
- `RunningChildren.ts` (`listRunningChildren`, `childListText`), `Hooks.ts` (`emitDelegateDelivery`,
  `HookEvent.SubagentStart/Question/End/Stop`), `IssueTools.ts` (strings), `selfedit/Runs.ts`, `selfedit/Bindings.ts`,
  `SettingsLadder.ts` (`delegationReviewOf`), `DelegateList.ts` (`listDelegates`, `ListDelegatesInput`, `DelegateSession`),
  `delegatesOf`, `delegateResultNotes`, the env seam `delegateLifecycle`, `index.ts` exports.

### `packages/protocol` (12 files + 2 generated)
- `DelegateState.ts`: `DelegateState`, `DelegateStateCause`, `DelegateMoment`, `DelegateStateInput`,
  `DelegateStateResult`, `delegateState()`, `STALE_LIMIT_SECONDS`, `WireTurnState`.
- `DelegateResults.ts`: `DelegateResult`, `DelegateResultStatus`, `parseDelegateResults` (regex on `<delegate_result …>`).
- `AttentionTier.ts` (`DelegateMoment` timestamps), `wire/Views.ts`, `wire/Errors.ts`, `methods/Sessions.ts`,
  `methods/Admin.ts`, `Scopes.ts`, `index.ts`.

### `packages/host` (11 files)
- `Host.ts`: `listDelegateSessions`, the hook wiring; `methods/Sessions.ts` (`listDelegateSessionsOf`),
  `methods/HostDrain.ts`.
- `BoundAgent.ts`: `catalogDelegates`, `catalogDelegateName`, `leadDelegateIds`, `CATALOG_DELEGATE_PREFIX`,
  `CatalogLead.delegates`.
- `CouncilDelegate.ts` (`invokeCouncilDelegate`), `CouncilPort.ts`, `PluginDelegates.ts` (`pluginDelegateOptions`,
  `PluginDelegateOptionsOptions`, `mayContribute` on `PluginCapability.DelegateOptions`), `Explain.ts`, `index.ts`.

### `packages/kernel` (6 files)
- `Delegates.ts`: `IDelegatesEntry`, `IDelegateOptions`, `IDelegateOfferScope`, `IPluginDelegatesSpec`,
  `pickDelegateOptions`, `registerDelegateOptions`; registry key `delegates` (`DelegatesRegistry`, `ctx.delegates`).
- `Capabilities.ts`, `Trust.ts`, `CapabilityCtx.ts`: capability names `delegate_options`
  (`PluginCapability.DelegateOptions`) and `spawn_delegates` (`PluginCapability.SpawnDelegates`);
  `Services.ts` (`ctx.delegation`, the `delegates` registry key).

### Other packages
- `packages/plugin-tools/src/DelegateTalk.ts` (plugin id `delegate-talk`, `DelegateTalkOptions`),
  `packages/plugin-tools/src/Delegates.ts` (plugin id `tools-delegates`, `IDelegateToolsOptions`).
- `packages/plugin-task-board/src/Delegation.ts` (`createTaskBoardDelegation`, `ITaskBoardDelegationTracker`),
  `TaskBoard.ts`, `Service.ts`, `Gate.ts`, `index.ts` (`ISSUE_GATE_DELEGATE_OPTIONS_ID`), the issue gate strings
  `issue_delegate_options` and `issue_before_delegation`, the setting `delegation.review`.
- `packages/plugin-issue-gate/src/IssueGate.ts` (`ISSUE_GATE_DELEGATE_OPTIONS_ID`),
  `packages/plugin-agent/src/Host.ts` (`spec.delegates`), `packages/plugin-prompts/src/UserExamples.ts`,
  `packages/plugin-providers/src/Stress.ts` (`maxRunningDelegates`, `runningDelegates`), and
  `packages/plugin-commands/src/Debug.ts` (`/delegates` debug command, `ClientAction.OpenDelegates`).
- `packages/openrouter/spec/openapi.pruned.json` is a vendored third-party spec (not ours).

## D. Config, prompts and skills (`config/`, 16 files)
- `config/plugins.yaml`, `config/plugins.desktop.yaml`, `config/plugins.consumer.yaml`, `config/plugins.example.yaml`:
  plugin entries `- id: delegate-talk` and `- id: tools-delegates`, and their comments.
- `config/profiles/stress-mock-wide/*.yaml`: the option `limits.runningDelegates` and its comments.
- `config/user-prompts/delegate.md` (the `/delegate` prompt: file name and text), `config/user-prompts/README.md`.
- `config/skills/`: prose and `allowed-tools` in `agha-orchestrator` (an evidence-gated text, row
  `agha_orchestrator_skill`), `agha-worktrees`, `agha-edit-core`, `agha-settings`, `agha` (index), `README.md`
  (describes a `delegate` tool for `context: fork`). A shipped skill text change needs an evidence-gate row update
  and a report in `docs/specs/reports/`.
- No match today: `config/system_prompt.md`, `config/agents/assistant.agent.yaml`, `config/prompts/`.

## E. Apps
- `apps/agent-harness-api/src/`: `Bindings.ts` (`sessions.delegates`), `ConsumerPlugins.ts` (`delegate-talk`),
  `Modules.ts` (`plugin-tools/DelegateTalk`, `plugin-tools/Delegates`).
- `apps/agent-harness-cli/src/commands/`: `Sessions.ts`, `Admin.ts`.
- `apps/agent-harness-client-sdk/src/index.ts`: `sessions.delegates`.
- `apps/agent-harness-app/src/` (43 files), the bulk of the UI side:
  - `features/subagents/`: `useDelegates.ts` (`useDelegates`, `useDelegatesOfRoot`), `Rows.ts` (`Delegation`,
    `delegationsOf`, `delegationGroupsOf`, `DelegateItem`, `CATALOG_DELEGATE_PREFIX`), `States.ts`,
    `StateBadge.tsx`, `SubAgentChip.tsx`, `SubAgentTree.tsx`, `SubAgentMenu.tsx` (title "Sub-agents"),
    `useChildTurns.ts`; `features/chat/SubAgentRows.tsx`.
  - `features/chat/`: `AgentBlocks.ts` (`AgentBlockKind` = `delegate_question` / `delegate_result`, the regexes, the
    notice), `TurnMessages.tsx`, `TurnActionEntries.tsx`, `ClientActions.ts` (`open_delegates`), `ActionIds.ts`
    (`ActionIds.OpenDelegates`), `Composer.tsx` (`registerDelegatesMenu`), `MessageRail.ts`.
  - `feed/`: `Reducer.ts`, `TurnView.ts` (`TurnView.delegateResults: DelegateResult[]`), `TurnWork.ts`.
  - `screens/chat/ChatScreen.tsx` (`railDelegates`, `delegateResults`), `features/board/DelegateTasksView.tsx`
    (`TasksForChat`), `features/workspaces/ChildSessionsTable.tsx`, `features/council/CouncilRun.tsx`,
    `features/sidebar/Agents.ts`, `features/sidebar/NestedChildren.tsx`,
    `features/settings/Settings.ts` (`DELEGATION_REVIEW_PATH = "delegation.review"`, `DELEGATION_REVIEW`),
    `features/settings/SettingsSections.tsx`, `features/settings/PluginManager.ts`,
    `features/events/invalidation/Keys.ts`, `features/events/invalidation/sessions.ts` (`[EventType.DelegateStarted]: DELEGATE`),
    `client/Query.ts`, `slots/Mirror.generated.ts`, `features/layout/PaneHost.tsx`.
  - `demo/` (11 files): fixtures and the mock backend (`WorkFixture.tsx`; `Backend.ts` with `run_delegate`,
    `<delegate_result …>`, `delegate_question`, `delegateData`; `Admin.ts` `delegation.review` and
    `sessions.delegates`; `Commands.ts` the `delegates` debug command; `CommandFiles.ts` the `delegate` prompt;
    `Agents.ts` descriptions; `Composition.ts` a tool named `delegate`; `Activity.ts` importing `DelegateState`).

## F. Scripts (13 files)
`scripts/AgentSessionLive.ts`, `scripts/ScriptToolsLive.ts`, `scripts/bench/OrchestratorRouting.ts`,
`scripts/bench/PermissionWording.ts`, `scripts/bench/SessionLoad.ts`, `scripts/stress/Agents.ts`,
`scripts/stress/DesktopRamp.ts` (`DEFAULT_MAX_RUNNING_DELEGATES`), `scripts/selfedit/Source.ts`,
`scripts/selfedit/SourceWorker.ts`, `scripts/golden/path-map.json`, and two spike files under `scripts/spikes/`.

## G. Tests, BDD, golden and guards (156 files)
- Test files named after the domain (22): `tests/agent/Delegates.test.ts`,
  `tests/agent/InMemoryDelegatePermissions.test.ts`, `tests/api/DelegateTranscript.test.ts`,
  `tests/golden/host/CouncilDelegate.golden.test.ts`, `tests/golden/host/DelegateSchema.app.test.ts`,
  `tests/host/CouncilDelegate.test.ts`, `tests/host/DelegateSchema.test.ts`, `tests/host/PluginDelegates.test.ts`,
  `tests/host/fixtures/DelegateOptionsRecorder.ts`, `tests/kernel/PluginDelegates.test.ts`,
  `tests/kernel/fixtures/DelegatesPlugin.ts`, `tests/protocol/DelegateResults.test.ts`,
  `tests/protocol/DelegateState.test.ts`, and `tests/sessions/` `CatalogDelegates.test.ts`,
  `CatalogDelegatesBackground.test.ts`, `DelegateDelivery.test.ts`, `DelegateIssues.test.ts`,
  `DelegateList.test.ts`, `DelegateTalk.test.ts`, `DelegateTalkUnits.test.ts`, `DelegateTaskFolder.test.ts`,
  `DelegationReview.test.ts`.
- BDD features and steps: `tests/bdd/features/fake/sub_agents.feature`, `sub_agent_sessions.feature`,
  `storage_session_agents.feature`; `tests/bdd/features/live/sub_agents.feature`, `models.feature`;
  `tests/bdd/plugins/SearchE2E/SubAgents.feature`; `tests/bdd/plugins/FullLoop/AgentLoop.feature`; steps in
  `tests/bdd/World.ts`, `tests/bdd/SubAgentSteps.ts`, `tests/bdd/JobSteps.ts`, `tests/bdd/EscalationSteps.ts`,
  `tests/bdd/plugins/FullLoop/FullLoopSteps.ts`. Step texts are registered (`StepGuard`), so a rename there touches
  the step registry.
- Golden: `tests/golden/fixtures/agents/orchestrator.agent.yaml` (`delegates: [explorer, builder, reviewer]`, prose,
  and `<delegate_result>` advice in the instructions), `tests/golden/harness/Agents.golden.test.ts`,
  `tests/golden/harness/SubAgentsRepo.golden.test.ts`, `tests/golden/harness/HarnessHost.ts`,
  `tests/golden/host/Council.golden.test.ts`, `tests/golden/host/CouncilDelegate.golden.test.ts`,
  `tests/golden/host/AssistantProgressive.golden.test.ts`, `tests/golden/projects/OrchestratorIssueFlow.golden.test.ts`,
  `tests/golden/projects/ReadOnlyAgents.golden.test.ts`, `tests/golden/support/Titles.ts`.
- Guards: `tests/guards/evidence-gate.json` row `delegate_review_requested` (the `review="requested"` attribute) and
  the skill rows; `tests/guards/EvidenceGate.test.ts` imports the skill files.
- Other suites: `tests/sessions/SubAgent*.test.ts`, `tests/sessions/ApprovalEscalation*.test.ts`,
  `tests/sessions/JobDelivery.test.ts`, `tests/storage/EventsEmitted.test.ts` (`DelegateFinished`), many `tests/app/*`
  files (UI labels: `SubAgentRows.test.ts`, `TurnWork.test.ts`, `ToolIcons.test.ts`, `ToolPresentationDom.test.tsx`,
  `BusRefresh.test.ts`, `TurnBoundaryRequests.test.ts`, `ActivityIndicators.test.ts`), `tests/e2e/SubAgentRow.webview2.ts`.

## H. Docs pages (29 files, 333 occurrences)
Most: `docs/JOBS_AND_SUBAGENT_SESSIONS.md` (31), `docs/APP.md` (19), `docs/AGENTS.md` (14), `docs/AGENT_SESSIONS.md` (11),
`docs/ISSUES.md` (9), `docs/AGENT_LOOP.md` (9), `docs/PLUGIN_CAPABILITIES.md` (8), `docs/WEBVIEW2_TESTS.md` (6),
`docs/STRESS.md`, `docs/PLUGINS.md`, `docs/GOLDEN.md`, `docs/EVENT_BUS.md`, `docs/COMMANDS.md` (5 each),
`docs/HOOKS.md` (4), `docs/STORAGE.md`, `docs/CONFIGURATION.md` (3 each), and 13 more with 1 or 2.
`docs/specs/**` (87 files) is history: leave it as written.

## I. The sibling name: "subagent" / "sub-agent" / "SubAgent"
The same concept also answers to `subagent` in code (about 400 occurrences, not counted above):
`SUBAGENT_SESSION_TYPE` (`session_type = "subagent"`), the hooks `subagent_start`, `subagent_question`,
`subagent_end`, `subagent_stop` (`HookEvent`, `packages/agent/src/hooks/Names.ts`), the notification titles
"Sub-agent started", "Question from a sub-agent", "Sub-agent finished" (`hooks/Notifications.ts`);
`SessionSubAgents.ts`, `listSubAgentSessions` / `ListSubAgentSessionsInput`, the wire type `SubAgentSession`;
`SubAgentLife*` events; `maxLiveSubagentsPerTree`, `DEFAULT_MAX_LIVE_SUBAGENTS_PER_TREE`; the app's `useSubAgents`,
`SubAgentTree`, `SubAgentChip`, `SubAgentMenu`, `SubAgentRows.tsx`, `SubAgentOpen`, `openSubAgentMenu`,
`SubAgentRowPrefix`, `SubAgentGroup`, `subAgentNoun`; tests `SubAgent*.test.ts`, `sub_agents.feature`,
`SubAgentSteps.ts`; the docs say "sub-agent" throughout. A rename has to decide whether "subagent" becomes the same
word or stays as the UI word.

## J. Names that already use "agent" (the collision set)
A plain `delegate → agent` rename collides with the *configured agent* meaning that already exists:

| Already "agent" | Meaning | Where |
|---|---|---|
| `AiAgent`, `AgentRef`, `agentRef`, `agentId`, `agent.get`, `agent.history` | the agent definition / the session's own agent | `packages/agent/src/Agent.ts`, `packages/core/src/agents/*`, `packages/protocol/src/methods/*` |
| `ctx.agents`, the agent catalogue, `*.agent.yaml`, `AgentRole.Primary`, the `agents` key in settings | agent definitions | `packages/plugin-agent`, `packages/plugin-agents`, `packages/kernel` |
| `agent_state`, `agent_state_cause` | state of a delegate row (already "agent" on the wire, `DelegateState` in code) | `packages/protocol/src/DelegateState.ts` |
| `agent_list` / `agent_start` / `agent_message` / `agent_session` / `agent_stop` / `agent_ask_parent` | the tools | `packages/core/src/DelegateTalk.ts` |
| `AgentSessionRead`, `AgentSessionState`, `AgentSessionRender`, `AgentSessionDetail`, `<agent_session>` | reading any session (the `agent_session` tool) | `packages/sessions/src/AgentSession*.ts` |
| `/api/v1/ai` kinds with `agent_` ids | the AI API | `packages/core/src/ai/Kinds.ts`, `packages/protocol` |
| `session_agents` table, `AgentRole`, `AgentScope` | the session ↔ agent binding | `packages/storage`, `packages/core/src/agents` |

So the target vocabulary has to give distinct words to: (a) the configured agent (`assistant`, `builder`),
(b) a session started by another agent (today `delegate`, also `subagent`), (c) the job that runs it (`session_jobs`,
`job.*`), and (d) the message blocks between them.

Working suggestion for the plan (the person decides):

| Today | Proposed | Notes |
|---|---|---|
| `delegate` (the noun: a child agent), `AiDelegate`, `delegateX` | `subagent` / `SubAgentX`, or `childAgent` | Avoids clashing with `AiAgent` and `agentRef`; "subagent" already exists (`session_type`, hooks), so picking it merges two words into one |
| `DelegateState`, `delegateState()` | `AgentState`, `agentState()` (or `SubagentState`) | wire type only, nothing stored under that name |
| `DelegateSession` (wire) | `AgentSessionRow` or `SubagentSession` | `SubAgentSession` already exists and `DelegateSession` extends it |
| `delegate_result` / `delegate_question` XML | `agent_result` / `agent_question` (or keep the tags) | stored in old transcripts: parse both, or migrate |
| `delegate.started` / `delegate.finished`, scope `delegate.*` | `agent.started` / `agent.finished`, `agent.*` | bus wire: `Scopes.ts` and `EventType` move together |
| `sessions.delegates` (`GET …/delegates`) | `sessions.agents`? | `sessions.children` already exists (`listSubAgentSessions`), and `agent.*` methods already mean the agent definition: decide |
| `delegate_*` error codes | `agent_*` or `subagent_*` | `wire/Errors.ts` is a fixed enum |
| `delegate-talk` plugin, `tools-delegates` plugin, `delegate_talk` unit | `agent-talk`, `tools-agents`, `agent_talk` | plugin ids live in `config/plugins*.yaml` |
| setting `delegation.review` | `agents.review`? | stored in `session_config`; needs a settings migration |
| the `delegates: [...]` key in agent yaml, the `delegates` registry, `ctx.delegates`, capabilities `delegate_options` / `spawn_delegates` | `agents` is taken by the catalogue (`ctx.agents`, the `agents` registry, the `agents` key); pick `subagents`, `starts` or `children` | breaking for plugin manifests |
| `maxRunningDelegates`, `runningDelegates`, `DEFAULT_MAX_RUNNING_DELEGATES`, log `what: "delegate_slot"` | `maxRunningSubagents` / … | host config and log fields |

## Suggested slice order (smallest blast radius first)

1. **Code-only names** with no wire or stored form: `DelegateState` / `DelegateResults` types and functions,
   `packages/agent/src/Delegates.ts` types, internal helpers, log fields.
2. **Bus events and scope patterns** (`delegate.started`, `delegate.finished`, `delegate.*`): the app invalidation
   map and its tests move with them.
3. **Methods and REST** (`sessions.delegates`, `/delegates`, `delegates_cancelled`, the SDK, the CLI, host
   `listDelegateSessions`), then regenerate `openapi.json`, `ws.schema.json`, `Mirror.generated.ts`.
4. **Error codes and wire enums** (`delegate_*`, the `AgentRole` value `delegate`, `DelegateResultStatus`), with a
   dual read where the value is stored (`session_agents.role`).
5. **Stored forms**: the turn metadata keys (`delegate`, `delegated_by_call`), the `<delegate_result>` and
   `<delegate_question>` blocks, `delegation.review`, `delegate-reply:`, the session type `subagent`.
6. **Plugins and capabilities**: plugin ids (`delegate-talk`, `tools-delegates`), capability names
   (`delegate_options`, `spawn_delegates`), the `ctx.delegates` registry, the task-board `delegation` contract.
7. **Config, skills and prompts**: `config/plugins*.yaml`, `config/skills/*` (evidence-gate rows and reports),
   `config/user-prompts/delegate.md`, `config/profiles/stress-mock-wide/*`.
8. **Docs pages and app UI wording** (`docs/*.md`, the row labels in `features/subagents`), together with
   "sub-agent" if it changes too.
9. **Leave** `docs/specs/**`, `packages/openrouter/spec/**`, and the natural-language "delegate a task" in prose.

## Open questions for the plan

1. Is the target word `agent` everywhere (with the configured agent renamed, e.g. `AgentDefinition`, or kept as
   `AiAgent`), or `subagent` for the child and `agent` for the definition?
2. Are wire identifiers (`sessions.delegates`, the `delegate_*` codes, `delegate.*` events, `delegates_cancelled`)
   renamed in one breaking release (version bump, client SDK), or aliased?
3. Do the LLM-facing XML tags (`<delegate_result>`, `<delegate_question>`) change? They sit in stored transcripts and in
   the orchestrator instructions, so a change needs a parser that accepts both, and an evidence-gate report.
4. Does "subagent" merge into the new word, or stay as the UI word?
