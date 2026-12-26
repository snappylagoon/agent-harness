Status: Partial implementation, checked 2026-12-26 in assignment-config; live wording benchmark unavailable. This report does not authorize guarded text edits.

# Assignment terminology: config, scripts and current docs

Base: `f8ebbba6d` is an ancestor of this worktree's HEAD (checked with `git merge-base --is-ancestor`). Work stayed in the isolated assignment-config checkout. No merge or push; no live settings, model catalogue files, generated files, shared BDD fixtures, vendor content or historical spec bodies changed.

## Evidence boundary

The loaded `agha-edit-core` skill permits live model runs only on Haiku. The shell reports `ANTHROPIC_API_KEY unavailable`; no credential value was printed. The existing `scripts/bench/OrchestratorRouting.ts` runner uses DeepSeek and requires `DEEPSEEK_API_KEY`. It was not run live. No model-routing or prompt-quality conclusion is claimed, and no synthetic check is presented as a live benchmark.

All shipped SKILL.md bodies, agent instructions, system and user prompt bodies, tool descriptions, fixed notes and `tests/guards/evidence-gate.json` remain unchanged. In particular, `agha`, `agha-orchestrator`, `agha-worktrees`, `agha-edit-core`, `agha-settings` and `config/user-prompts/delegate.md` still contain their previous wording. A permitted before/after Haiku benchmark, indexed report and matching evidence rows are needed before editing those texts. The skills README is documentation, not a loaded skill body.

## Changes

- Config comments distinguish assignments (work) from subagents (actors). The wide stress profile uses `limits.runningSubagents: 64`; desktop stress ramp records use `runningSubagents` and import `DEFAULT_MAX_RUNNING_SUBAGENTS`.
- Routing benchmark inputs use `assignment_result` and `assignment_question`, with additional legacy `delegate_result` / `delegate_question` variants for every block-bearing case. The scorer remains unchanged in behavior. Rows record `transcriptFormat` so future measurements can separate current and replay cases. This prepares a benchmark; it is not evidence that models route the new wording correctly.
- Current docs use the agreed Agent / Subagent / AgentAssignment / AgentRun distinction, canonical result types, session method, events, review path and caps. The docs describe the replay and settings compatibility obligations. Existing public paths, plugin IDs, error codes, metadata and delivery keys retain their compatibility spelling.
- Focused tests update stress-profile and ramp expectations and ensure each block-bearing routing case retains both spellings with the identical task.

No lifecycle behavior was implemented in this slice. Pending, running, terminal, cancellation, retry and delivery transitions stay with their owning packages. The rename must preserve job IDs, replay ordering and delivery idempotency.

## Checks observed

| Check | Result |
|---|---|
| `bun install --frozen-lockfile` (90 s timeout, task log) | Completed: 946 packages, 48.99 s; two existing postinstalls blocked by Bun. No lockfile change. |
| `bun test --reporter=verbose ...` | Runner rejected the option: Bun 1.4.5 supports junit and dots; rerun with its default per-test output. No tests ran in this attempt. |
| `bun test --timeout=10000 tests/scripts/StressProfiles.test.ts tests/scripts/StressDesktopRamp.test.ts tests/agents/OrchestratorRouting.test.ts` (60 s command timeout) | 31 passed, one file-load failure/error: `DEFAULT_MAX_RUNNING_SUBAGENTS` is not exported by the unintegrated agent package. Stress-profile tests: 10 pass; routing tests: 21 pass. No DB suite or full test suite ran. |
| Changed-area rerun: `bun test --timeout=10000 tests/scripts/StressProfiles.test.ts tests/agents/OrchestratorRouting.test.ts` (60 s timeout) | 31 pass, 0 fail, 36 assertions. The desktop-ramp dependency remains unresolved and was not rerun. |
| `bun run docs:check` (30 s timeout) | Passed: 90 pages, no problems. |
| `git diff --check` | Passed. |
| Guarded-source diff check | No guarded skill, prompt, instruction, tool-description or evidence-manifest changes. |

No step went stale and no task-owned server or container was started. Dependency installation was backgrounded with a log and completed before its deadline.

## Lead integration and remaining mappings

| Owner / boundary | Required integration or decision |
|---|---|
| Agent / provider workers | Export `DEFAULT_MAX_RUNNING_SUBAGENTS`; accept `limits.runningSubagents` in Stress and retain the old option as a public compatibility alias. Until integrated, the desktop-ramp test cannot load and this profile must not be deployed against the old provider. |
| Protocol / sessions / UI workers | Supply the agreed `sessions.subagents`, `assignment.started/finished`, `assignment_result/question`, `assignment.review`, `maxRunningSubagents` / `max_running_subagents`, `AssignmentResult` / `AssignmentResultStatus`, `SubagentSession`, `SessionAssignmentRunner`, `AssignmentLifecycle` and `ctx.assignableAgents`. Preserve old reads and replay. Docs use those canonical contracts but this slice does not implement them. |
| YAML / plugin owners | Confirm the canonical replacement for the `delegates` allow-list, plugin IDs `delegate-talk` / `tools-delegates`, and module names `DelegateTalk` / `Delegates`. One focused coordination question was raised; no answer was available when preparing this report. Existing config IDs, module paths and YAML examples remain compatibility spellings, rather than inventing new mappings. |
| Script entrypoints | `listDelegates`, `delegateTalkTools`, `catalogDelegateName`, `catalogDelegates`, `delegateToolPerAgent`, `configuredDelegates` and the self-edit runner's nested `delegate` inputs still use public compatibility APIs. Their canonical replacement names must be supplied by the owning workers before changing callers. No self-edit launch, permissions or custody logic changed. |
| Guarded text | The unavailable live benchmark leaves the shipped skills and `!delegate` prompt unchanged; all evidence rows/hashes remain intact. Guarded package text and golden fixtures belong to other workers. |
| Golden path map | No canonical source/test file rename map has been supplied; `scripts/golden/path-map.json` remains unchanged. Lead should update it when integrated file names are known. |
| Model files | `config/profiles/stress-mock-wide/model_labs.yaml` and `model_providers.yaml` retain their old comments because model files were explicitly excluded. |

Future integration should run the affected golden tier/step after the owning package changes land. No broad test or shared database run is claimed here.


## Runtime contract handoff, 2026-12-26

Inspected `49e9a501d` without merging it. It exports `AgentAssignment`, `AgentRun`, `IAgentAssignmentRunner` and `DEFAULT_MAX_RUNNING_SUBAGENTS`, and adds `assignmentRunner` / `assignments` with legacy aliases. Lead integration needs this commit for the desktop-ramp import; the ramp test remains unrun against the combined tree. Provider acceptance of `limits.runningSubagents` is a separate dependency.

The runtime dual-writes `assignment` / `assigned_by_call` and `delegate` / `delegated_by_call` for one assignment. Current docs now state the single-count invariant and retain legacy reading. `Jobs.ts` still emits `<delegate_result>` pending benchmark evidence. Delivery examples now show that actual emitted spelling while preserving the requirement to read both tag families. Benchmark rows labelled `assignment` are candidate inputs; rows labelled `legacy` also cover the currently emitted result spelling, not just stored replay. No live benchmark, guarded text or evidence hash changed.

The earlier core handoff `db51019b8` remains an integration dependency for canonical core and event-bus exports. It confirms `assignableAgents` as the accepted YAML allow-list with `delegates` compatibility and legacy serialization. Plugin/module mappings remain unconfirmed. No runtime helper was added in this slice.

Follow-up checks: `bun run docs:check` passed (90 files), and `git diff --check` passed. This handoff changes documentation only; no tests were rerun, no command went stale, and no server or container was started.

## Result and question writer gate, 2026-12-26

The shell environment has no `DEEPSEEK_API_KEY` or `ANTHROPIC_API_KEY`, no AWS CLI or profile for the Haiku live route, and no candidate tools. Running `bun scripts/bench/OrchestratorRouting.ts --before=HEAD` stops with `Need --before=<git revision> and configured DEEPSEEK_API_KEY` before any network call. No live comparative model routing result exists, so the guard remains closed: `packages/agent/src/tools/Jobs.ts` (`jobResultText`) still emits `<delegate_result>` and `packages/sessions/src/AssignmentTalkTools.ts` (`agent_ask_parent`) still emits `<delegate_question>`. No evidence row, guarded prompt, delivery metadata or persisted `delegate-reply:<turnId>` identifier changed.

Safe benchmark preparation now builds result inputs with `jobResultText` itself, so the review, unsupported, existing-fix and budget cases include the real attributes, tool/state line, escaped payload and fixed data-result note; each block-bearing case has a paired variant that differs only in its outer result or question tag. Question inputs use the existing question envelope and writer notice, with the acceptance context in a separate paragraph. The routing benchmark's baseline resolution reads the current `tests/golden/fixtures/agents/orchestrator.agent.yaml` and falls back to the historical `config/agents/orchestrator.agent.yaml` path for earlier revisions. Tests exercise that resolution (including HEAD) rather than only listing paths, and protocol tests swap only the outer tag so escaped payloads remain unchanged.

Compatibility coverage checks that current and canonical result blocks from the actual writer parse to the same result and that escaped tag content still reads back as written. The existing protocol, app and assignment-messaging tests continue to cover both tag families, mixed historical replay and the persisted reply key. This remains preparation only: no live model routing evidence exists, so the writers, guarded texts, evidence rows and reply keys remain unchanged.
