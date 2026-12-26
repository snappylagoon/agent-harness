# Hooks

A hook is code that **reacts** to something the harness does (observe) or **decides** at a guardrail point (gate). This page describes what is built: the catalogue of 37 events, the decision a gate returns, the dispatcher that runs hooks, the in-process API on an agent and on the host, and the bridge that already fires the events the loop and the sessions emit. The plan, the mapping of every name to the harness and what is not built yet are in [specs/HOOKS_PLAN.md](specs/HOOKS_PLAN.md).

Code: `packages/agent/src/hooks/` (the dispatcher, the catalogue, one file per event in `events/`), `packages/sessions/src/Hooks.ts` (the session part of the bridge).

> Plugin hooks and the kill switch: the `hooks` stage of a plugin kill and the global kill flag (`plugins.kill_all.set`) stop the hooks a non-bundled plugin registered. Bundled hooks keep running. See [PLUGIN_CAPABILITIES.md](PLUGIN_CAPABILITIES.md), "Audit, safe mode and kill (w6)".

## The catalogue

37 events in eight groups. The wire name is snake_case (`pre_tool_use`); the PascalCase name of other harnesses' hook models (`PreToolUse`) is accepted on input and maps to it one to one (`hookEventName`, `HOOK_EVENT_ALIASES`). Each event has:

- a **capability**: `observe` (reacts; cannot change the outcome), or one of three gates: `gate_block` (may block, or at `stop` keep the turn going), `gate_modify` (may also change the input or the output), `gate_answer` (answers what the loop would ask a person). Six events are guardrail gates: `user_prompt_submit`, `pre_tool_use`, `post_tool_use` (modify), `permission_request` (answer), `stop`, `subagent_stop` (block). Everything else observes.
- a **status**: `emitted` (an emitter already carries it, so the bridge fires it), `pending` (a new emitter or deciding point is to be built, one event agent each; its payload is the base plus what the plan says it carries and is refined with the emitter), `reserved` (the concept does not exist in this harness: the name is accepted in configuration and never fires).
- a **matcher field**: the payload field a hook's `matcher` is compared with (`tool_name` for tool events, `session_type` for session events, `to_model` for model events).
- a **source**: the loop event kinds it is read from, or the place its emitter goes.

Of the 37: 34 emitted, 0 pending, 3 reserved (`teammate_idle`, `cwd_changed`, `directory_added`). `HOOK_EVENTS` is the registry; `hookEventCounts()` reports the counts.

| Event (alias) | Group | Capability | Status | Matcher field | Source | Payload fields (besides the base) |
|---|---|---|---|---|---|---|
| `session_start` (`SessionStart`) | session | observe | emitted | `session_type` | sessions: session.created on a session's first turn; resume and branch are pending | `source`, `agent_id`, `session_type`, `owner_id`, `trigger`, `session_source`, `labels`, `parent_session_id`, `parent_turn_id` |
| `session_question` (`SessionQuestion`) | session | observe | emitted | `session_type` | session journal after committing a question for a person | `ask_id`, `session_type`, `question_count` |
| `session_approval` (`SessionApproval`) | session | observe | emitted | `session_type` | session journal after committing a tool or permission approval request | `ask_id`, `session_type`, `tool_name` |
| `session_end` (`SessionEnd`) | session | observe | emitted | `session_type` | sessions: after closing or deleting a session commits | `reason`, `session_type`, `owner_id`, `from_state`, `to_state` |
| `setup` (`Setup`) | session | observe | emitted | none | host: the end of createHost (created) and the first start() (started) | `phase`, `storage`, `seams`, `embedding`, `loops` |
| `user_prompt_submit` (`UserPromptSubmit`) | prompt_and_turn | gate_modify | emitted | `session_type` | sessions: sendMessage and steerMessage, before the message is stored as a request (a pre-store gate) | `prompt`, `author_id`, `session_type`, `attachments` |
| `user_prompt_expansion` (`UserPromptExpansion`) | prompt_and_turn | observe | emitted | `name` | `tool.result` of a `skills` call that gave a skill's body (`kind: skill`); sessions: a `/name` command that became the text of a message, in `sendMessage` or `commands.run` (`kind: command`, `source: commands`, docs/COMMANDS.md), and each registered skill a `$name` mention appended to a message (`kind: skill`, `source: skills`, `argument_keys: []`) | `name`, `kind`, `source`, `size`, `argument_keys` |
| `stop` (`Stop`) | prompt_and_turn | gate_block | emitted | none | default/nodes/ExitGuard.ts: the exit_guard node, between the final answer and the end of the turn | `step`, `stop_reason`, `continues`, `answer_text` |
| `stop_failure` (`StopFailure`) | prompt_and_turn | observe | emitted | `state` | `turn.ended` | `state`, `reason`, `exhausted_by`, `error`, `cause` |
| `pre_tool_use` (`PreToolUse`) | tool_calls | gate_modify | emitted | `tool_name` | default/nodes/Approval.ts: the first gate on a call, before the approver (default/nodes/ToolHooks.ts) | `tool_name`, `tool_use_id`, `tool_input`, `step`, `access`, `permissions` (effective run settings) |
| `permission_request` (`PermissionRequest`) | tool_calls | gate_answer | emitted | `tool_name` | `permission.requested`: default/nodes/Approval.ts: the approver is the gate (the tool approval); the bridge reads permission.requested | `via`, `ask_id`, `title`, `tool_name`, `tool_use_id`, `tool_input`, `access`, `access_reason`, `capability`, `scope`, `duration`, `deadline` |
| `permission_denied` (`PermissionDenied`) | tool_calls | observe | emitted | `tool_name` | `permission.denied`, `tool.approval_denied` | `via`, `ask_id`, `tool_name`, `tool_use_id`, `tool_input`, `decided_by`, `reason` |
| `post_tool_use` (`PostToolUse`) | tool_calls | gate_modify | emitted | `tool_name` | default/nodes/RunTools.ts: after the redaction, before the result enters the context (default/nodes/ToolHooks.ts) | `tool_name`, `tool_use_id`, `tool_input`, `tool_response` |
| `post_tool_use_failure` (`PostToolUseFailure`) | tool_calls | observe | emitted | `tool_name` | `tool.result` | `tool_name`, `tool_use_id`, `tool_input`, `attempt`, `error`, `why` |
| `post_tool_batch` (`PostToolBatch`) | tool_calls | observe | emitted | none | default/nodes/RunTools.ts: one event per batch, once every call has settled and before the next model call | `step`, `call_count`, `tool_names`, `failed`, `blocked`, `calls` |
| `subagent_start` (`SubagentStart`) | subagents_and_tasks | observe | emitted | `agent_name` | sessions: the subagent runner, once the child session and its turn exist, before the child runs | `agent_name`, `child_session_id`, `child_turn_id`, `parent_session_id`, `parent_turn_id`, `parent_call_id`, `task_chars`, `max_steps`, `max_seconds` |
| `subagent_question` (`SubagentQuestion`) | subagents_and_tasks | observe | emitted | `agent_name` | after the question is committed in the parent session | `agent_name`, `child_session_id`, `parent_session_id`, `job_id`, `question_chars` |
| `subagent_end` (`SubagentEnd`) | subagents_and_tasks | observe | emitted | `agent_name` | the foreground child returns a terminal outcome, or a terminal child job's delivery is recorded | `agent_name`, `child_session_id`, `parent_session_id`, `job_id` (null in the foreground), `status` |
| `subagent_stop` (`SubagentStop`) | subagents_and_tasks | gate_block | emitted | `agent_name` | default/nodes/ExitGuard.ts: the exit_guard node of a subagent's turn (a child session), in place of stop | `agent_name`, `child_session_id`, `parent_session_id`, `parent_turn_id`, `step`, `stop_reason`, `continues`, `answer_text` |
| `task_created` (`TaskCreated`) | subagents_and_tasks | observe | emitted | `tool_name` | `job.started` | `job_id`, `tool_name`, `call_id`, `state` |
| `task_completed` (`TaskCompleted`) | subagents_and_tasks | observe | emitted | `tool_name` | `job.settled` | `job_id`, `tool_name`, `call_id`, `state` |
| `teammate_idle` (`TeammateIdle`) | subagents_and_tasks | observe | reserved | none | none: there is no team concept in this harness | `teammate` |
| `pre_compact` (`PreCompact`) | context_and_memory | observe | emitted | `scope` | default/nodes/Summarize.ts: before the node makes its summary call | `node`, `reason`, `scope`, `estimated_tokens`, `limit`, `covers`, `kept`, `address` |
| `post_compact` (`PostCompact`) | context_and_memory | observe | emitted | `scope` | `operation.completed` of `summaries.session` (the run's result is the compaction) | `node`, `scope`, `summary_message_id`, `covers`, `kept_messages`, `skipped_messages`, `tokens`, `target_tokens`, `over_budget`, `estimated_tokens_before`, `estimated_tokens_after`, `address`, `limit` |
| `instructions_loaded` (`InstructionsLoaded`) | context_and_memory | observe | emitted | none | the `generate` node, on the turn's first model call: the sources assembled into the context | `step`, `sources`, `chars` |
| `pre_model_switch` (`PreModelSwitch`) | models | observe | emitted | `to_model` | sessions: updateSessionTypeSettings (a model set by the settings write) and the turn run (a turn's model differing from the previous turn's) | `from_model`, `to_model`, `reason`, `session_type` |
| `post_model_switch` (`PostModelSwitch`) | models | observe | emitted | `to_model` | sessions: updateSessionTypeSettings (a model set by the settings write) and the turn run (a turn's model differing from the previous turn's) | `from_model`, `to_model`, `reason`, `session_type`, `offering_id`, `price_known` |
| `config_change` (`ConfigChange`) | environment | observe | emitted | `layer` | sessions: updateSession, updateSessionTypeSettings; host: the kernel's registry/changed | `layer`, `target_id`, `keys`, `session_type`, `restored_from` |
| `cwd_changed` (`CwdChanged`) | environment | observe | reserved | none | none: the own loop has no workspace; only a CLI harness adapter could report it | `cwd` |
| `directory_added` (`DirectoryAdded`) | environment | observe | reserved | none | none: the own loop has no workspace; only a CLI harness adapter could report it | `directory` |
| `file_changed` (`FileChanged`) | environment | observe | emitted | `change` | sessions files services (attachFile, deleteSessionFile, the extraction job): attached, deleted, ingested, ingest_failed, ingest_unsupported. A watch of a workspace file on disk is not in scope: reserved for CLI harness adapters | `change`, `file_id`, `name`, `media_type`, `bytes`, `sha256_prefix`, `unit_count` |
| `worktree_create` (`WorktreeCreate`) | environment | observe | emitted | none | projects workspace service (docs/PROJECTS.md): a workspace worktree was created | `path`, `project_id`, `repo`, `branch` |
| `worktree_remove` (`WorktreeRemove`) | environment | observe | emitted | none | projects workspace service (docs/PROJECTS.md): a workspace worktree was removed | `path`, `project_id`, `repo`, `branch` |
| `notification` (`Notification`) | user_interaction | observe | emitted | `kind` | `tool.approval_requested`, `ask.requested`, `turn.ended`: derived by hooks/Notifications.ts (the bridge runs it per turn) | `kind`, `title`, `ref`, `tool_use_id`, `tool_name`, `state`, `origin_session_id` |
| `message_display` (`MessageDisplay`) | user_interaction | observe | emitted | none | `message.appended` | `message_id`, `role`, `text`, `index`, `produced_by` |
| `elicitation` (`Elicitation`) | user_interaction | observe | emitted | `tool_name` | `ask.requested`: MCP elicitation: a new emitter in the MCP client | `ask_id`, `title`, `description`, `subject`, `questions`, `tool_name`, `tool_use_id`, `tool_input`, `deadline` |
| `elicitation_result` (`ElicitationResult`) | user_interaction | observe | emitted | `result` | `ask.answered`, `ask.declined`, `ask.expired` | `result`, `ask_id`, `tool_name`, `tool_use_id`, `tool_input`, `by`, `reason`, `replies`, `seconds` |

Every payload also carries the **base fields**: `event`, `session_id` (null outside a session), `tenant` (`default` when the run names none), `turn_id` (null outside a turn), `at` (ISO), `seq` (the loop event's number, or null). A payload is a strict zod object: a field the event does not declare is refused. Fields of tool calls are `tool_name`, `tool_use_id`, `tool_input`; the ask and call of an event that may not have one are null.

Notes on what the 12 emitted events do with the loop's events:

- `stop_failure` fires on `turn.ended` with state `failed`, `exhausted` or `canceled` (the loop has no `timed_out` state: a timeout is a failure or an exhausted budget). `model.failed` is not a second firing: its error is in `error`.
- `permission_request` and `permission_denied` fire for both ways a person is asked: `permission.*` (`via: permission`) and a call held for approval (`via: tool_approval`). The own graph raises the second; `permission.*` comes from the CLI harnesses.
- `post_tool_use_failure` fires on `tool.result` of a call that ended `failed`; a denied call is `permission_denied`.
- `message_display` fires on `message.appended` of an assistant message; `model.generated` is the same answer and does not fire it twice.
- `task_completed` fires only for a job that settles while its turn still runs (the loop announces no other).
- `session_start` fires from the first turn of a session (`session.created`), at the start of the turn; its `resume` and `branch` sources are pending. `session_end` fires when a session is closed or deleted (outside a turn): `session.state_changed` is not an end, a turn that waits for a person only suspends the session.

## Observe and gate

**Observe**: `dispatcher.emit(event, payload)` returns at once and never throws. Each observe hook has a bounded queue (100) of its own and a timeout (5 s); the hook runs off the caller's stack, in order per hook, and a hook that throws, times out or overflows its queue is counted and recorded, never a failure of the turn. A turn waits at its end at most 250 ms for deliveries still queued, so their records land on the turn.

**Gate**: `await dispatcher.gate(event, payload)` runs the gate hooks of the event and returns one verdict. The observe hooks of the event are queued too, with the payload as it came. Gate hooks run in registration order (the host's shared dispatcher first, then the agent's, then the run's):

- the **first `block` wins** and the hooks after it do not run;
- **modifications chain**: a hook's `modified_input` or `modified_output` replaces the payload field the event declares (`tool_input`, `tool_response`, `prompt`) and the next hook sees it; only `gate_modify` events take a modification;
- otherwise the strictest wins: `block` over `ask` over `allow`; `defer` (or returning nothing) is no opinion; an empty decision allows;
- **failure policy**: a hook that throws, times out or answers with something that is not a decision follows its `failure`: `closed` (the default of a gate) blocks with a reason naming the hook, `open` lets the call through and goes on to the next hook;
- **`continue`** at `stop` and `subagent_stop` asks the turn not to stop, with the decision's `reason` as the instruction; after `maxContinues` (3) in a row the turn stops and the verdict says `continueCapped`;
- a turn may invoke at most `maxInvocationsPerTurn` (200) hooks; past it a closed gate blocks and an observer is skipped (`stats().capped`);
- a hook's own work does not fire hooks: while a handler runs, `emit` and `gate` do nothing (`stats().suppressed`).

The verdict (`HookVerdict`) has `decision` (`defer` when no hook had an opinion), `reason`, `blockedBy`, `modifiedInput`, `modifiedOutput`, `additionalContext` (the hooks' texts, joined), `continue`, `continueCapped`, `ran`. No gate is wired into the loop yet: `RunTools`, the approval node, `Close`, the send path, `Summarize` and the subagents do not ask. The event agents add each point; see "Adding an event". Code that calls `dispatcher.gate(...)` or `step.hooks.gate(...)` gets the whole behaviour above, recorded.

## The decision

One JSON shape (`HookDecisionSchema`), for an in-process function today and a command's stdout or an HTTP answer later:

```json
{ "decision": "allow | block | ask | defer",
  "reason": "text the model or the person sees",
  "modified_input": {}, "modified_output": "...",
  "additional_context": "text added to the context",
  "continue": true }
```

All fields are optional. `modified_input` is an object (a tool's input) or a string (a prompt).

## What is recorded

Every invocation leaves events in the turn: `hook.started` (hook id, event, kind `observe` or `gate`), then `hook.completed` (the decision, `null` for an observer; milliseconds) or `hook.failed` (the error, whether it timed out, whether its policy blocked, milliseconds). They are `observe` events (`AiAgentEventKind.HookStarted`, `HookCompleted`, `HookFailed`): the feed and the trace carry them and nothing commits them. Observe hooks run side by side, so the lines of one hook keep their order and the lines of two hooks interleave. A call outside a turn (a session closed) has no turn to record on.

## The in-process API

On an agent (`AiAgent`, from `@agent-harness/agent`), for every run from the next one on:

```ts
const id = agent.onHook("post_compact", (payload) => audit(payload));            // observe
agent.gate("pre_tool_use", (payload) => ({ decision: "block", reason: "no" }), { matcher: "bash", timeoutMs: 2000 });
agent.offHook(id);
agent.useHooks(dispatcher);   // a shared dispatcher: its hooks run before the agent's own; null stops sharing
```

`onHook` and `gate` take `{ id?, matcher?, timeoutMs?, failure? }`; the matcher is an exact name, a glob (`mcp_*`) or a list. The same two methods are on a run (`agent.request(...).onHook(...)`, attached before it starts) and run after the agent's. A hook may name its event in PascalCase. A gate on an observe event, a matcher on an event with no matcher field, a duplicate id and an event that is not one are refused when registered.

On the host, `createHost({ hooks })` takes a `HookDispatcher` you built and share, or a list of hooks to register on a new one. It is `env.hooks`, which always holds the built-in hooks (below) ahead of any you give; the turn runner installs it on the agent of each turn (`agent.useHooks(env.hooks)`) and tells the run whom the payloads are about (`session_id`, `tenant`, `turn_id`).

A node of the loop reaches the turn's hooks as `step.hooks` (`TurnHooks`): `step.hooks.emit(HookEvent.PostCompact, fields)` and `await step.hooks.gate(HookEvent.PreToolUse, fields)` fill the base fields, validate the payload against the event's schema (a payload that does not fit is logged and skipped, or deferred for a gate), and record. With no hooks `step.hooks` does nothing.

## Built-in hooks

The host always registers the guards it owns as hooks (`packages/host/src/BuiltinHooks.ts`, `BUILTIN_HOOKS`), instead of special cases in the loop. Only the host mints a built-in: `builtinHook(input)` (`packages/agent/src/hooks/Dispatcher.ts`) is the one way, every entry of `BUILTIN_HOOKS` goes through it, and `register` ignores a `builtin: true` on a plain object (such a hook is ordinary and counts against the cap). `tests/guards/BuiltinMint.test.ts` keeps `builtin: true` and `builtin:` ids out of every other package. They run ahead of every hook a person added (so a later hook sees what a guard left), fail closed, and do not count against `maxInvocationsPerTurn`. Each names, by its matcher, the calls that invoke it; a call it does not match never reaches it.

| Id | Event | Matcher | What it does |
|---|---|---|---|
| `builtin:secret_path_guard` | `pre_tool_use` | the shell tools (`HIGH_RISK_TOOLS.shell`: `bash`, `shell`, `exec*`, an MCP server's `*___bash` ...) | a command that names a place of secrets (`.env`, a key, `.ssh`, also `HEAD:.env`) answers `ask`: the call takes the approval route in every mode, a folder given with full access or a standing yes for the tool does not skip it, and no model judges it. Native PowerShell metadata inspection of a worktree marker follows the normal permission mode. The shell-risk check reads an unquoted backslash path both as a separator (PowerShell, cmd) and as an escape (Git Bash), and the path hooks read a Git Bash drive path (`/c/work`) as `c:/work`, so the same command gets the same refusal whichever shell kind the `bash` tool runs. |
| `builtin:ui_install_gate` | `pre_tool_use` | `ui_plugin_write` op `install` | installing a UI plugin always answers `ask`, with a reason that names the plugin and the version: the call takes the approval route in every mode. Verified in the agent's `Approval.ts`: a hook's `ask` marks the call forced, and a forced call skips the allow verdict of `bypass_permissions` (full access), autonomous mode and Auto decide (`auto`), the decision model's check and a standing approval; a test proves it for this tool (`tests/agent/PermissionSafety.test.ts`) |
| `builtin:ui_protected_paths` | `pre_tool_use` | the file tools that write (`file_write`, `move_file`), the shell tools and `ui_plugin_write` op `scaffold` | a call whose path (or, for a shell tool, command text or `cwd`) is the live plugins folder (`AGENT_HARNESS_UI_PLUGINS_DIR`, or any path with a `ui-plugins` segment) is blocked, and the reason says to author in a workspace folder and install with `ui_plugin_write` op `install`. This is a text match, not a sandbox: a shell command can build the path at run time and slip past it. What protects the folder is that a plugin is served only while its integrity hash (written by the installer, after the validator and a person's approval) matches its files |
| `builtin:protected_paths` | `pre_tool_use` | the file tools that write and the shell tools | a call that names a protected path (`PROTECTED_PATHS` in `BuiltinHooks.ts`: `Scopes.ts`, `Permissions.ts`, `FilePaths.ts`, `ShellRisk.ts`, `BuiltinHooks.ts`, `tests/guards/`, the golden manifests (`tests/golden/support/Manifest.ts`, `tests/golden/harness/HarnessManifests.test.ts`), `scripts/Golden.ts`, `config/agents/`, `.github/`, the auth code (`packages/plugin-auth/src/`, `apps/agent-harness-api/src/Auth.ts`, `packages/agent/src/tools/Auth.ts`), the secrets plugin, the sidecar launch code and the self-edit policy `config/self-edit.policy.yaml`) answers `ask` unless the effective run mode is `bypass_permissions` (Full access). Explicit ask and deny rules still decide in the normal approval pipeline; secret and plugin guards retain their own decisions. When `AGENT_HARNESS_MAIN_CHECKOUT` is set, a path, command text or `cwd` inside that folder (a sibling `agent-harness-worktrees` folder is not) is blocked: a self-editing agent works only in its worktree. Honest limit: bash is not a sandbox, this is a text match, and a command that builds the path at run time or uses a relative path slips past it |
| `builtin:secret_scrub` | `post_tool_use` | every tool | a result with something that looks like a secret (`scrubPatterns`, docs/SECRETS.md) comes out with `modified_output`, each hit `[secret:detected:<kind>]`; the hook's record says how many and which kinds |

`post_tool_use` runs after the screen of resolved values (`[secret:<name>]`, `ScreenedRuntime`) and before the result enters the context. A new guard (PII, a path rule) is another entry of `BUILTIN_HOOKS` with its own matcher. The issue-first guard is no longer a built-in: it is the bundled plugin `issue-gate` (see "Plugin hooks").

## Plugin hooks

A plugin adds a hook with `registerHook(ctx, spec)` (`@agent-harness/kernel`), which writes to the `hooks` registry; the host copies each entry to its shared dispatcher (`packages/host/src/PluginHooks.ts`, `dispatcher.registerPlugin`). The capability is `hooks_observe` for an observer and `hooks_gate` for a gate (a gate also covers an observer); with no grant the registration throws `capability_denied` and nothing is registered (docs/PLUGIN_CAPABILITIES.md).

- **Example.** The proof plugin `capability-sample` registers the gate `plugin:capability-sample:acme_scrub` on `post_tool_use` with the narrow matcher `sample_*`; it scrubs a secret shape core does not know (docs/PLUGIN_CAPABILITIES.md, "Proof: the capability sample").
- **Id.** The registry id is `plugin:<row>:<id>`. A plugin cannot use a `builtin:` id: the prefix of its id is replaced, so `builtin:secret_scrub` becomes `plugin:<row>:secret_scrub`. `builtin` in the spec is dropped; only the host mints it.
- **Order.** Built-ins, then plugin hooks in install order (the registry's order), then the hooks of an agent and of a run. A built-in `block` runs before a plugin `ask` and wins.
- **Allow is defer.** A plugin's `allow` counts as `defer`: it never lifts a built-in's `ask` or `block`. A plugin's `ask` is an ask, forced like a built-in's (every mode, a standing approval does not skip it). A plugin's `block` blocks, and the reason names the plugin.
- **Modify.** A plugin's `modified_input` or `modified_output` makes the built-in gates run again on the changed payload (at most 3 times in one gate call; later changes are ignored), so a plugin cannot slip past a guard. `builtin:secret_scrub` runs last on the final output.
- **Fail closed.** A plugin's gate that throws, times out or answers with a non-decision blocks, whatever `failure` it asked for. An observer fails open.
- **Timeouts.** 2 s by default, at most 5 s (the spec's larger value is capped).
- **Budget.** A plugin may invoke 50 hooks per turn (`maxPluginInvocationsPerTurn`), counted apart from the global 200; only calls the hook's matcher matched count. Over it a gate blocks (closed) and an observer is skipped; the skip is not a failure for the breaker.
- **Breaker.** After 5 failures in a row (`pluginBreakerThreshold`) the plugin's hooks are disabled: a gate blocks, with a reason that names the plugin and says its gate is disabled; an observer is skipped, with no verdict. The breaker closes again only when a person re-enables the plugin; `dispatcher.pluginStatus(plugin)` tells invocations, failures and `disabled`, and `dispatcher.enablePlugin(plugin)` turns them on again.
- **Cancel.** `Host.cancelTurn` calls `dispatcher.cancelTurn(turnId)`: a plugin hook's answer that arrives after it is discarded (a `defer`, nothing recorded). The mark goes at `endTurn`.
- **Script tools gate.** The script tools plugin registers the gate hook `plugin:script-tools:script_tool_gate` (grant `hooks_gate`, narrow matcher `tool_write`, `tool_run`, `script___*`). A `tool_write` with op `create` or `update` always asks; a run of a tool whose trust is `needs_approval` asks. Built-ins run first, so a built-in `block` wins over this ask. A host without the plugin has no gate and no script tools.
- **Unmount.** When the plugin unmounts, is disabled or reloads, the registry removes its entries and the host calls `unregister` for each and `unregisterPlugin` when none is left; an answer still on its way is dropped.
- **Host lookups.** The handler's second argument has `lookups`: read-only `getIssue`, `listIssues`, `getSession` and `getProject` for the payload's session (its tenant and bound project only). Each call needs `hooks_observe` or `hooks_gate`, else `capability_denied`. No write is offered (a future write needs `access: write`). See docs/PLUGIN_CAPABILITIES.md, "Host lookups".
- **Global kill.** `createHost({ pluginHooks: false })` runs no hook of a plugin that is not bundled and refuses its new registrations at the dispatcher. Default: on.
- **`issue_before_delegation` is now the bundled plugin `issue-gate`** (`packages/plugin-issue-gate`, hook id `plugin:issue-gate:issue_before_delegation`). It declares `hooks_gate`, matches the catalog assignments (`agent_*`) and reads the issue and the session through `call.lookups`: an assignment may leave `issue` out; a given one that is not a positive integer, unknown in the chat's project or closed is blocked, and the reason says to create the issue with `issue_write` (op `create`); a chat with no project is not checked; a lookup that fails blocks. The `issue` argument itself comes from the same plugin (`delegate_options`, docs/PLUGIN_CAPABILITIES.md). A plugin gate with an open breaker blocks every assignment: the gate fails closed. A subagent given an issue then works it: assigned and `in_progress` when it starts, `in_review` with its result as a comment when it finishes, a comment only when it fails or is stopped (`DelegateIssues.ts`).

Turn tools for plugins are built: see "Turn tools" in [PLUGIN_CAPABILITIES.md](PLUGIN_CAPABILITIES.md). Gate rule: a gate with an open breaker blocks, an observer is skipped, and a built-in `block` runs before a plugin `ask` and wins ("Foundation rules" there). Not built: worker isolation and the native bridge (docs/specs/2026-12-17-plugin-capabilities-plan.md).

## The bridge

`HookBridge` is a sink on the turn's emitter (the agent installs it): for each loop event it asks the descriptors that read that kind (`fromLoop`, in the event's own file) for the payload fields and fires the event through `step.hooks`, stamped with the loop event's own `at` and `seq`, queued. The session part (`packages/sessions/src/Hooks.ts`) builds `session_start` from the `session.created` a first turn writes, handed to the run to fire once its sink exists, and `session_end` from `updateSession` to `closed` and `deleteSession`. So after a merge the 12 emitted events fire for every agent and every session turn that has a hook.

## Adding an event: one file per event

Every event has its own file in `packages/agent/src/hooks/events/<PascalName>.ts`, already created for all 35. The registry (`events/index.ts`) lists them all, so an event agent edits only its own file, its own emitter and its own tests:

1. **Refine the payload** in your file: the schema is strict, built with `hookPayload(HookEvent.X, { ... })`; add the fields the emitter really knows, no invented ones; set `status` to `emitted` when the emitter exists, and set `source` (the loop kinds, or the place), `matcherField` and, for a `gate_modify` event, `modifies` (the payload fields `modified_input` and `modified_output` replace).
2. **Build the emitter or the deciding point** where the descriptor's `source.place` says. Call `step.hooks.emit(HookEvent.X, fields)` for an observe event; for a gate, `const verdict = await step.hooks.gate(HookEvent.X, fields)` and act on `verdict.decision`, `modifiedInput`, `modifiedOutput`, `additionalContext`, `continue`. A recorded decision that changes an input or an output must keep the original in the `hook.*` event (the stored context holds the modified value).
3. If a loop event already carries it, add `fromLoop(event)` to the descriptor and list the kinds in `source.kinds`: the bridge then fires it with no other code.
4. **Test it**: the payload of the event through a scripted turn, one behaviour per test, cases of one rule in a table; for a gate, the block, the modification and the failure policy. The catalogue guard (`tests/agent/HookCatalogue.test.ts`) checks the file exists, the name is snake_case and spelled once, the base fields are there, the matcher and modified fields are payload fields, and the source names real kinds.
5. Do not touch another event's file, the dispatcher or the index; a change to those is the foundation's.

## Not built yet

Session hook notifications and commands are available in [Settings](NOTIFICATIONS.md#session-hooks). The general HTTP handler, config-file hook registry, session-type filtering, hook explain and doctor, and vendor-native hook adapters remain in the plan.
