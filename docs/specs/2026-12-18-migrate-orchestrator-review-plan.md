# Migrate the orchestrator delegation and task review onto the plugin seams

Status: Proposed, 2026-12-18 (nothing built)

This plan was written against `dev` after the merge of the plugin-capabilities work. It does not use a `GLOSSARY.md` (the repo has none); it uses the terms of `docs/ISSUES.md`, `docs/PLUGIN_CAPABILITIES.md` and `docs/AGENTS.md`. Each line number was read on `dev` today. Each step starts by reading the code again.

## Goal

Move the orchestrator delegation behaviour and the task review behaviour out of core and into plugins, where a plugin seam exists and the move is safe. Prove each move with one shared table run against both sides, as step w7 did for `issue_before_delegation`. Say plainly which parts stay in core and why.

The plan answers three questions:

1. Which parts move now, on `hooks`, `turnTools`, lookups and `events`.
2. Which parts need a new registry, and what is its exact contract.
3. Which parts stay in core, and the reason for each.

The short answer: almost all of the review behaviour stays in core, because it runs inside the transaction of the sub-agent runner. One piece needs a new seam and then moves: the options of a delegation (the `issue` and `task_folder` arguments). One piece needs a refactor in core first: the review-run rules have no single owner today.

## What exists today

### The plugin seams (built)

- Registry keys: `hooks` and `turnTools` are in `REGISTRY_KEYS` (`packages/kernel/src/Services.ts:37`). There is no `delegates` key.
- A registry write is gated by capability: `REGISTRY_CAPABILITY` maps `tools`, `turnTools`, `skills`, `agents`, `commands`, `ui` and `prompts` to a capability (`packages/kernel/src/CapabilityCtx.ts:54-62`). Hooks are gated by `requireHookCapability`.
- A bundled plugin that declares no `capabilities` is treated as declaring every `contribute_*` capability (`packages/kernel/src/CapabilityCtx.ts:112-123`). The plugin `tools-issues` declares none (`packages/plugin-tools/src/Issues.ts:49-52`).
- Kill stages are `hooks`, `turn_tools`, `services` (`packages/kernel/src/Kill.ts:13-16`).
- Hook lookups are read-only: `getIssue`, `listIssues`, `getSession`, `getProject` (`packages/kernel/src/HookLookups.ts:41-60`). The issue view has `id`, `number`, `title`, `status`, `body`. The session view has `id`, `title`, `projectId`. No lookup reads a setting, a link or a job.
- Turn tools: a factory gets `TurnServices` (`sessionId`, `turnId`, `signal`, `log`) and nothing else (`packages/kernel/src/Services.ts:70-85`). The host unions them into the turn at `packages/host/src/Host.ts:1446-1461`.
- Plugin events: `ctx.pluginEvents` only. A subscriber never gets `session_id` in an `issue.*` payload (`docs/ISSUES.md:108`).

### The proof that is built: `issue-gate`

- The plugin is `packages/plugin-issue-gate/src/IssueGate.ts`. It injects `hooks`, declares `hooks_gate` (`:52-55`), registers one `pre_tool_use` gate with the matcher `agent_*` (`:56-67`) and decides in the pure function `issueGateDecision` (`:20-47`).
- The matcher repeats the host constant `CATALOG_DELEGATE_PREFIX` (`packages/host/src/BoundAgent.ts:149`). The plugin cannot import the host, so a test keeps the two equal (`packages/plugin-issue-gate/src/IssueGate.ts:13`).
- The plugin is wired in six places: the package (`packages/plugin-issue-gate/package.json`), `BUNDLED_MODULES` (`apps/agent-harness-api/src/Modules.ts:54,125`), the consumer list (`apps/agent-harness-api/src/ConsumerPlugins.ts:27`), three plugin files (`config/plugins.yaml:153`, `config/plugins.desktop.yaml:79`, `config/plugins.consumer.yaml:35`), the tsconfig paths (`tsconfig.base.json:61`) and `tests/guards/dependencies-recorded.json:160`.
- One decision table runs against the plugin: `tests/host/IssueGatePlugin.test.ts`. It exports the decision function and uses it directly (`:12,58`).
- Golden G62 runs the live host with the `issues` and `issue-gate` rows (`tests/golden/projects/OrchestratorIssueFlow.golden.test.ts:72-76`). Its gate check calls `issueGateDecision` directly, with no model (`:120-135`). The hook wiring in the live dispatcher is proved by `tests/host/IssueGatePlugin.test.ts:77-106`, not by G62.

### The delegation options (core)

- The delegate tool schema is `delegateSchemaOf` (`packages/agent/src/Delegates.ts:203-215`). It adds `issue` when `delegate.issue` is set, `task_folder` when `delegate.taskFolder` is set and `model` when `validateModel` is set. `required` is `["task","issue"]` only for `issue: "required"` (`:213`).
- `invoke` refuses a malformed `issue` with `invalid_input` (`packages/agent/src/Delegates.ts:286-288`) and reads the number at `:415`.
- The host builds the catalog delegates for each turn. `registryAgentSource` calls `catalogDelegates(...)` with `project === null ? null : "optional"` (`packages/host/src/Host.ts:1420-1424`). `catalogDelegates` sets `issue` and `taskFolder: "optional"` together (`packages/host/src/BoundAgent.ts:159-176`, the object at `:173`).
- So a project chat offers `issue` and `task_folder`, and a chat with no project offers neither. The choice is a host rule, not a plugin rule.
- The model-facing strings `ISSUE_PROPERTY` (`packages/agent/src/Delegates.ts:188`) and the `invalid_input` text (`:288`) are evidence-gated. The block texts in `issue-gate` repeat the same advice (`IssueGate.ts:15`).

### The review behaviour (core, sessions package)

| Piece | Where |
|---|---|
| Review-run detection: an `in_review` issue makes the delegation a review run | `packages/sessions/src/services/DelegateIssues.ts:52`, used at `packages/sessions/src/services/SessionSubAgents.ts:215` |
| Review brief and its use | `DelegateIssues.ts:73-94`, `SessionSubAgents.ts:264-268` |
| `reviewer` link and comment at review start, in the runner's unit of work | `DelegateIssues.ts:154-167`, `SessionSubAgents.ts:271-286` |
| Settle of a finished child turn (a review run never moves the issue) | `DelegateIssues.ts:112-127` |
| Review request attribute `review="requested"`, derived at read time | `DelegateIssues.ts:192-212`, read in `packages/sessions/src/services/SessionJobs.ts:170,417`, attribute text `packages/agent/src/tools/Jobs.ts:65` |
| Rounds cap (2) and reviewed agent (`builder`) | `DelegateIssues.ts:57,60` |
| Setting read (`delegation.review`) | `DelegateIssues.ts:170-180`, `packages/sessions/src/SettingsLadder.ts:384-387`, schema `packages/sessions/src/records/Settings.ts:185`, constants `packages/core/src/DelegationReview.ts:5-9`, explain `packages/host/src/Explain.ts:166` |
| Tool `issue_review` and its guard (label `issue=N`, issue `in_review`) | `packages/sessions/src/IssueTools.ts:318-340`, description `:112-114` |
| Close refusal `issue_review_required` | `packages/sessions/src/services/Issues.ts:225-230`, code `packages/core/src/ErrorCodes.ts:187` |
| Issue links (`origin`, `worker`, `reviewer`), table `issue_links` | `docs/ISSUES.md:11,45-49` |
| Reviewer agent: tools `bash`, `issue_read`, `issue_review`, `agent_session`, `agent_ask_parent`, no `issue_write` | `config/agents/reviewer.agent.yaml:11-16` |

### The issue tools (already a plugin mount)

- The `issues` plugin (`tools-issues`) mounts the three tools in the `tools` registry. Its code is thin: it builds the runtimes with `issueTools(...)` from `@agent-harness/sessions` and registers them (`packages/plugin-tools/src/Issues.ts:49-80`).
- The one link into the review setting is the predicate `reviewRequired`, which the plugin gives to the service (`packages/plugin-tools/src/Issues.ts:66-73`).
- The rows are in the three plugin files (`config/plugins.yaml:148`, `config/plugins.desktop.yaml:76`, `config/plugins.consumer.yaml:32`).

### Tests and guards that touch this behaviour

- Review rules: `tests/sessions/ReviewRun.test.ts`, `tests/sessions/DelegationReview.test.ts`, `tests/sessions/IssueTools.test.ts`, `tests/sessions/Issues.test.ts`, `tests/host/Config.test.ts`, `tests/agents/ShippedAgents.test.ts`.
- Evidence rows for the review texts: `reviewer_agent_instructions`, `issue_review_description`, `delegate_review_requested` (`tests/guards/evidence-gate.json:30-32`). The report is `docs/specs/reports/2026-12-17-orchestrator-review-built-not-benchmarked.md`. Its status is "Built, not benchmarked".
- Golden G62 is "Orchestrator issue flow" (`tests/golden/support/Titles.ts:52`), tier live.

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
| Options of a delegation: `issue`, `task_folder` on the catalog delegate tools (`Host.ts:1423`, `BoundAgent.ts:173`) | Needs a new seam: the `delegates` registry | No seam lets a plugin change what a delegate tool takes. Hooks see a call, not the tool schema. |
| Schema building, `issue` check and `issue` pass-through in `Delegates.ts` | Stays in core | It is the tool contract. A plugin only turns the option on. |
| Model-facing texts `ISSUE_PROPERTY`, the `invalid_input` text, the block texts | Stays in core (text owner is unchanged) | Evidence gate. A move that keeps the bytes needs no new report. |
| Review run (detection, brief, `reviewer` link, settle) | Stays in core | It runs in the unit of work of the sub-agent runner. Detail below. |
| Review-run rules (the five sites) | Refactor in core: one owning reducer | AGENTS.md: keep transitions in one owning pure function. Today they are in five files. |
| `review="requested"` attribute | Stays in core (a later seam is an open question) | It is built when a job result is read, inside the sessions transaction, from the setting, the links and the issue. No lookup offers these. A hook or an event cannot change a result text. |
| Close refusal `issue_review_required` | Stays in core | It is a transition invariant of the issue state machine. A hook would split it. Detail below. |
| Tool `issue_review` | Stays as a `tools` registry tool of the `issues` plugin | A turn tool gives no gain today. Detail below. |
| Tools `issue_read`, `issue_write` | Stay as they are | Already a plugin mount. The code uses `IssueService` and `SessionRefused` of the sessions package. |
| Setting `delegation.review` | Stays in core | The settings ladder is a typed schema with a UI, an explain view and a guard. No seam lets a plugin add a setting. |
| Issue links and table `issue_links`, bus events `issue.*` | Stay in core | Storage and the transactional bus. They are not plugin data. |
| Reviewer agent file and its instructions | Stays in `config/agents/` | A shipped catalog agent. The orchestrator lists it in `delegates`. Moving a file gains nothing today. |
| Events seam (`events_subscribe`) | Nothing moves | The `issue.*` payload has no `session_id` and no link role, by design (`docs/ISSUES.md:108`). A subscriber cannot judge a review. |

### Why the review run stays in core (the model-call boundary and sessions)

The review run is not a separate agent. It is the normal delegate path with one variation, chosen by the state of the issue (`SessionSubAgents.ts:215`). Five facts keep it in core:

1. **One transaction.** The runner creates the child session, binds the project, starts the child turn, writes the `reviewer` link and the comment, and commits once (`SessionSubAgents.ts:220-286`). The link needs the child turn id, so it is written after `startTurn` and before `commit` (comment at `:271`). A plugin has no handle to this unit of work. The `issues` plugin opens its own unit of work (`packages/plugin-tools/src/Issues.ts:54-59`), so a review link written there is not atomic with the child turn.
2. **The model-call boundary.** The review run starts a turn with a model, a budget and the lead's model (`SessionSubAgents.ts:255-262`). Starting a turn is core. No seam lets a plugin start a turn or a delegate, and this plan does not add one.
3. **Settle after the turn.** The end of the child turn calls `settleOf` with the review flag (`DelegateIssues.ts:112-127`). This is a runner event, not a bus event.
4. **Read-time derivation.** The attribute is computed inside the job-result read (`SessionJobs.ts:170`) with the session's own unit of work.
5. **Privacy.** The sessions of the origin and the worker travel in the brief. Plugin lookups return no session ids of other sessions by design.

A plugin could only observe the result through events, and the payload omits what a review needs. So nothing moves.

### Why the close refusal stays in core

The rule is: while `delegation.review` is `reviewer`, an agent closing an `in_review` issue is refused with `issue_review_required`; the review run and a person may close it (`docs/ISSUES.md:88`, `packages/sessions/src/services/Issues.ts:225-230`).

A `pre_tool_use` gate on `issue_write` could read `getIssue().status` and block. It is rejected for three reasons:

1. **It covers one entry only.** The service also refuses an agent-as-service call of `issues.update`. A hook sees tool calls only.
2. **It splits one invariant.** The close rule and the `issue_review` path (`reviewRun: true`, `IssueTools.ts:334,338`) must agree. Two owners can drift.
3. **It needs a new lookup.** The setting is not in any lookup view. A new `getSetting` lookup would widen the lookup surface for one use.

The `issues` plugin already supplies the predicate `reviewRequired` to the service. That is the right shape: the plugin gives data, the service owns the invariant.

### Why `issue_review` stays a `tools` tool

A `turnTools` factory could offer `issue_review` only to a review run (label `issue=N`, issue `in_review`). Today the guard refuses at call time (`IssueTools.ts:322-331`). The gain is small:

- An agent sees a tool only if it lists the tool in `tools.enabled`. Only the `reviewer` lists `issue_review` (`config/agents/reviewer.agent.yaml:12`, `docs/AGENTS.md`, "Issues optional"). The orchestrator and builder never see it.
- A factory would read the storage seam at each turn start for every session, to save a refusal in one rare case.
- The factory gets `TurnServices` with no lookups, so it must read the storage seam as the plugin does now.

Decision: no change. Revisit when a second per-session tool needs the same offer rule.

### The `delegates` registry (new seam): exact contract

The seam lets a plugin adjust the options of the catalog delegates that the host offers. It cannot add a delegate and cannot change safety fields. It is add-only.

**Kernel (`packages/kernel`)**

New file `packages/kernel/src/Delegates.ts`. New key `delegates` in `REGISTRY_KEYS` (`Services.ts:37`), a `DelegatesRegistry` class (like `TurnToolsRegistry`, `Services.ts:176-180`) and a typed member of the cordis `Context` (like `Services.ts:108`).

```ts
/** The options a plugin may set on a catalog delegate's tool. Wire strings: one home, this file. */
export const DelegateOption = { Issue: "issue", TaskFolder: "task_folder" } as const;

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

A plugin registers with `registerDelegateOptions(ctx, { id, agents, options })`. The id is forced to `plugin:<row>:<id>`, as for hooks and turn tools (`docs/PLUGIN_CAPABILITIES.md`, "Hooks (w2)" and "Turn tools (w4)").

**Capability.** One new name, `delegate_options`, in the Intercept group of `PluginCapability` (`packages/kernel/src/Capabilities.ts`), unscoped. It is added to `REGISTRY_CAPABILITY` as `delegates: PluginCapability.DelegateOptions` (`CapabilityCtx.ts:54`). Without a grant the registry throws `capability_denied`. Tier row: auto for `bundled`, ask for `user`, `marketplace` and `self_edited`. `contribute_tools` does not suffice.

**Kill stage.** A new `KillStage.Delegates` is added to `KILL_ORDER` after `turn_tools` and before `services` (`packages/kernel/src/Kill.ts:13-16`). It drops the entries of the plugin. The unmount also removes them, as for hooks.

**Host (`packages/host`)**

New file `packages/host/src/PluginDelegates.ts`, with the shape of `PluginTurnTools.ts`:

| Rule | Value |
|---|---|
| When it runs | At turn start, inside `registryAgentSource`, once for each catalog delegate that `catalogDelegates` is about to offer (`Host.ts:1420-1424`). |
| Who may contribute | The owner is live, declares `delegate_options`, and (under the global kill `pluginHooks: false`) is bundled. Else skipped. |
| Order | Install order of the registry. |
| Merge | Field by field. `issue`: `required` beats `optional` beats absent. `taskFolder`: `optional` or absent. No plugin can lower what another set. |
| Timeout | 2 s per call, hard maximum 5 s (same constants as turn tools). |
| Fail closed | A throw, a timeout or a bad result adds nothing for that delegate, and the reason is logged as `plugin:<id>`. The turn does not fail. Adding nothing means fewer arguments on the tool, never fewer safeguards. |
| Never-list | A plugin cannot set `name`, `description`, `agent`, `agentId`, `background`, `maxRunning`, `instructions` or `validateModel`. They are not keys of `IDelegateOptions`. `maxRunning` and `background` guard concurrency and blocking. |
| Narrow scope | The scope has the four fields above. The host reads `projectId` from the same binding as `Host.ts:1397-1400`. |
| Provenance | None needed in v1. The option shows in the tool schema only. |

**Core change in `catalogDelegates`.** The last parameter `issue: "optional" | null` (`BoundAgent.ts:159`) becomes a function `optionsOf(agentId) => IDelegateOptions`. The line at `BoundAgent.ts:173` spreads `issue` and `taskFolder` from it. The agent package (`Delegates.ts`) does not change.

**What the plugin does.** `issue-gate` adds `delegate_options` to its capabilities and one registration: for a scope with a non-null `projectId`, return `{ issue: "optional", taskFolder: "optional" }`. The plugin that checks a given `issue` now also owns the argument. Without the row, a delegate takes neither argument, and the host says so in the docs (the same sentence as for the missing guard in `docs/PLUGINS.md:315`).

**Why one plugin owns both.** The gate and the argument are one behaviour: "a delegation may name a task". A user who turns the plugin off gets no argument and no gate. Two plugins could be turned off one by one and leave a gate with no argument. Open question 2 asks whether `task_folder` belongs to a projects plugin.

**Where else the seam could grow (not built).** A `resultNotes` member to decorate a job result (the review attribute), and a `delegates` list to add a delegate. Both need lookups that do not exist and both touch evidence-gated text. They are named so the contract stays add-only.

### Capabilities declared

| Plugin | Capabilities after the plan | Change |
|---|---|---|
| `issue-gate` | `hooks_gate`, `delegate_options` | adds `delegate_options` (step r3) |
| `tools-issues` (`issues`) | none declared today, so every `contribute_*` is assumed (`CapabilityCtx.ts:112-123`) | declare `contribute_tools` explicitly (step r3) |

Tier is `bundled` for both, so grants are automatic. With no grant nothing is registered (default closed). A `delegate_options` entry never needs `hooks_gate`.

### The review-run state machine

Today the rules are spread over `DelegateIssues.ts:52,112,192`, `IssueTools.ts:318-340` and `Issues.ts:225-230`. AGENTS.md asks for one owning pure function. The owner is a new function `reviewStep(state, event)` in `packages/sessions/src/services/ReviewRun.ts`. The five sites call it. It is a pure function, with the setting and the round count passed in. The issue state itself stays with `ISSUE_TRANSITIONS` and `IssueService` (`packages/core/src/Issues.ts`, `docs/ISSUES.md:18-27`). No new issue state is added (decision 3 of the review plan).

**Review phase.** A discriminated union, `ReviewPhase`, derived from the issue state, the `reviewer` link count and the setting. It is never stored (no new column).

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
| `agent_close_attempt` | an agent moves an `in_review` issue to `closed` (`Issues.ts:225-230`) |
| `person_close` | a person closes it |

**Transition table.**

| From | Event | Guard | To | Effect |
|---|---|---|---|---|
| `none` | `worker_finished` | setting `reviewer`, agent `builder`, `rounds < 2` | `requested` | issue `in_review`; result carries the attribute |
| `none` | `worker_finished` | otherwise | `waiting_person` | issue `in_review` |
| `requested` | `review_started` | none | `running` | `reviewer` link and comment; state and assignee unchanged |
| `waiting_person` | `review_started` | none | `running` | same (the runner does not check the setting: see Risk 3) |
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
- A setting that flips while a review runs does not stop the run. The attribute is derived at read time, so a flip to `off` removes it from results read later.
- Cancellation: a stopped lead does not stop the job (`docs/AGENTS.md`, "Background"). A stopped review job gives `review_ended_badly`.

**Owner.** `packages/sessions` owns the machine. A plugin never owns it. The plugin gives the setting through the predicate (`reviewRequired`) and takes no part in a transition.

## Lessons from the `issue-gate` migration

| Lesson | What this plan does about it |
|---|---|
| One pure decision function, exported and tested with one table, then the plugin wraps it (`IssueGate.ts:20-47,52-67`). | The `delegate_options` rule is a pure function `delegateOptionsFor(scope)`, tested with one table against the host default and then against the plugin. |
| The core entry was deleted in the same step as the move, so there was never a second owner. | r3 deletes the host default in `Host.ts:1423` in the same commit that adds the plugin option. |
| A constant is copied into the plugin because it cannot import the host (`ISSUE_GATE_MATCHER`), and a test keeps both equal. | Shared names go to `@agent-harness/core` (`DelegateOption`) or the kernel. The `agent_*` prefix is already a documented duplicate: do not add another. |
| G62 checks only the decision function. The live hook path is proved in a host test, not in G62. | r4 adds a check of the tool schema in the host test and the app tier, so the argument is proved in a live host and a packaged one. |
| Bundled plugins get grants automatically, and a bundled plugin that declares capabilities gets exactly those. | Declare `delegate_options` and `contribute_tools` explicitly. Test that with no grant nothing is registered. |
| A host built without the row has no guard. This was accepted and documented. | The same sentence is added for the argument. |
| Six wiring sites (package, `BUNDLED_MODULES`, three plugin files, tsconfig, dependency record) must change together. | r3 changes no new package (it extends `issue-gate`), so no site is added. Only the capability line changes. |

## Steps

Each step is one observable behaviour with its tests and docs. Prefix `r`.

| Step | Behaviour | Packages | Tests | Size | Depends on |
|---|---|---|---|---|---|
| r0 | One owning reducer for the review run: `reviewStep` and `ReviewPhase`; the five sites call it. No change in behaviour. | `sessions` | Table test of the transition table above, with the boundary rows (round 1 and 2, label, state, setting). The existing tests stay green and shrink where a rule repeats. | S | none |
| r1 | `delegates` registry in the kernel: key, `registerDelegateOptions`, capability `delegate_options`, kill stage, tier row, parser row. Nothing uses it. | `kernel`, `core` | Registry gate: no grant means `capability_denied`; unknown key refused; id prefix forced; kill order; parser and tier tables; guard `CapabilityHome`. | M | none (w1, w2 and w4 are built) |
| r2 | Host `PluginDelegates.ts` and the new parameter of `catalogDelegates`. The host default (`project ? optional : none`) stays as a fallback when no plugin contributes. | `host`, `agent` (no code change expected) | Fold table: required beats optional, install order, timeout, throw, kill, unmount, global kill, never-list keys dropped. A shared table of expected options run against the host default. | M | r1 |
| r3 | `issue-gate` declares `delegate_options` and registers the rule. The same table runs against the plugin. The host default is deleted. `tools-issues` declares `contribute_tools`. | `plugin-issue-gate`, `plugin-tools`, `host` | The shared table (plugin side), the default-closed test (no grant: no argument), the existing `IssueGatePlugin` table unchanged, G62. | S | r2 |
| r4 | Live and packaged proof that a project chat's delegate tool has `issue` and `task_folder` and a chat with no project has neither. | `tests`, `scripts` | Host test on the fake provider; app tier step in the style of G50 and G51 for the sidecar and the managed desktop bundle. | S | r3 |
| r5 | Docs and the skill note: `PLUGIN_CAPABILITIES.md`, `PLUGINS.md`, `ISSUES.md`, `HOOKS.md`, `AGENTS.md`, `HOST.md`. | `docs` | `bun run docs:check` | S | r3 |

Order: r0 and r1 can start together (they share no file). r2, r3, r4 and r5 follow in order.

Not in the steps: the orchestrator and builder prompt text and the review benchmark (step s6 of the review plan). They are blocked by the paid run and the evidence gate. They do not block r0 to r5.

## Tests and guards

### G62 must stay green

G62 uses the `issues` and `issue-gate` rows (`OrchestratorIssueFlow.golden.test.ts:72-76`). Its model delegates with an `issue` number, so the argument must exist in the live host. After r3 the argument comes from the plugin, so G62 depends on the row `issue-gate`. The G62 file already lists the row, so no edit is expected. Run only the golden tier for this: `bun run golden --only=G62` (AGENTS.md, "Tests: short and focused"). Run the scoped tests of each file while writing it.

### Shared table, core versus plugin

The w7 pattern is reused:

1. r2 adds the table `delegateOptionsFor(scope)` in `tests/host/`, run against the host default.
2. r3 runs the same table against the `issue-gate` registration through a live kernel (as `tests/host/IssueGatePlugin.test.ts:77-106` does).
3. r3 deletes the host default and its table rows in the same step.

Cases of the table (one rule each):

| Scope | Expected options |
|---|---|
| project bound, any catalog agent | `issue: optional`, `taskFolder: optional` |
| no project | none |
| a second plugin sets `issue: required` | `required` wins |
| a plugin returns an unknown key | key dropped, logged |
| a plugin throws or times out | none added, turn goes on |
| plugin unmounted or killed | none added at the next turn |
| global kill, plugin not bundled | none added |

### Tests to delete

- After r3: the host default branch and its test rows. No other test is deleted, because no core rule moves out.
- Nothing in `tests/sessions/ReviewRun.test.ts`, `DelegationReview.test.ts` or `IssueTools.test.ts` is deleted. Rows that repeat a rule that r0 tests at the reducer are removed (AGENTS.md: do not repeat an assertion). Remove only a row that the reducer table covers fully.

### Guards

- `tests/guards/CapabilityHome.test.ts`: the new wire string has one home.
- `tests/guards/CapabilityDefaultClosed.test.ts`: the new registry is closed by default.
- `tests/guards/StateMachineGuards.test.ts` (`tests/guards/StateMachine.ts`): check whether the review reducer needs an entry in the state-machine guard. Read it first (Open question 6).
- Literal guards: `delegate_options`, `issue` and `task_folder` are wire strings. Import them from one home.
- `bun run test:guards` and `bun run docs:check` run at the end.

## Evidence gate

AGENTS.md ("Evidence gate") guards system prompts, agent instructions, tool descriptions, the meter line and the fixed text of a note.

| Text | Row | Does this plan change the bytes? |
|---|---|---|
| Reviewer instructions (`config/agents/reviewer.agent.yaml`) | `reviewer_agent_instructions` | No |
| `issue_review` description (`IssueTools.ts:112-114`) | `issue_review_description` | No |
| Note `review="requested"` (`Jobs.ts:65`) | `delegate_review_requested` | No |
| Orchestrator instructions (`config/agents/orchestrator.agent.yaml`) | `orchestrator_agent_instructions` | No |
| `ISSUE_PROPERTY` and the `invalid_input` text (`Delegates.ts:188,288`) | see the review plan | No |
| Block texts of `issue-gate` | row of w7, if any | No |

Rules for this plan:

1. Steps r0 to r5 keep every guarded text byte for byte. No new benchmark report is needed for them. The guard test `tests/guards/EvidenceGate.test.ts` proves it.
2. A move of a guarded text between files can fail the guard if the guard finds the text by its file. Check how `EvidenceGate.test.ts` finds each text before a move. A change to a guard file is an owner decision (never-list: `tests/guards/`), so the plan avoids moving texts.
3. A plugin-added text is a new guarded text. This plan adds none. The `delegate_options` rule adds no model-facing text: it only turns an argument on. The argument text `ISSUE_PROPERTY` stays in core.
4. The review behaviour is still "Built, not benchmarked". The report says the orchestrator prompt waits for the benchmark. This plan does not change that status. The default of `delegation.review` stays `off`. A flip of the default or any orchestrator text change needs the report first. This is step s6 of the review plan. It is out of scope.
5. If a later step adds a pairing gate (Open question 3), its block text is model-facing text and needs a report and a row `issue-gate/<id>` first.

## Packaged-app risks

Read `docs/BUNDLE_CONTRACT.md` and the skill `bundle-safety` before r3 and r4.

- **No new package, so no new wiring.** `issue-gate` is already in `BUNDLED_MODULES` (`Modules.ts:54,125`) and in the three plugin files. A missing row in a bundle hides the argument, not only the gate. Check the three files again in r3.
- **Registry entries are functions, not options.** The `options` function is registered in code, not passed as a plugin option, so the "plain data only" rule for options does not apply. Do not pass an instance as an option. If a future option is needed, use `{ source: () => value }`.
- **The kernel registry list is walked in loops.** `REGISTRY_KEYS` is used in `Boot.ts:612,792,826`. A new key must work in the bundled kernel build, not only in the sources. Prove it in a bundle with `bun scripts/BundledGrepProof.ts --kind script --work <new folder>` and `--kind compiled`, in the style of the proof, with a delegate tool listing.
- **Tool list in a compiled sidecar.** r4 must read the delegate tool schema in a bundle: `issue` present in a project chat.
- **No worker, no child process, no file at run time.** Nothing here reads a file, so `WORKERS` and `import.meta.dir` are not touched.
- **Packaged desktop uses `config/plugins.desktop.yaml`.** If this file loses the `issue-gate` row, the app shows delegate tools with no `issue` argument and G62-like flows in the app fail. r4 covers it.
- **Existing sessions.** A session mid-flight keeps its saved agent snapshot (`docs/AGENTS.md`, "Binding"). The tool schema is rebuilt at each turn start, so a new option shows at the next turn.

## Docs to update

| Page | Change |
|---|---|
| `docs/PLUGIN_CAPABILITIES.md` | New capability row `delegate_options`, tier row, new section "Delegate options (r1)", kill stage list, status lines |
| `docs/PLUGINS.md` | The `issue-gate` section (`:313-319`): it also supplies the `issue` and `task_folder` arguments; the `issues` section: declared capability |
| `docs/ISSUES.md` | Agent tools and Review run: which part is a plugin and which is core; the "Not built yet" text |
| `docs/HOOKS.md` | One sentence in the `issue-gate` paragraph: the argument comes from the same plugin |
| `docs/AGENTS.md` | "Issues optional" and "Offering the catalog": who turns the `issue` argument on |
| `docs/HOST.md` | `catalogDelegates` and the new `PluginDelegates` source, if the page lists them |
| `docs/specs/2026-12-17-plugin-capabilities-plan.md` | Status line: step x5 is built by this plan (when built) |
| `docs/specs/2026-12-17-orchestrator-delegation-review-plan.md` | Status line: points to this plan |

The owner adds the index row for this spec in `docs/specs/README.md`. A new page is not planned, so `docs/README.md` does not change.

## Risks

1. **The seam is small and has one user.** The win is that the host no longer decides "project means optional issue". If the owner prefers to keep that rule in core, stop after r0. Nothing else in the plan depends on r1 to r5.
2. **A host with no `issue-gate` row loses the argument.** This is the same trade as w7 and it is documented. A custom build must keep the row. The three plugin files and `ConsumerPlugins.ts` already have it.
3. **Review run is not tied to the reviewer agent.** `isReviewRun` looks only at the issue state (`DelegateIssues.ts:52`, `SessionSubAgents.ts:215`). Any delegate started on an `in_review` issue, for example an explorer, runs as a review run with a review brief and a `reviewer` link, and uses up a round. The transition table keeps this behaviour in r0. Open question 3 asks about a fix.
4. **Two reviews can start together.** The link key includes the session id, so two review runs on one issue write two links and use two rounds. The first verdict closes the issue; the second is refused. Add a test in r0 that states the current behaviour, then decide.
5. **A merge field can widen what a plugin sees.** The patch holds only `issue` and `taskFolder`. Any new key is an add-only change that needs its own review against the never-list.
6. **The scope field `projectId` is a project id.** It is not secret to a bundled plugin, but a `marketplace` plugin with `delegate_options` would learn project ids. Tier rule: ask. Consider limiting v1 to `bundled` (Open question 4).
7. **Hook order and the schema.** The gate runs at call time, the options at turn start. A project that is unbound between the two gives a call with an `issue` and no project: the gate allows it (`IssueGate.ts:30-33`) and the runner reads no issue (`SessionSubAgents.ts:197-211`). This is today's behaviour. Keep it and test it once.
8. **Dependence on an unbuilt step.** The review plan's s6 (prompt and benchmark) is not built. The orchestrator may ignore `review="requested"`; the task then stays `in_review` as with `off`. This plan does not change that.

## Out of scope

- The review benchmark, the orchestrator and builder prompt text, flipping the default of `delegation.review` (step s6 of the review plan).
- A seam that lets a plugin start a turn, a delegate or a review run.
- A plugin settings seam, so `delegation.review` moves out of the settings ladder.
- Moving `IssueService`, `issue_links`, the issue bus events or the storage entities.
- Moving the shipped reviewer agent, or a plugin-owned agent catalog.
- A `resultNotes` member for the `delegates` registry (a seam for the review attribute).
- Adding a delegate from a plugin.
- Worker isolation (w9) and the native bridge (w8).
- UI of the board and the Settings toggle.

## Open questions

Each has a recommended default. The owner may accept all defaults.

1. **Build the `delegates` registry at all?** The gain is one host rule moved out. Default: yes, build r1 to r5 after r0, because without it the `issue` argument stays coupled to core and the plugin capabilities plan step "delegation options through a registry" stays open. Fall back to stopping after r0 if the owner values the small surface more.
2. **Does `task_folder` belong with `issue`?** Today the host sets them together (`BoundAgent.ts:173`). Default: yes, one patch, to keep behaviour equal. A projects plugin may own it later.
3. **Tie the review run to the `reviewer` agent?** Today any delegate on an `in_review` issue is a review run (Risk 3). Options: (a) keep; (b) a gate hook in `issue-gate` that blocks a non-reviewer delegation on an `in_review` issue and a reviewer delegation on any other state, using `getIssue().status` and the tool name; (c) a check in the runner. Default: (c) if the owner wants a fix, because the rule is a runner invariant; (b) adds model-facing block text and needs a benchmark report first. Default for this plan: (a), record the behaviour in the r0 table.
4. **May a non-bundled plugin hold `delegate_options`?** Default: the tier table says ask, as for hooks. Tighten to bundled-only in v1 if the owner worries about project ids in the scope (Risk 6).
5. **Add a `resultNotes` member later?** Default: no until the benchmark shows the attribute works and a second user for it exists.
6. **Does the state-machine guard (`tests/guards/StateMachineGuards.test.ts`) need an entry for `reviewStep`?** Default: read the guard in r0 and add the entry only with the owner's approval, because `tests/guards/` is on the never-list.
7. **Should `issue_review` become a turn tool once a second per-session tool exists?** Default: no change now (see "Why `issue_review` stays a `tools` tool`).
8. **Is a `GLOSSARY.md` wanted?** The repo has none. Default: keep the repo's own terms (issue and task, review run, delegate, catalog agent).
