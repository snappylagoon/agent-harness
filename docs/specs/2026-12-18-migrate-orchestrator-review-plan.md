# Migrate the orchestrator delegation and task review onto the plugin seams

Status: Steps r0 to r3 built; r4 (host test and app-tier step file) written, not run; r5 (docs) done. The benchmark and the default flip are deferred. Updated 2026-12-18

This plan was written against `dev` after the plugin-capabilities work. It was updated against `dev` after the merge of the plugin foundation fixes (`2026-12-18-plugin-foundation-fixes-plan.md`, steps f0 to f10). The repo has no `GLOSSARY.md`. The plan uses the terms of `docs/ISSUES.md`, `docs/PLUGIN_CAPABILITIES.md` and `docs/AGENTS.md`. Every `file:line` cite below was read again on `dev` at `12d52752`. Each step starts by reading the code again, because lines move.

## Goal

Move the orchestrator delegation behaviour and the task review behaviour out of core and into plugins, where a plugin seam exists and the move is safe. Prove each move with one shared table run against both sides, as step w7 did for `issue_before_delegation`. Say plainly which parts stay in core and why.

The plan says which parts move now (on `hooks`, `turnTools`, lookups and `events`), which need a new registry and with what contract, and which stay in core and why.

The short answer: almost all of the review behaviour stays in core, because it runs inside the transaction of the sub-agent runner. One piece needs a new seam and then moves: the options of a delegation (the `issue` and `task_folder` arguments). One piece needs a refactor in core first: the review-run rules have no single owner today.

## What the foundation fixes closed

| Foundation step | Effect on this plan | State |
|---|---|---|
| f0: an open breaker blocks a gate | `issue-gate` is a gate. With an open breaker it now blocks every `agent_*` call, with the reason `plugin issue-gate gate disabled by the circuit breaker: re-enable the plugin` (`packages/agent/src/hooks/Dispatcher.ts:545`). Before f0 the call went through with no verdict. The budget counts matched calls only (50 per turn). See "A blocked delegation" below. | CLOSED. No work here. |
| f1: `plugin.audit` scope and `plugins.audit.list` | A refused `delegates` registration is recorded by the existing `onCapabilityDenied` path. A person reads it with `plugins.audit.list`. | CLOSED. Nothing to build. |
| f2: one capability rule | `capabilities` absent means the legacy `contribute_*` set. `capabilities` present means exactly the list (`packages/kernel/src/CapabilityCtx.ts:65-79`). `tools-issues` now declares `capabilities: [PluginCapability.ContributeTools]` (`packages/plugin-tools/src/Issues.ts`). `issue-gate` declares `[HooksGate]` only (`IssueGate.ts:54`), so it must add `delegate_options` or its registration is refused. | CLOSED for `tools-issues` (the old r3 line "declare `contribute_tools`" is deleted). OPEN for `issue-gate` (step r3). |
| f3: per-call grant check, bounded cleanup | Applies to turn tools. A `delegates` entry runs at turn start, so it needs no per-call check. Its call is bounded by the same constants. | CLOSED. Reuse the constants. |
| f4: optional `list` and the `tools.enabled` filter | Concerns turn tools only. A delegate tool is not a plugged tool, so the filter does not apply to it. | CLOSED. Not used. |
| f5: `plugin.<id>.changed` refreshes the app | `issue-gate` publishes no event. The options show at the next turn start. | CLOSED. Not used. |
| f6: trust from the row source | The new capability needs one tier row (`Trust.ts:64` is the model). A `marketplace` or `agent` row asks. | CLOSED. r1 adds one row. |

Still open and named by the foundation plan (gap 17): "no `delegates` registry". This plan builds it.

### A blocked delegation (f0, re-checked)

- A closed breaker: the gate decides with `issueGateDecision`. An unknown or closed `issue` gives `there is no issue #N in this project: create the issue with issue_write (op create), then delegate with its number as \`issue\`` (`IssueGate.ts:15,43`).
- An open breaker: every matched call is blocked, with an `issue` or without. The reason names the plugin and says the gate is disabled. It does not say how to fix a task.
- The `delegates` registry is not a hook, so the breaker does not touch it. The schema can show `issue` while the gate blocks every call. This is fail closed and needs no code. r5 adds one sentence to `docs/HOOKS.md`. The block texts are not changed.

## What exists today

### The plugin seams (built)

- Registry keys: `hooks` and `turnTools` are in `REGISTRY_KEYS` (`packages/kernel/src/Services.ts:37`). There is no `delegates` key. The loops over the keys are in `packages/kernel/src/Boot.ts:625,805,839`.
- A registry write is gated by capability: `REGISTRY_CAPABILITY` maps `tools`, `turnTools`, `skills`, `agents`, `commands`, `ui` and `prompts` to a capability (`CapabilityCtx.ts:54-62`). Hooks are gated by `requireHookCapability` (`:212`).
- Capability rule (f2): absent means `LEGACY_CAPABILITIES` (`CapabilityCtx.ts:68-75`), present means exactly the list. One warning per bundled plugin that omits the field (`:78`).
- `ENFORCED_CAPABILITIES` (`CapabilityCtx.ts:34-`) lists the capabilities the kernel enforces. A new capability must be added there. The tier table row for `turn_tools` is `Trust.ts:64`. The scope row is `Capabilities.ts:46`.
- Kill stages are `hooks`, `turn_tools`, `services` (`packages/kernel/src/Kill.ts:13-16`). No production code calls `registerKillStage` (`Boot.ts:672` is the only definition; only the kill tests call it). So the `hooks` and `turn_tools` stages have no handler today, and the unmount removes the entries.
- Hook lookups are read-only: `getIssue`, `listIssues`, `getSession`, `getProject` (`packages/kernel/src/HookLookups.ts:46-49`). No lookup reads a setting, a link or a job.
- Turn tools: a factory gets `TurnServices` (`sessionId`, `turnId`, `signal`, `log`) and nothing else (`Services.ts:71-76`). The host builds them in `registryAgentSource` (`packages/host/src/Host.ts:1449-1463`). The constants are `TURN_TOOLS_TIMEOUT_MS` 2000, `TURN_TOOLS_MAX_TIMEOUT_MS` 5000 and `TURN_TOOLS_CLEANUP_TIMEOUT_MS` 5000 (`packages/host/src/PluginTurnTools.ts:18-21`).
- Plugin events: `ctx.pluginEvents` only. A subscriber never gets `session_id` in an `issue.*` payload (`docs/ISSUES.md:108`).

### The proof that is built: `issue-gate`

- The plugin is `packages/plugin-issue-gate/src/IssueGate.ts`. It injects `hooks`, declares `hooks_gate` (`:52-55`), registers one `pre_tool_use` gate with the matcher `agent_*` (`:56-65`) and decides in the pure function `issueGateDecision` (`:20-49`).
- The matcher repeats the host constant `CATALOG_DELEGATE_PREFIX` (`packages/host/src/BoundAgent.ts:149`). The plugin cannot import the host, so a test keeps the two equal (`IssueGate.ts:13`, `tests/host/IssueGatePlugin.test.ts:66-68`).
- The plugin is wired in these places: the package, `BUNDLED_MODULES` (`apps/agent-harness-api/src/Modules.ts:54,125`), the consumer list (`apps/agent-harness-api/src/ConsumerPlugins.ts:27`), three plugin files (`config/plugins.yaml:153`, `config/plugins.desktop.yaml:79`, `config/plugins.consumer.yaml:35`), the tsconfig paths (`tsconfig.base.json:61`) and `tests/guards/dependencies-recorded.json:160`.
- One decision table runs against the plugin: `tests/host/IssueGatePlugin.test.ts` (decision function at `:56-64`, real dispatcher path at `:70-110`).
- Golden G62 runs the live host with the `issues` and `issue-gate` rows (`tests/golden/projects/OrchestratorIssueFlow.golden.test.ts:74-75`). Its gate check calls `issueGateDecision` directly, with no model (`:128`). The hook path in the live dispatcher is proved by `IssueGatePlugin.test.ts`, not by G62.

### The delegation options (core)

- The delegate tool schema is `delegateSchemaOf` (`packages/agent/src/Delegates.ts:203-216`). It adds `issue` when `delegate.issue` is set, `task_folder` when `delegate.taskFolder` is set and `model` when `validateModel` is set (`:212`). `required` is `["task","issue"]` only for `issue: "required"` (`:213`).
- `invoke` refuses a malformed `issue` with `invalid_input` (`Delegates.ts:287-288`) and reads the number at `:415`.
- The host builds the catalog delegates for each turn. `registryAgentSource` calls `catalogDelegates(...)` with `project === null ? null : "optional"` (`Host.ts:1426`, the project binding is read at `:1400`). `catalogDelegates` sets `issue` and `taskFolder: "optional"` together (`BoundAgent.ts:159`, the object at `:173`). `catalogDelegates` is synchronous.
- So a project chat offers `issue` and `task_folder`, and a chat with no project offers neither. The choice is a host rule, not a plugin rule.
- Two host tests call `catalogDelegates` directly: `tests/host/ProjectChat.test.ts:191,207` (the last one passes the `issue` parameter) and `tests/host/SessionAgents.test.ts:120`.
- The model-facing strings `ISSUE_PROPERTY` (`Delegates.ts:185`) and the `invalid_input` text (`:288`) are evidence-gated. The block texts in `issue-gate` repeat the same advice (`IssueGate.ts:15`).

### The review behaviour (core, sessions package)

| Piece | Where |
|---|---|
| Review-run detection: an `in_review` issue makes the delegation a review run | `packages/sessions/src/services/DelegateIssues.ts:52`, used at `packages/sessions/src/services/SessionSubAgents.ts:215` |
| Review brief and its use | `DelegateIssues.ts:73-94`, `SessionSubAgents.ts:262-269` |
| `reviewer` link and comment at review start, in the runner's unit of work | `DelegateIssues.ts:154-167`, `SessionSubAgents.ts:288-290` |
| Settle of a finished child turn (a review run never moves the issue) | `DelegateIssues.ts:112-127`, called at `SessionSubAgents.ts:380` |
| Review request attribute `review="requested"`, derived at read time | `DelegateIssues.ts:192-212`, read in `packages/sessions/src/services/SessionJobs.ts:170,417`, attribute text `packages/agent/src/tools/Jobs.ts:65,179` |
| Rounds cap (2) and reviewed agent (`builder`) | `DelegateIssues.ts:57,60`; the cap is used only at `:207` |
| Setting read (`delegation.review`) | `DelegateIssues.ts:170-180`, `packages/sessions/src/SettingsLadder.ts:384-387`, schema `packages/sessions/src/records/Settings.ts:183-186,209`, constants `packages/core/src/DelegationReview.ts:5-9`, explain `packages/host/src/Explain.ts:166` |
| Tool `issue_review` and its guard (label `issue=N`, issue `in_review`) | `packages/sessions/src/IssueTools.ts:318-340`, description `:112-114` |
| Close refusal `issue_review_required` | `packages/sessions/src/services/Issues.ts:223-231`, code `packages/core/src/ErrorCodes.ts:188` |
| Issue links (`origin`, `worker`, `reviewer`), table `issue_links` | `docs/ISSUES.md:11,47` |
| Reviewer agent: tools `bash`, `issue_read`, `issue_review`, `agent_session`, `agent_ask_parent`, no `issue_write` | `config/agents/reviewer.agent.yaml:13-15` |

### The issue tools (already a plugin mount)

The `issues` plugin (`tools-issues`, rows at `config/plugins.yaml:148`, `config/plugins.desktop.yaml:76`, `config/plugins.consumer.yaml:32`) mounts the three tools in the `tools` registry (`packages/plugin-tools/src/Issues.ts`). It declares `contribute_tools` (f2) and gives the predicate `reviewRequired` to the service.

### Tests and guards that touch this behaviour

- Review rules: `tests/sessions/ReviewRun.test.ts` (a table of the attribute rules at `:135-147`), `DelegationReview.test.ts`, `IssueTools.test.ts`, `Issues.test.ts`, `tests/host/Config.test.ts`, `tests/agents/ShippedAgents.test.ts`.
- Evidence rows `reviewer_agent_instructions`, `issue_review_description`, `delegate_review_requested` (`tests/guards/evidence-gate.json:30-32`); report `docs/specs/reports/2026-12-17-orchestrator-review-built-not-benchmarked.md` ("Built, not benchmarked"). Golden G62 "Orchestrator issue flow" (`tests/golden/support/Titles.ts:52`), tier live.

## The two bugs of the first draft, re-checked

| Bug | Verdict on `dev` | Evidence |
|---|---|---|
| 1. Any delegate on an `in_review` issue counts as a review run | REAL, not fixed | `isReviewRun` reads only `issue.state` (`DelegateIssues.ts:52`). The runner calls it with no check of the agent (`SessionSubAgents.ts:215`). An explorer or a builder on an `in_review` issue gets the review brief (`:262-269`), a `reviewer` link and a comment (`:289`), and uses one round. |
| 2. Two review runs can start together | REAL, not fixed | A review start changes no state. The link key is `(issue_id, role, session_id, turn_id)` (`docs/ISSUES.md:11`), and each child has its own session. So two delegations on one `in_review` issue write two `reviewer` links. No lock exists. |

A third fact makes both worse. The cap of 2 rounds is used only to decide the attribute (`DelegateIssues.ts:207`). The runner never refuses a third review run. A person or a model can start as many as it likes. No foundation step touched this code (`git log` of the five files shows no change after the review commit `383c0c11` and the gate commit `d20c6420`).

r0 states the current behaviour in the reducer table (rows marked "kept"). A fix is open question 3, default (a): keep.

## Design

### Principle

A piece moves when all three conditions hold:

1. A plugin can reach what it needs through an existing, gated seam.
2. The move does not split one invariant across two owners.
3. The move does not put a plugin inside a transaction that core owns.

If one condition fails, the piece stays in core, or a new seam is proposed first.

### Decision table

| Piece | Decision | Reason |
|---|---|---|
| Hook `issue_before_delegation` | Already moved | Built in w7. Lessons are below. |
| Options of a delegation: `issue`, `task_folder` on the catalog delegate tools (`Host.ts:1426`, `BoundAgent.ts:173`) | Needs a new seam: the `delegates` registry | No seam lets a plugin change what a delegate tool takes. Hooks see a call, not the tool schema. |
| Schema building, `issue` check and `issue` pass-through in `Delegates.ts` | Stays in core | It is the tool contract. A plugin only turns the option on. The file is not edited. |
| Model-facing texts `ISSUE_PROPERTY`, the `invalid_input` text, the block texts | Stays in core | Evidence gate. |
| Review run (detection, brief, `reviewer` link, settle) | Stays in core | It runs in the unit of work of the sub-agent runner. Detail below. |
| Review-run rules (the five sites) | Refactor in core: one owning reducer | AGENTS.md: keep transitions in one owning pure function. |
| `review="requested"` attribute | Stays in core | It is built when a job result is read, inside the sessions transaction. No lookup offers the data. |
| Close refusal `issue_review_required` | Stays in core | It is a transition invariant of the issue state machine. |
| Tool `issue_review` | Stays as a `tools` registry tool of the `issues` plugin | A turn tool gives no gain today. |
| Tools `issue_read`, `issue_write` | Stay as they are | Already a plugin mount. |
| Setting `delegation.review` | Stays in core | The settings ladder is a typed schema. No seam lets a plugin add a setting (foundation gap 15). |
| Issue links, table `issue_links`, bus events `issue.*` | Stay in core | Storage and the transactional bus. |
| Reviewer agent file and its instructions | Stays in `config/agents/` | A shipped catalog agent. |
| Events seam | Nothing moves | The `issue.*` payload has no `session_id`, by design (`docs/ISSUES.md:108`). |

### Why the review run stays in core

The review run is not a separate agent. It is the normal delegate path with one variation, chosen by the state of the issue (`SessionSubAgents.ts:215`). Five facts keep it in core:

1. **One transaction.** The runner creates the child session, binds the project, starts the child turn, writes the `reviewer` link and the comment, and commits once (`SessionSubAgents.ts:221-299`). The link needs the child turn id, so it is written after `startTurn` (`:260`) and before `commit` (`:299`). A plugin has no handle to this unit of work. The `issues` plugin opens its own unit of work, so a link written there is not atomic with the child turn.
2. **The model-call boundary.** The review run starts a turn with a model, a budget and the lead's model (`SessionSubAgents.ts:258-260`). No seam lets a plugin start a turn or a delegate, and this plan does not add one (foundation gap 17).
3. **Settle after the turn.** The end of the child turn calls `settleOf` with the review flag (`SessionSubAgents.ts:380`, `DelegateIssues.ts:112-127`). This is a runner event, not a bus event.
4. **Read-time derivation.** The attribute is computed inside the job-result read (`SessionJobs.ts:170`) with the session's own unit of work.
5. **Privacy.** The sessions of the origin and the worker travel in the brief. Plugin lookups return no session ids of other sessions by design.

### Why the close refusal stays in core

The rule: while `delegation.review` is `reviewer`, an agent that closes an `in_review` issue is refused with `issue_review_required`; the review run and a person may close it (`docs/ISSUES.md:88`, `Issues.ts:223-231`). A gate on `issue_write` would cover one entry only (the service also refuses `issues.update`), would split one invariant from the `issue_review` path (`reviewRun: true`, `IssueTools.ts:334,338`) and would need a lookup for the setting. The `issues` plugin already gives the predicate `reviewRequired` to the service: the plugin gives data, the service owns the invariant.

### Why `issue_review` stays a `tools` tool

Only the `reviewer` lists `issue_review` (`reviewer.agent.yaml:14`), and the guard refuses at call time (`IssueTools.ts:322-331`). A turn-tool factory would read storage at each turn start to save one refusal. No change. Revisit when a second per-session tool needs the same offer rule.

### The `delegates` registry (new seam): exact contract

The seam lets a plugin adjust the options of the catalog delegates that the host offers. It cannot add a delegate and cannot change safety fields. It is add-only.

**Kernel (`packages/kernel`), step r1.** New file `packages/kernel/src/Delegates.ts`. New key `delegates` in `REGISTRY_KEYS` (`Services.ts:37`), a `DelegatesRegistry` class (like `TurnToolsRegistry`, `Services.ts:191-195`), a typed member of the cordis `Context` (like `Services.ts:123`) and a row in `REGISTRY_SERVICES` (`Services.ts:335`).

```ts
/** What the host tells the plugin about one offer. It never holds a tenant, a caller, a config or a definition. */
export interface IDelegateOfferScope {
  readonly sessionId: string;        // the lead's session
  readonly projectId: string | null; // the lead's bound project; null: no project
  readonly agentId: string;          // the catalog id of the delegate
  readonly leadId: string | null;    // the catalog id of the lead agent
}

/** The patch. Strict: an unknown key is refused at register and dropped at run. */
export interface IDelegateOptions {
  readonly issue?: "optional" | "required";
  readonly taskFolder?: "optional";
}

export interface IDelegatesEntry {
  /** Catalog ids this entry applies to; "*" (default) means every catalog delegate. */
  readonly agents?: readonly string[] | "*";
  /** Called once per delegate per turn start (not per call). Returning nothing leaves the options as they are. */
  readonly options: (scope: IDelegateOfferScope, signal: AbortSignal) => IDelegateOptions | undefined | Promise<IDelegateOptions | undefined>;
}
```

The first draft had a `DelegateOption` constant for the argument names. It is dropped: the names stay in `packages/agent/src/Delegates.ts`. The only new wire strings are `delegate_options` and `delegates`.

A plugin registers with `registerDelegateOptions(ctx, { id, agents, options })`, exported from `packages/kernel/src/index.ts`. The id is forced to `plugin:<row>:<id>`, as for hooks and turn tools (`docs/PLUGIN_CAPABILITIES.md`, "Hooks (w2)" and "Turn tools (w4)").

**Capability.** One new name, `delegate_options`, in the Intercept group of `PluginCapability` (`packages/kernel/src/Capabilities.ts:12-13`), unscoped (a row beside `Capabilities.ts:46`). It is added to:

- `REGISTRY_CAPABILITY` as `delegates: PluginCapability.DelegateOptions` (`CapabilityCtx.ts:54-62`);
- `ENFORCED_CAPABILITIES` (`CapabilityCtx.ts:34-`);
- the tier table as `delegate_options: intercept` (`Trust.ts:64`). That is auto for `bundled`, ask for `user`, `marketplace` and `self_edited`.

Without a grant the registry throws `capability_denied`. `contribute_tools` does not suffice. The audit trail (f1) records the refusal.

**Kill stage.** The first draft added `KillStage.Delegates`. That is now a recommendation to skip it. No production code registers a handler for any stage (see "The plugin seams"), and the unmount removes the entries. r1 tests the removal at unmount. Add a stage only if the owner wants the plugin kill to name it (then it is an add to `Kill.ts:13-16`, still r1).

**Host (`packages/host`), step r2.** New file `packages/host/src/PluginDelegates.ts`, with the shape of `PluginTurnTools.ts`:

| Rule | Value |
|---|---|
| When it runs | At turn start, inside `registryAgentSource`, before `catalogDelegates` (`Host.ts:1426`). `catalogDelegates` is synchronous and `options` may be async. So the host folds first: for each id in `catalogLeadOf(bound).delegates` it builds a map `id -> IDelegateOptions`. `catalogDelegates` then takes a synchronous `optionsOf(id)` that reads the map. |
| Who may contribute | The owner is live, declares `delegate_options`, and (under the global kill `pluginHooks: false`) is bundled. Else skipped. Same test as `PluginTurnTools.ts`. |
| Order | Install order of the registry. |
| Merge | Field by field. `issue`: `required` beats `optional` beats absent. `taskFolder`: `optional` or absent. No plugin can lower what another set. |
| Timeout | 2 s per call, hard maximum 5 s (the constants of `PluginTurnTools.ts:18-19`). |
| Fail closed | A throw, a timeout or a bad result adds nothing for that delegate, and the reason is logged as `plugin:<id>`. The turn does not fail. Adding nothing means fewer arguments on the tool, never fewer safeguards. |
| Never-list | A plugin cannot set `name`, `description`, `agent`, `agentId`, `background`, `maxRunning`, `instructions` or `validateModel`. They are not keys of `IDelegateOptions`. |
| Narrow scope | The scope has the four fields above. The host reads `projectId` from the binding it already read (`Host.ts:1400`). |
| Fallback in r2 | A pure function `hostDefaultOptions(scope)` in `PluginDelegates.ts`: `projectId === null ? {} : { issue: "optional", taskFolder: "optional" }`. It is used when no plugin contributes. r3 deletes it. |

**Core change in `catalogDelegates`, step r2.** The last parameter `issue: "optional" | null` (`BoundAgent.ts:159`) becomes `optionsOf: (agentId: string) => IDelegateOptions`. The object at `BoundAgent.ts:173` spreads `issue` and `taskFolder` from it. `packages/agent/src/Delegates.ts` does not change. The three direct callers in tests (`ProjectChat.test.ts:191,207`, `SessionAgents.test.ts:120`) are updated in r2 in the same commit.

**What the plugin does, step r3.** `issue-gate` changes to `inject: ["hooks", "delegates"]` and `capabilities: [PluginCapability.HooksGate, PluginCapability.DelegateOptions]` (`IssueGate.ts:53-54`). It adds one registration beside the hook: for a scope with a non-null `projectId`, return `{ issue: "optional", taskFolder: "optional" }`. The plugin that checks a given `issue` now also owns the argument. Without the row, a delegate takes neither argument. The host says so in the docs, with the same sentence as for the missing guard (`docs/PLUGINS.md:315`).

**Why one plugin owns both.** The gate and the argument are one behaviour: "a delegation may name a task". A user who turns the plugin off gets no argument and no gate. Two plugins could leave a gate with no argument. Open question 2 asks whether `task_folder` belongs to a projects plugin.

**Not built.** A `resultNotes` member (the review attribute) and a way to add a delegate. Both need lookups that do not exist and touch evidence-gated text.

### Capabilities declared

`issue-gate`: `hooks_gate` and `delegate_options` (r3). `tools-issues`: `contribute_tools` (done by f2). Both are `bundled`, so grants are automatic; with no grant nothing is registered. A `delegate_options` entry never needs `hooks_gate`.

### The review-run state machine

Today the rules are spread over `DelegateIssues.ts:52,112,192`, `SessionSubAgents.ts:215,380`, `IssueTools.ts:318-340` and `Issues.ts:223-231`. AGENTS.md asks for one owning pure function. The owner is a new function `reviewStep(state, event)` in `packages/sessions/src/services/ReviewRun.ts`, with the setting and the round count passed in. The sites call it. The issue state itself stays with `ISSUE_TRANSITIONS` and `IssueService` (`packages/core/src/Issues.ts`, `docs/ISSUES.md:18-27`). No new issue state is added.

**Review phase.** A discriminated union, `ReviewPhase`, derived from the issue state, the `reviewer` link count and the setting. It is never stored (no new column). Use the `as const` enum-object pattern for the phase names.

| Phase | Meaning | Data in the member |
|---|---|---|
| `none` | No review is pending. The issue is not `in_review`, or the setting is `off`, or the finished agent was not `builder`. | none |
| `requested` | The issue is `in_review`, the setting is `reviewer`, a `builder` finished, and fewer than 2 `reviewer` links exist. The result carries `review="requested"`. | `rounds` |
| `running` | A review run was started on the issue and its child turn has not ended. | `rounds`, `reviewerSession` |
| `waiting_person` | The issue is `in_review` and no review is requested: setting `off`, or 2 rounds used, or a non-builder result. | `rounds` |
| `closed` | The reviewer said `complete`. | none |
| `sent_back` | The reviewer said `incomplete`. The issue is `in_progress`. | `rounds` |

**Events.** Each is a fact that happened.

| Event | Source |
|---|---|
| `worker_finished` | `settleOf` after a completed worker turn (`DelegateIssues.ts:117-119`) |
| `review_started` | a delegation on an `in_review` issue (`SessionSubAgents.ts:215`) |
| `verdict_complete`, `verdict_incomplete` | `issue_review` (`IssueTools.ts:334,338`) |
| `review_ended_badly` | the review turn failed, was stopped, ran out of budget or was suspended (`DelegateIssues.ts:120-126`) |
| `agent_close_attempt` | an agent moves an `in_review` issue to `closed` (`Issues.ts:223-231`) |
| `person_close` | a person closes it |

**Transition table.**

| From | Event | Guard | To | Effect |
|---|---|---|---|---|
| `none` | `worker_finished` | setting `reviewer`, agent `builder`, `rounds < 2` | `requested` | issue `in_review`; result carries the attribute |
| `none` | `worker_finished` | otherwise | `waiting_person` | issue `in_review` |
| `requested` | `review_started` | none | `running` | `reviewer` link and comment; state and assignee unchanged |
| `waiting_person` | `review_started` | none | `running` | same (kept: the runner checks neither the setting nor the agent nor the round count; bugs 1 and 2) |
| `running` | `review_started` | none | `running` | kept: a second link and a second round (bug 2) |
| `running` | `verdict_complete` | caller label `issue=N`, issue `in_review` | `closed` | issue `closed`, reason `completed` |
| `running` | `verdict_incomplete` | same guard, `text` given | `sent_back` | comment with findings; issue `in_progress`; assignee unchanged |
| `running` | `review_ended_badly` | `rounds < 2` | `requested` | comment; issue stays `in_review` |
| `running` | `review_ended_badly` | `rounds >= 2` | `waiting_person` | comment; issue stays `in_review` |
| `requested`, `running`, `waiting_person` | `agent_close_attempt` | setting `reviewer`, not a review run | same phase | refused with `issue_review_required` |
| `requested`, `running`, `waiting_person` | `agent_close_attempt` | setting `off` | `closed` | allowed (today's behaviour) |
| any | `person_close` | none | `closed` | allowed; a person is never refused |
| `sent_back` | `worker_finished` | none | as the first two rows | a new `worker` link; the round count is unchanged |
| any | `verdict_*` with a wrong label, wrong number or wrong state | none | same phase | refused with `issue_review_refused` |

**Notes on the table.**

- A failed or stopped review still counts as a round, because the `reviewer` link is written at the start (`DelegateIssues.ts:154-167`) and the round count is the number of such links (`:206`). The table keeps this behaviour. Test it.
- A duplicate delivery of the same turn writes no second link: the unique key is `(issue_id, role, session_id, turn_id)` (`docs/ISSUES.md:11`).
- A stale event does nothing: a verdict on an issue that is no longer `in_review` is `issue_review_refused`.
- A setting that flips while a review runs does not stop the run. The attribute is derived at read time.
- Cancellation: a stopped lead does not stop the job (`docs/AGENTS.md`, "Background"). A stopped review job gives `review_ended_badly`.

**Owner.** `packages/sessions` owns the machine. A plugin never owns it.

## Lessons from the `issue-gate` migration

- One pure decision function, one shared table, run against the host default (r2) and then the plugin (r3). Delete the default in the same step as the move.
- A plugin cannot import the host. The plugin returns options and needs no host constant. The `agent_*` prefix is already a documented duplicate: add no other.
- A plugin that declares capabilities gets exactly those (f2). r3 declares `delegate_options`. Test that with no grant nothing is registered.
- A host built without the row has no argument. Say so in the docs, as for the guard.

## Steps

Each step is one observable behaviour with its tests and docs. Prefix `r`.

| Step | Behaviour | Packages | Tests | Size | Depends on | Scope |
|---|---|---|---|---|---|---|
| r0 | One owning reducer for the review run: `reviewStep` and `ReviewPhase`; the sites call it. No change in behaviour (bugs 1 and 2 are kept and stated). | `sessions` | One table test of the transition table, with the boundary rows (round 1 and 2, label, state, setting, the two bug rows). | S | none | BUILD NOW |
| r1 | `delegates` registry in the kernel: key, `registerDelegateOptions`, capability `delegate_options`, tier row, enforced list. Nothing uses it. | `kernel` | One registry gate test: no grant gives `capability_denied`; the id prefix is forced; the entries leave at unmount. | M | none | BUILD NOW |
| r2 | Host `PluginDelegates.ts` (fold, async, then sync `optionsOf`) and the new parameter of `catalogDelegates`. `hostDefaultOptions` stays as the fallback. | `host` | One fold table: required beats optional, order, timeout, throw, unmount, global kill, never-list keys dropped, and the default rows. | M | r1 | BUILD NOW |
| r3 | `issue-gate` declares `delegate_options` and registers the rule. The same table runs against the plugin. `hostDefaultOptions` is deleted. | `plugin-issue-gate`, `host` | The shared table (plugin side), the default-closed test (no grant, no argument), the existing `IssueGatePlugin` table unchanged. | S | r2 | BUILD NOW |
| r4 | Live and packaged proof that a project chat's delegate tool has `issue` and `task_folder` and a chat with no project has neither. | `tests`, `scripts` | Host test on the fake provider; app tier step in the style of G50 and G51. | S | r3 | WRITTEN, NOT RUN |
| r5 | Docs and the skill note: `PLUGIN_CAPABILITIES.md`, `PLUGINS.md`, `ISSUES.md`, `HOOKS.md`, `AGENTS.md`, `HOST.md`. | `docs` | `bun run docs:check` is the owner's run. | S | r3 | BUILD NOW |

Order: r0 and r1 start together (they share no file). r2, r3 and r5 follow in order. r4 is written after r3 and is not run.

## Tests and guards

### G62 must stay green

G62 uses the `issues` and `issue-gate` rows (`OrchestratorIssueFlow.golden.test.ts:74-75`) and its model delegates with an `issue` number, so after r3 the argument must come from the plugin. The G62 file already lists the row. The swarm does not run G62; the owner runs `bun run golden --only=G62`.

### Shared table, core versus plugin

1. r2 adds the table over `delegateOptionsFor(scope)` in `tests/host/`, run against `hostDefaultOptions`.
2. r3 runs the same table against the `issue-gate` registration through a live kernel (as `IssueGatePlugin.test.ts:70-110` does).
3. r3 deletes `hostDefaultOptions` and its rows in the same step.

| Scope | Expected options |
|---|---|
| project bound, any catalog agent | `issue: optional`, `taskFolder: optional` |
| no project | none |
| a second plugin sets `issue: required` | `required` wins |
| a plugin returns an unknown key | key dropped, logged |
| a plugin throws or times out | none added, turn goes on |
| plugin unmounted or killed | none added at the next turn |
| global kill, plugin not bundled | none added |

### Guards

- `tests/guards/CapabilityHome.test.ts` and `CapabilityDefaultClosed.test.ts` read the new capability. `tests/guards/` is on the plugin never-list: the swarm does not edit it. If a guard fails, the owner decides.
- `tests/guards/StateMachineGuards.test.ts` scans production sources for a hand-made state machine (`tests/guards/StateMachine.ts`). The `reviewStep` code must follow the `as const` enum plus discriminated union rule so that it passes. A new guard entry is the owner's decision and is deferred (Open question 5).
- `bun run test:guards` and `bun run docs:check` are the owner's final run.

## Evidence gate

AGENTS.md ("Evidence gate") guards system prompts, agent instructions, tool descriptions, the meter line and the fixed text of a note. The texts this plan touches are the reviewer instructions (`reviewer_agent_instructions`), the `issue_review` description (`issue_review_description`, `IssueTools.ts:112-114`), the note `review="requested"` (`delegate_review_requested`, `Jobs.ts:65`), the orchestrator instructions (`orchestrator_agent_instructions`, `evidence-gate.json:10`), `ISSUE_PROPERTY` and the `invalid_input` text (`Delegates.ts:185,288`). Rules:

1. Steps r0 to r5 keep every guarded text byte for byte. No new report is needed. `tests/guards/EvidenceGate.test.ts` proves it. Do not move a guarded text between files.
2. The `delegate_options` rule adds no model-facing text.
3. The review behaviour is still "Built, not benchmarked". The default of `delegation.review` stays `off`. A flip of the default or an orchestrator text change needs the report first (step s6 of the review plan).
4. A later pairing gate (Open question 3) would add a block text and needs a report and a row `issue-gate/<id>` first.

## Packaged-app risks

Read `docs/BUNDLE_CONTRACT.md` and the skill `bundle-safety` before r3 and r4. No new package, so no new wiring (`Modules.ts:54,125` and the three plugin files already hold `issue-gate`). The `options` function is registered in code, so the "plain data only" rule for plugin options does not apply. The registry list is walked in loops (`Boot.ts:625,805,839`): r4 proves the new key in a bundle with `scripts/BundledGrepProof.ts` (not run by the swarm). If `config/plugins.desktop.yaml` loses the `issue-gate` row, the app shows delegate tools with no `issue` argument. The schema is rebuilt at each turn start, so a new option shows at the next turn.

## Docs to update (step r5)

| Page | Change |
|---|---|
| `docs/PLUGIN_CAPABILITIES.md` | Capability row `delegate_options` (Intercept group), tier row, a section "Delegate options (r1)", the `issue-gate` proof paragraph (it now declares two capabilities), status lines |
| `docs/PLUGINS.md` | The `issue-gate` section (`:313-319`): it also supplies the `issue` and `task_folder` arguments |
| `docs/ISSUES.md` | Agent tools and Review run: which part is a plugin and which is core; the "Not built yet" text; the two known review-run behaviours (bugs 1 and 2) |
| `docs/HOOKS.md` | In the `issue-gate` paragraph (`:149`): the argument comes from the same plugin; an open breaker blocks every delegation |
| `docs/AGENTS.md` | "Issues optional" and "Offering the catalog": who turns the `issue` argument on |
| `docs/HOST.md` | `catalogDelegates` and the `PluginDelegates` source, if the page lists them |
| `docs/specs/2026-12-17-plugin-capabilities-plan.md`, `docs/specs/2026-12-17-orchestrator-delegation-review-plan.md` | Status lines only |

The owner adds the index row for this spec in `docs/specs/README.md`. The swarm does not edit it.

## Risks

1. **The seam is small and has one user.** If the owner prefers to keep the rule in core, stop after r0. Nothing else depends on r1 to r5.
2. **A host with no `issue-gate` row loses the argument.** Same trade as w7, documented.
3. **Bugs 1 and 2 are real and kept** by r0 (Open question 3). The first verdict closes the issue; a second review run is refused (`issue_review_refused`).
4. **A merge field can widen what a plugin sees.** The patch holds only `issue` and `taskFolder`. A new key needs its own review against the never-list.
5. **The scope field `projectId`.** A `marketplace` plugin with `delegate_options` would learn project ids. The tier is ask (Open question 4).
6. **Hook order and the schema.** The gate runs at call time, the options at turn start. A project unbound between the two gives a call with an `issue` and no project: the gate allows it (`IssueGate.ts:34-36`) and the runner reads no issue (`SessionSubAgents.ts:195-212`). Keep it and test it once.
7. **An open breaker blocks every delegation (f0).** The schema still shows the arguments. This is fail closed.
8. **Step s6 of the review plan is not built.** The orchestrator may ignore `review="requested"`; the task then stays `in_review` as with `off`.

## Out of scope

The review benchmark and prompt text; a flip of the `delegation.review` default; a seam that starts a turn, a delegate or a review run; a plugin settings seam; moving `IssueService`, `issue_links` or the issue events; moving the reviewer agent; a `resultNotes` member; adding a delegate from a plugin; worker isolation (w9); the native bridge (w8); UI of the board.

## Open questions

Each has a recommended default. The owner may accept all defaults.

1. **Build the `delegates` registry at all?** Default: yes (r1 to r3, r5 after r0). Fall back to stopping after r0 if the owner values the small surface more.
2. **Does `task_folder` belong with `issue`?** Default: yes, one patch, to keep behaviour equal.
3. **Tie the review run to the `reviewer` agent, and cap the rounds at start?** Options: (a) keep; (b) a gate in `issue-gate` (adds block text, needs a report first); (c) a check in the runner. Default: (a), recorded in the r0 table. If the owner wants a fix, (c).
4. **May a non-bundled plugin hold `delegate_options`?** Default: the tier table says ask. Tighten to bundled-only in v1 if project ids in the scope worry the owner.
5. **Does the state-machine guard need an entry for `reviewStep`?** Default: no entry now. Deferred to the owner (`tests/guards/` is on the plugin never-list).
6. **Add `KillStage.Delegates`?** Default: no (no stage has a production handler; the unmount removes the entries).
7. **Later:** a `resultNotes` member; `issue_review` as a turn tool once a second per-session tool exists; a `GLOSSARY.md`. Default: no change now.

## Scope for the implementation swarm

### Build now

| Step | Build | Reason |
|---|---|---|
| r0 | yes | Core only. No dependency. No change in behaviour. |
| r1 | yes | Kernel only. Nothing uses it yet. |
| r2 | yes | Needs r1. |
| r3 | yes | Needs r2. Deletes the host default. |
| r5 | yes | Docs. Starts after r3. |

### Deferred, and why

| Item | Reason |
|---|---|
| r4 (live and packaged proof) | Write the host test and the app tier step, but do NOT run them. The live tier needs SSO and a paid run; the packaged proof needs a bundle build. The owner runs them. |
| Review prompt benchmark (step s6), any flip of `delegation.review` default | Evidence gate and a paid run. |
| A state-machine guard entry, any edit of `tests/guards/` | `tests/guards/` is on the plugin never-list. The owner decides. |
| A fix for bugs 1 and 2 | Open question 3. The default keeps the behaviour. |
| `KillStage.Delegates` | Open question 6. |
| Rows in `docs/specs/README.md` | The owner adds the index row. |

### Files each step owns

A file has one owner. Another step may not edit it. If a step needs a change in a file it does not own, it stops and reports.

| Step | Creates | Edits (sole owner) |
|---|---|---|
| r0 | `packages/sessions/src/services/ReviewRun.ts`; `tests/sessions/ReviewStep.test.ts` | `packages/sessions/src/services/DelegateIssues.ts`, `SessionSubAgents.ts`, `Issues.ts`; `packages/sessions/src/IssueTools.ts`. `tests/sessions/ReviewRun.test.ts` only to remove a row that the new table covers. |
| r1 | `packages/kernel/src/Delegates.ts`; `tests/kernel/PluginDelegates.test.ts` | `packages/kernel/src/Capabilities.ts`, `CapabilityCtx.ts`, `Trust.ts`, `Services.ts`, `index.ts` |
| r2 | `packages/host/src/PluginDelegates.ts`; `tests/host/PluginDelegates.test.ts` | `packages/host/src/Host.ts`, `packages/host/src/BoundAgent.ts`; `tests/host/ProjectChat.test.ts` and `tests/host/SessionAgents.test.ts` (only the `catalogDelegates` calls) |
| r3 | none | `packages/plugin-issue-gate/src/IssueGate.ts`; `packages/host/src/PluginDelegates.ts` (delete `hostDefaultOptions`); `tests/host/PluginDelegates.test.ts` (delete the default rows, add the plugin run); `tests/host/IssueGatePlugin.test.ts` only if the default-closed test needs a row |
| r4 | `tests/host/DelegateSchema.test.ts`; one app tier step file under `tests/golden/` | written only; not run |
| r5 | none | the pages in "Docs to update" |

Shared files, one owner only:

- `packages/host/src/Host.ts` and `packages/host/src/BoundAgent.ts`: r2 only. r3 must not edit them. This is why the fallback lives in `PluginDelegates.ts`, which r3 edits after r2 merged.
- `packages/host/src/PluginDelegates.ts`: r2 creates it. r3 edits it after the r2 merge. They never run at the same time.
- `packages/agent/src/Delegates.ts`: no step edits it. The schema and the texts do not change.
- `packages/kernel/src/*`: r1 only. r2 and r3 import from it and edit none of it.
- `packages/sessions/src/*`: r0 only.
- `docs/*`: r5 only. Steps r0 to r3 write no doc, so the pages do not collide.
- `tests/guards/*`, `docs/specs/README.md`, `tests/golden/projects/OrchestratorIssueFlow.golden.test.ts`, `tests/guards/evidence-gate.json`: no step.

r0 and r1 run in parallel. r2 starts after r1 merges. r3 starts after r2 merges. r5 starts after r3 merges. r4 starts after r3 merges and shares no file with r5.

### Minimal tests

| Step | One focused test | Run by the swarm |
|---|---|---|
| r0 | `bun test tests/sessions/ReviewStep.test.ts` (the transition table), plus `tests/sessions/ReviewRun.test.ts` as the regression check of the files r0 edits | yes, these files only |
| r1 | `bun test tests/kernel/PluginDelegates.test.ts` | yes |
| r2 | `bun test tests/host/PluginDelegates.test.ts`, plus the two host test files whose calls changed | yes |
| r3 | `bun test tests/host/PluginDelegates.test.ts tests/host/IssueGatePlugin.test.ts` | yes |
| r4 | none run | no |
| r5 | none | no; the owner runs `bun run docs:check` |

G62 must stay green but the swarm does not run it. No full `bun test`. No whole-suite run. The owner runs `bun run test:guards`, `bun run docs:check` and `bun run golden --only=G62` at the end.

### What a verifier checks by grep

| Step | Check |
|---|---|
| r0 | `reviewStep` is defined once in `packages/sessions/src/services/ReviewRun.ts`. `isReviewRun` and the `MAX_REVIEW_ROUNDS` test are called from it (or through it) and are not repeated in `SessionSubAgents.ts`. No file outside `packages/sessions` and `tests/sessions` changed. No new string in `evidence-gate.json`. |
| r1 | `delegate_options` appears once in `Capabilities.ts` as the enum value, once in `Trust.ts`, once in `CapabilityCtx.ts` (twice: `REGISTRY_CAPABILITY` and `ENFORCED_CAPABILITIES`). `"delegates"` is in `REGISTRY_KEYS` and `REGISTRY_SERVICES`. No other package imports from the new file in this step. |
| r2 | `catalogDelegates` has the `optionsOf` parameter and no `issue: "optional" | null`. `Host.ts` calls the fold before `catalogDelegates`. The never-list names (`maxRunning`, `background`, `validateModel`, `instructions`) are not keys of `IDelegateOptions`. `packages/agent/src/Delegates.ts` has no diff. |
| r3 | `hostDefaultOptions` has no match in `packages/` or `tests/`. `IssueGate.ts` contains `DelegateOptions` in `capabilities` and `delegates` in `inject`. `Host.ts` and `BoundAgent.ts` have no diff in this step. `ISSUE_GATE_MATCHER` and the block texts are unchanged. |
| r4 | The new test files exist and name no live model in the fast tier. No step id was added to a golden manifest. |
| r5 | `docs/PLUGIN_CAPABILITIES.md` contains `delegate_options` and the two bug notes are in `docs/ISSUES.md`. No page outside "Docs to update" changed. `docs/specs/README.md` has no diff. |
