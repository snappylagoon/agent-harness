Status: built (2026-12-09), W0 to W8, awaiting the owner's gates. Written from five read-only investigations of the code. Owner decisions: delegation is non-blocking and issue-first, and explorer and reviewer have `bash` under deny rules (sections 3.2 and 3.3); the owner accepted the recommendations of section 8.

Phase status: W0 (spikes, section 9), W1 (default agents, background delegates with a cap, reference paths), W2 and W3 (`sessions.delegates`, `top_level`, `delegateState`, `session_views`, `sessions.mark_seen`), W4 (selector, splitter, Chats and Agents panes), W5 (issues core, protocol, host, API, CLI, demo), W6 (issue tools, issue-first delegation hook), W7 (board UI) and W8 (docs, live goldens written) are built. The how-it-works text is in docs/PROJECTS.md, docs/APP.md, docs/AGENTS.md, docs/AGENT_SESSIONS.md, docs/ISSUES.md, docs/HOOKS.md, docs/CONFIGURATION.md and docs/STORAGE.md.

Pending, the owner's gates: the live (paid) goldens G62 (orchestrator issue flow) and G63 (explorer and reviewer refuse a push), written and not run, and G64 (agent states through the sidecar) if it was built; and the final full-test stage (typecheck, guards, docs check, protocol generate, full tests). Deferred, not built: the CLI harness hosts do not enforce the `read_only` shell profile; the loop does not apply `tools.access` (a label checked once at bind); a project-level default agent (data in a new table) is a later addition.

# Project workspace: selector, default agents, Chats and Agents sections, agent states, task board

## 1. Target

A project becomes the place work happens.

- **Project selector** at the bottom of the sidebar, just above the footer.
- **Two vertical sections** in the sidebar, resizable against each other (a vertical splitter, like the sidebar's width handle):
  - **Chats**: the regular chat sessions of the selected project, run by the **orchestrator** agent. Ideation and delegation happen here.
  - **Agents**: the agents the orchestrator delegated work to, each with a state: `working`, `blocked`, `done` (finished, not yet viewed), `idle` (ready and seen), `unknown`.
- **Four default agents** in every project: `explorer` (explores, changes no file), `builder` (builds following a plan), `reviewer` (reviews implementations), `orchestrator` (does anything the others can, but delegates exploration, building and review wherever possible). All can look outside the project root when given a reference path.
- **A task board**: each chat has its own board, the project has the global board of all its chats. States like GitHub's:

| GitHub | What it is | Ours |
|---|---|---|
| issue `open` | a new, unfinished issue | `open` |
| issue `closed`, reason `completed` | done | `closed` with `close_reason: completed` (the board shows it in a Done column) |
| issue `closed`, reason `not planned` | will not be done | `closed` with `close_reason: not_planned` |
| issue `closed`, reason `duplicate` | same as another issue | `closed` with `close_reason: duplicate` |
| a closed issue reopened | an event, back to `open` | `reopened` event, state `open`, `close_reason` cleared |
| Projects board status `Todo`, `In Progress`, `Done` (the default field; teams add `In Review`) | board columns, a field apart from open or closed | `open` is Todo; `in_progress`; `in_review` (a plan or change waits for review); Done is `closed` + `completed` |
| pull request `draft`, `open`, `merged`, `closed` | not issue states; they arrive with the factory plan (F4 to F6) | not modelled here |

## 2. What exists (investigation, 2026-12-09)

| Area | Today | Gap |
|---|---|---|
| Sidebar | `SidebarFrame.tsx`: header with a Chats\|Projects toggle, `SessionList` or `ProjectsList`, footer `NavBar`. Width resize in `components/ui/sidebar.tsx` + `lib/sidebar-width.ts`, hard-wired to width | no splitter for height, no "current project" state, no selector |
| Sessions and projects | `session_projects` binds a session to a project; `sessions.list` takes `project_id`, `parent_session_id`, `session_type` | no "top level only" filter; a child session did not inherit the project binding (fixed in W0: `SessionSubAgents.ts:164-168`, section 9) |
| Agents | catalog in `config/agents/*.agent.yaml` (shipped, user, project scopes); `session_agents` binds one primary agent; no default agent; only `code-reviewer` and `researcher` ship | no orchestrator, explorer or builder; a definition cannot say which agents it may delegate to |
| Delegation | `catalogDelegates` (host option, off) offers each catalog agent as a tool `agent_<id>` to a root session only; a delegate is a child session (`session_type: subagent`); results return as text; asks escalate to the root | the orchestrator would be offered itself; one level deep only; foreground only (no `background`) |
| Read-only agents | `tools.enabled` is a real allowlist; `tools.access` is a label the loop does not enforce | with `bash` "cannot change files" is a guardrail, never a guarantee |
| Reference paths | project repos and the global "Folders you add" list; adding a folder creates a project | no per-session reference folder; child sessions lost the project's folders because they had no `session_projects` row (fixed in W0 by inheriting the row) |
| States | `SessionTurnState` (10 values), child list with `turnState` and `pendingApprovals` (`sessions.children`), `approvals.waiting`; the app maps six sub-agent states | no "seen" tracking; failed, exhausted, timed out and canceled have no home among the five states |
| Live updates | the app polls `sessions.children` every 3 s | `sessions.watch` does fire when a turn starts and ends (within about 2 s), but carries the session row, not the turn state, and stays silent while a turn suspends (section 9) |
| Tasks | nothing: no todo or plan tool; jobs are tool-call executions; the word "task" is taken (task folders, `task_created` hook, the delegate `task` argument) | an entity, tools, methods, UI |

## 3. Behaviour

### 3.1 Sidebar

- The Chats | Projects toggle and the `ProjectsList` segment go. The **selector** shows the current project (name, repo count) and a "No project" entry; its menu lists projects, opens Projects settings and starts "Add folder".
- The current project is stored per user in the app (a small module with localStorage, wrapped in try/catch) and filters the Chats list through `sessions.list({ project_id })`; "New chat" creates the session in it.
- Chats and Agents are two panes in one column with a **vertical splitter**. A pure `split-size` helper (clamp, keyboard step, load/save) mirrors `sidebar-width.ts`; the handle is a `role="separator"` with `aria-orientation="horizontal"`, `aria-valuenow`, pointer capture, arrow keys and double-click reset. The size is a stored fraction with minimum heights; each pane scrolls on its own (`min-h-0`). The mobile sheet stacks them with no handle.
- **Agents pane scope:** the agents of the open chat; a switch shows every agent of the project. Rows show the agent's name (explorer, builder, reviewer), the task it was given (first line), its chat, and a state dot with a label. A blocked row opens the approval. Sort: blocked, working, done, idle, unknown.
- With "No project" selected the Chats pane shows chats that have no project, and the Agents pane is empty with a hint.

### 3.2 The four agents

Shipped agent files (`config/agents/`), project scope may override any by name.

| Agent | Tools | Delegates | Guarantee |
|---|---|---|---|
| `explorer` | `bash` and the read tools, no file writers, no MCP; the `read_only` shell profile and its deny rules (3.2) | none | a guardrail, not a guarantee: no tool writes, and the shell may only run read commands |
| `reviewer` | the same as `explorer`, plus the issue tools to comment on the issue under review | none | same |
| `builder` | `bash` and the file tools, issue tools | none | writes ask as in any session; a delegate's asks escalate to the person through the orchestrator's session |
| `orchestrator` | read tools, `bash` (read-only commands run unasked), issue tools | `explorer`, `builder`, `reviewer`, always in the background, in parallel | never waits (3.3); creates an issue before every delegation; plans, splits into issues, briefs each delegate fully (a delegate sees only its brief) |

- **Explorer and reviewer have `bash`** (git history and pull requests are what they need). Two layers make it safe to hand them:
  1. **Deny rules**, as in Claude Code's `permissions.deny`: the agent definition gains `deny_commands`, a list of globs matched against each simple command (the engine's `denyCommands`, `fnmatch` over every step of a sequence or pipeline, enforced in every mode before anything else). Shipped list: `git push*`, `git commit*`, `git merge*`, `git rebase*`, `git reset*`, `git clean*`, `git checkout*`, `git switch*`, `git stash*`, `git add*`, `git rm*`, `git mv*`, `git restore*`, `git cherry-pick*`, `git tag*`, `git branch -d*`, `git branch -D*`, `gh pr merge*`, `gh pr create*`, `gh pr edit*`, `gh pr close*`, `gh pr review*`, `gh pr comment*`, `gh issue create*`, `gh issue edit*`, `gh issue close*`, `gh issue comment*`, `gh api*`, `gh auth*`, `curl*`, `wget*`, `rm*`, `mv*`, `cp*`, `chmod*`, `sudo*`, `* > *`, `* >> *`, `tee*`, `sed -i*`. What stays: `git status|diff|log|show|blame|branch|ls-files|grep`, `gh pr view|diff|list|checks|status`, `gh issue view|list`, `gh repo view`, `ls`, `cat`, `rg`, `find` and the other read commands.
  2. **The `read_only` shell profile**: for an agent with this profile a command that `classifyCommand` does not call `safe` (with `gh pr view|diff|list|checks|status` and `gh issue view|list` added to the safe list under this profile) is **refused, never asked**; nobody can approve a write for these agents, and a standing yes does nothing.
  - **This is a guardrail, not a guarantee** (`bash` is not a sandbox: a program in the safe list is trusted to do what its name says, and a script a build tool runs can write). Say so in the agent's instructions and in `docs/AGENTS.md`. Real isolation needs an OS sandbox or a read-only checkout; neither is in this plan.
  - Reviewer findings go to the issue as a comment (an `issue_comment` tool), not to GitHub, until the forge phases of the factory plan.
- The definition gains `delegates` (an allowlist of agent names). `catalogDelegates` offers only those, and never the agent itself.
- Every default agent accepts **reference paths**: a per-session setting (layer 4) listing extra folders, read-reachable and inherited by child sessions (open point 8). Until then the global "Folders you add" list is the only way.

### 3.2a Delegation: non-blocking and issue-first

**Non-blocking.** The orchestrator fires its delegations and the chat goes on; it never waits for a delegate.
- Every catalog delegate is declared `background: true` (today catalog delegates are foreground only: W1 changes it). A delegate call returns at once with the job handle and the child session id; the turn can end and the person keeps talking.
- Several delegations in one turn run side by side. A cap on running delegates per chat (default 4; a further call is refused with a reason the orchestrator reads, and it queues the issue instead) keeps cost bounded.
- The result comes back by the engine's job delivery (`docs/JOBS_AND_SUBAGENT_SESSIONS.md`): steered into the running turn, or, if the turn ended, a continuation or a new turn queued like a message, so it never interrupts a turn in progress.
- A delegate that needs a decision or an approval does not freeze the chat: its ask stays pending at the root and the Agents pane shows the agent `blocked`.

**Issue-first.** Nothing is delegated without an issue. (Original design: step s0 of the orchestrator-review plan made the `issue` optional; a given number is still checked.)
- The delegate tools of a project chat take a required `issue` (the issue's number) next to the `task` brief.
- A **built-in hook**, `builtin:issue_before_delegation` (`pre_tool_use`, matcher: the delegate tools), blocks a call whose `issue` is missing, unknown in the chat's project, or closed. The reason names the fix ("create the issue with `issue_create`, then delegate with its number"). It is a guarantee in the engine, not an instruction the model may forget.
- When the call passes: the issue's assignee becomes the agent, its state `in_progress`, the issue's number is stored on the child session (shown in the Agents pane as a link), and the issue's text is added to the brief.
- When the delegate finishes: the issue moves to `in_review` and the result is added as a comment; the orchestrator (or the person) closes it. A failed or canceled delegate puts a comment on the issue and leaves it `in_progress` for the orchestrator to decide.

### 3.3 Defaults

`sessions.create` with `project` and no `agent` binds `orchestrator` through `session_agents` (the option that fits layer 3b: model, limits, tools and instructions already flow from it, the person can change it in the composer). A project-level "default agent" name is a later addition as data in a new table, never a column.

### 3.4 Agent states

One pure function, `delegateState({ turnState, pendingApprovals, endedAt, viewedAt, lastEventAt, now })`, replaces the app's six-state mapping.

| State | When |
|---|---|
| `working` | turn `pending`, `running` or `awaiting_tool` |
| `blocked` | turn `awaiting_approval` or `awaiting_input`, or `pendingApprovals > 0` |
| `done` | turn `final_answer` and ended after the person last viewed the session |
| `idle` | turn `final_answer` and viewed after it ended |
| `unknown` | no turn; `failed`, `exhausted`, `timed_out`, `canceled` (shown with a cause badge, never as idle); a `running` turn whose last event is older than the stale limit |

"Viewed" is new: a table `session_views (tenant, session_id, viewer_id, viewed_at)` and a method `sessions.mark_seen`, called when a person opens the session. The schema only adds tables, so a column on `sessions` is not possible. The Agents pane reads one batched method (children of a chat, or of a project, with `agent_state` and `viewed_at`), refreshed on `sessions.watch` plus a slow poll (open point on whether the watch fires on turn end).

### 3.5 Task board

- The entity is an **issue** (the factory plan's name: `issue_create`, `issue_update`, `issue_list`); the UI says "Tasks" or "Board". This is the factory plan's phase F1 built early: one entity, extended later, never a second one.
- Tables: `issues` (`id`, `tenant`, `project_id`, `session_id` null, `parent_id` null, `number` per project, `title`, `body`, `state`, `close_reason` null, `assignee_kind`, `assignee_ref`, `created_by_kind`, `created_by_ref`, `external_ref` null, `position`, `created_at`, `updated_at` (compare-and-set), `closed_at`), `issue_labels`, `issue_events` (append-only: state changes, assignment, comments).
- States: `open`, `in_progress`, `in_review`, `closed` with `close_reason` `completed`, `not_planned` or `duplicate` (set only when closed); a closed issue can be reopened. One enum and a transition table; errors `issue_transition_invalid`, `issue_conflict`.
- **Boards are queries:** a chat's board is `issues where session_id = chat`, the project board `issues where project_id = project`. `project_id` is copied from the session's project when the issue is made. Because the orchestrator creates every issue in its own chat before delegating (3.2a), the issues of its agents are already on that chat's board; a delegate that files a follow-up issue files it on the root chat, assignee the agent.
- Agents reach it through tools served over the same service as the API (the host supplies tenant, caller and policy, never the model). Access reuses `project_people` and `IAccessPolicy`; no `teamRef`.
- Issue text is untrusted input to an agent: labelled data, capped, passed through the secret scrub.
- Not now: forge mirror (`external_ref` reserved), links to task folders (factory F2), feed events (never reuse `task_created`).

## 4. Phases

| Phase | Scope | Depends on | Size |
|---|---|---|---|
| W0 | Spikes: does a child session inherit the project binding; does `sessions.watch` fire on a turn end; can `tools.enabled` plus `mcp` guarantee a read-only agent | none | S |
| W1 | Default agents: four shipped files and instructions, `delegates` allowlist in the definition, `deny_commands` and the `read_only` shell profile in the definition, `catalogDelegates` filtering (no self), every catalog delegate in the background and in parallel with a running cap, default bind of the orchestrator for project chats, per-session reference paths inherited by children | W0 | L |
| W2 | Listing: `top_level` and `session_type` filters on `sessions.list`, a batched project-wide agents read | W0 | S to M |
| W3 | State: `delegateState`, `session_views`, `sessions.mark_seen`, protocol, SDK, CLI, demo | W2 | M |
| W4 | Sidebar: selector, current project, split handle, Chats pane, Agents pane with states; remove the toggle; settings keep project management | W1, W3 | M to L |
| W5 | Issues core: constants, entity, repository, service, state machine, protocol `issues.*`, host, API, CLI, demo | none | M to L |
| W6 | Issue tools and plugin (`issue_create`, `issue_update`, `issue_list`, `issue_comment`), opt-in per agent; the `issue` argument on delegate tools and the hook `builtin:issue_before_delegation`; issue state follows the delegate (assigned, `in_progress`, `in_review`); golden case | W1, W5 | M to L |
| W7 | Board UI: chat board, project board, create and move issues | W4, W5 | L |
| W8 | Polish, docs, live goldens for the orchestrator flow | all | M |

W1 to W4 and W5 are independent lanes; W6 joins them (the issue-first rule needs both the delegates of W1 and the issues of W5). Each phase is a swarm step; every step ships its tests (tables, one behaviour each), docs (`docs/PROJECTS.md`, `docs/APP.md`, `docs/AGENTS.md`, `docs/AGENT_SESSIONS.md`, protocol catalogue, changelog) and passes `typecheck`, `test:guards`, `docs:check`, `protocol:generate`. Live checks are the owner's gate: a golden for the orchestrator flow (delegate, a blocked ask, a finished agent shown as done) and the existing G60 cases.

## 5. Code shape

- **App:** `features/sidebar/{ProjectSelector,CurrentProject,AgentsList,AgentState}`, `components/ui/{split-handle,lib/split-size}`; `SidebarFrame` restructured; `ProjectsList` and the segment code removed; tests under `tests/app` rewritten (the segment tests are deleted, not skipped).
- **Protocol:** `sessions.list` filters, `sessions.mark_seen`, a batched agents read, `issues.*`; each derived to API, SDK and CLI; demo handlers for each (the demo validates against the schema).
- **Storage:** new tables `session_views`, `issues`, `issue_labels`, `issue_events` (no new columns anywhere).
- **Engine:** `delegates` on the agent definition, catalog delegate filtering, background catalog delegates, per-session reference folders, issue tool plugin.

## 6. Risks

- **Read-only is a guardrail.** Explorer and reviewer have `bash`, so deny rules plus the `read_only` profile are what hold; a build tool or script run through a safe-listed program can still write. A guard test asserts the shipped explorer and reviewer hold no file writer, no MCP, the `read_only` profile and the deny list above, and that a deny rule cannot be removed by a project override (a project may only add rules).
- **A chat that never waits has to stay legible.** Many background delegates mean many results arriving later; the continuation messages must name the issue and the agent, and the Agents pane is the overview.
- **Delegation depth.** A delegate is offered no delegates, so the orchestrator is the only coordinator; a builder cannot call a reviewer.
- **Delegate approvals** surface in the orchestrator's session, so a blocked agent needs a person watching that chat; the Agents pane must make that visible.
- **Briefs are the interface.** A delegate sees only its brief and returns text; the orchestrator instructions must demand self-contained briefs and a written result.
- **Stale state.** If the watch does not fire on a turn end, the pane polls; state flicker is avoided by deriving from one batched read.
- **Issue volume** from an agent: a per-call cap and a per-session rate limit.
- **Behaviour change** of `sessions.create` for old clients that pass `project` without `agent` (they now get the orchestrator); announced in the changelog.
- **Cost:** live goldens are paid and need the owner's SSO login.

## 7. Tests

Table-driven, one behaviour each (AGENTS.md): `delegateState` over every turn state; the split-size helper (clamp, keys, storage failure); the agent files (explorer and reviewer hold no writer, the orchestrator is not its own delegate); issue transitions and compare-and-set; board queries (session board a subset of the project board); the demo backend through `Demo.test` with `validate: true`; axe checks for the separator. Wire strings (`issue` states, error codes, session types) are shared constants, never literals.

## 8. Open points, with recommendations

Decided by the owner (2026-12-09): delegation is non-blocking; every delegation has an issue first; explorer and reviewer have `bash` under deny rules.

1. **"No project" in the selector:** show only chats with no project (recommended), or all chats.
2. **Where "seen" lives:** server table `session_views` (recommended), or the app's local storage.
3. **Issue name:** `issue` in code and wire, "Tasks" in the UI (recommended).
4. **Agents pane scope:** the open chat's agents with a switch for the whole project (recommended).
5. **Default agent binding:** bind `orchestrator` at create when `project` is given and `agent` is not (recommended).
6. **Reference paths:** a per-session setting inherited by children (recommended).
7. **Chats per project:** many chats, each with its own board (recommended; settles factory open point 5).
8. **The four agents:** shipped files with project override by name, where a project may add deny rules but not remove them (recommended), not per-project copies.
9. **Who closes an issue after `in_review`:** the orchestrator, with the person able to override (recommended), or only the person.
10. **Running-delegate cap per chat:** 4 (recommended), configurable in the session type's limits.
11. **Reviewer and GitHub:** the reviewer comments on the issue only; posting a review to a pull request waits for the forge phases (recommended).


## 9. Spike results (W0, 2026-12-09)

Read from the code, with file:line. Spike 1 was fixed and tested by the first W0 subtask; spikes 2 to 4 were answered by reading, no test was needed.

1. **A child session now inherits its parent's project binding.** It did not: `SessionDelegateRunner` made the child with no `session_projects` row, and `loadBinding` (`packages/host/src/ProjectBinding.ts:70`) reads that row by the child's own id, so a delegate got no project, no folders and no task folder. Fixed in `packages/sessions/src/services/SessionSubAgents.ts:164-168` (the child is bound to the parent's `projectId` and `workspace` before its first turn); `tests/sessions/SubAgentProject.test.ts`, 3 tests pass. Consequence: W1 needs no more work for the project binding; the per-session reference paths (open point 6) must be copied to the child in the same place.
2. **`sessions.watch` fires on a turn start and on a turn end, not on the states between, and it carries no turn state.** The change source (`packages/host/src/methods/Changes.ts:57-256`, polled every 2 s while a listener exists, `Host.ts:2132`) reports a session whose `updatedAt` moved (`sessionsAfter`, line 186). The row is stamped when a turn is queued or started (`packages/sessions/src/services/TurnStart.ts:163-164`) and when it closes (`TurnClose.ts:122-123`), for a child session as for any other (`watchSessions` without `sessionId` is not filtered by parent, `apps/agent-harness-api/src/Watches.ts:44-81`). Nothing saves the session when a turn suspends (`awaiting_approval`, `awaiting_input`, `awaiting_tool`), so those moves are silent; an ask a delegate raises has its own feed, `approvals.watch` (`Changes.ts:224-235`, `Watches.ts:83-109`). The event holds the `Session`, which has no turn state. Consequence for W3 and W4: the Agents pane treats a `sessions.watch` or `approvals.watch` event as a signal to refetch the batched read (`sessions.children`, later the project-wide read) and keeps a slow poll (the 3 s poll of `useSubAgents.ts:15` can become about 10 s) for the suspended states. No watch change is built.
3. **What the loop enforces for a bash-holding read-only agent, and what it does not.**
   - `tools.enabled` is a real allowlist: a request can only narrow it (`packages/agent/src/Turn.ts:153-164`), and a call to a tool outside it is not run (`default/nodes/Approval.ts:148-151`; each runtime checks `call.enabled`, e.g. `tools/Local.ts:220`). An agent with read tools and `bash` cannot call a file writer or an MCP tool that is not listed.
   - `denyCommands` is enforced in every mode and first: `default/nodes/Approval.ts:167-173` takes the command lines of a shell-style tool (`shellCommandsOf`, `tools/Permissions.ts:250`) and refuses the call when any matches. `tools/Commands.ts:231-269` matches each rule with `fnmatchCase` against the whole command, each step of a sequence (`;`, `&&`, `||`, `&`, new line), each pipeline stage, what runs inside `$( )`, backticks, `sh -c` and `eval` (to depth 4), each without `sudo`, `env`, `VAR=x` and a program directory. It is a guardrail by its own words (`Commands.ts:19-22`): a script the agent writes, or a command built from pieces, is not stopped.
   - `classifyCommand` (`tools/ShellRisk.ts:180-219`) puts a command as `safe`, `unsure` or `risky` (a redirect, a substitution, a pipe into a shell, a program off the safe list, `git` verbs, `sed -i`, `find -exec`). `safe` runs unasked (`tools/Bash.ts:57-60`); anything else only **asks a person**: `Approval.ts:193` uses `risky` to skip the model check, never to refuse. A call whose `workdir` is in a folder given with full access is also unasked (`Bash.ts:59`). So today a non-safe command is asked, not refused.
   - `tools.access` is **not** enforced by the loop: it is checked once at bind against the ceiling (`packages/core/src/agents/Narrow.ts:28-30`), and `docs/AGENTS.md:168` already says "not applied by the loop yet". Read-only for explorer and reviewer is therefore a guardrail, not a guarantee (as sections 3.2 and 6 say).
   - **No `read_only` shell profile exists** (nothing in `packages/` names one), and the definition has no field for command rules (`packages/core/src/agents/Definition.ts:63-87`: `tools.enabled`, `tools.access`, `approvals.autoApprove` only). Where W1 hooks in: the deny list travels the settings ladder, where `withLayerPermissions` already unions the agent's and the layer's `denyCommands` (`packages/sessions/src/Runtime.ts:104-121`), so `deny_commands` in the definition must reach `config.agent.permissions.denyCommands` and be added to the narrowing of the agent layer so a project override can add rules but not remove them. The profile is a new branch in `Approval.ts` right after the deny-command check (line 173): when the step's permissions carry the `read_only` profile, a command with `classifyCommand(...).risk !== "safe"` is refused (a standing yes and the full-folder rule are never consulted), with the `gh` read verbs added to the safe list in `tools/ShellRules.ts`. Consequence for W1: an engine change in `packages/agent` plus the definition and layer fields, then the shipped files.
4. **A background delegate returns a handle at once and its result is delivered by the job rules; `catalogDelegates` cannot set it today.**
   - The type has the flag: `AiDelegate.background` (`packages/agent/src/Delegates.ts:100`). With a job host on the call (`SessionJobHost`, supplied per turn at `packages/sessions/src/services/TurnExecute.ts:336`), `AiDelegateRuntime.invoke` calls `startJob` (`Delegates.ts:222-224`, `242-284`): the child session starts first, then the job is stored and the call returns `jobHandleText` naming the job and the child session id (line 283). Without a job host the flag is ignored and the call runs in the foreground (line 222).
   - Delivery (`packages/sessions/src/services/SessionJobs.ts:118-170`; `docs/JOBS_AND_SUBAGENT_SESSIONS.md` section 1): an origin turn still running gets the result **steered in** (`steerMessage`, `Inject`, lines 132-141); an origin turn that ended and is last on its timeline gets a **continuation** turn (`continuesTurnId`, lines 148-169); with later turns, or one queued or running, the result is a **new turn queued like a message** (lines 160-163). Idempotent by `job:<id>`. Stopping the lead does not stop the job (`Delegates.ts:264-269`), and a child's ask stays pending at the root (`docs/JOBS_AND_SUBAGENT_SESSIONS.md:77-78`), which is what the `blocked` state reads.
   - `catalogDelegates` (`packages/host/src/BoundAgent.ts:130-144`) builds `{ name, description, agent, agentId, instructions }`: no `background`, no allowlist, no self filter, and `Host.ts:955` offers it to a root session only. W1 changes: add `background: true` there, take the `delegates` allowlist and the calling agent's id so it is never offered itself, and keep the `Host.ts:955` guard so a delegate has no delegates.
   - The running cap has no home yet: nothing counts running jobs per session (`ISessionJobRepository` has `running()` for the whole store and `listBySession(sessionId, { states })`, `packages/sessions/src/repositories/Jobs.ts:20`). Put it in `AiDelegateRuntime.startJob` before the child is made, with an optional `maxRunning` on `AiDelegate` and a count the job host offers (a new `IAiJobHost.running(tool?)`, answered in `SessionJobHost` by `listBySession` with `states: [running]`); an over-cap call returns a failed outcome with the reason text the orchestrator reads. The `issue` argument of W6 goes into `TASK_SCHEMA` (`Delegates.ts:138-148`, only `task` today), for the catalog delegates only.
