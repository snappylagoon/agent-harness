# Orchestrator delegation and task review: plan

Status: Plan. The move of the issue and review parts onto plugins is in [2026-12-18-migrate-orchestrator-review-plan.md](2026-12-18-migrate-orchestrator-review-plan.md). Steps s0 to s5 are built (s4: review run, request attribute `review="requested"`, reviewer agent with `issue_review`, gate rows; built, not benchmarked, see [the report](reports/2026-12-17-orchestrator-review-built-not-benchmarked.md)) on the branch `feature/orchestrator-review` (see the step table); the prompt text (step s6) waits for a benchmark report (evidence gate).

## Goal

1. A delegation does not need a task. The orchestrator judges per request: implementation work usually needs a task; exploring a repository or the user's PC usually does not.
2. When a task exists and its sub-agent finishes, the ORCHESTRATOR DOES NOT judge completeness. It launches a REVIEWER sub-agent. The reviewer checks the turn that created the task and the work of the sub-agent, then sets the task state: `closed` (reason `completed`) or back to `in_progress`.
3. A task links to the turn that created it (`origin`), to the sub-agent session, turn and job that picked it up (`worker`), and to the reviewer (`reviewer`).
4. The review is a setting, because it costs a full extra session per task.

## Decisions (accepted)

| # | Decision |
|---|---|
| 1 | Setting `delegation.review`: `off` or `reviewer`. Default `off` (today's behaviour: a finished task waits in `in_review` for a person). Flip the default after the benchmark shows the cost. |
| 2 | Session ladder (type, agent, session, call) only. A project default is a later change. |
| 3 | No new task state. "Completed" is `closed` with `close_reason: completed`. `ISSUE_TRANSITIONS` does not change. |
| 4 | Only a builder's result carries a review request. An explorer's result with a task goes to `in_review` and waits for a person. |
| 5 | At most 2 review rounds per task; after that the result carries no request and a person decides. |
| 6 | A narrow tool `issue_review` (`ISSUE_REVIEW` in `packages/core/src/Issues.ts`). The reviewer loses `issue_write` and gains `issue_review` and `agent_session`. |
| 7 | The code merges first behind the default `off` with a "Built, not benchmarked" report (precedent `docs/specs/reports/2026-12-17-orchestrator-word-budget.md`). The orchestrator prompt text waits for the benchmark. |
| 8 | If the new orchestrator text does not fit the 200-word cap, raise the cap to about 260 and record it in the report. |

## Facts about the current code (evidence)

- The orchestrator text is the `instructions` block of `config/agents/orchestrator.agent.yaml` (hashed whole by the row `orchestrator_agent_instructions` in `tests/guards/evidence-gate.json`). It says to create a task before every delegation in a project and to close only after a reviewer confirms. It is about 198 of 200 words (`tests/agents/ShippedAgents.test.ts`).
- "Every delegation needs a task" is enforced in code in four places: the delegate tool schema (`packages/agent/src/Delegates.ts`, `issue: "required"` and `required: ["task","issue"]`), `invoke` (`invalid_input` without `issue`), the hook `builtin:issue_before_delegation` (`packages/host/src/BuiltinHooks.ts`, registered in `Host.ts`), and the bound agent (`packages/host/src/BoundAgent.ts`, `issueRequired`; `Host.ts` `project !== null`). A scoped-binding child (`packages/sessions/src/SessionSubAgents.ts`, self-edit) needs its job-owned issue: leave that path.
- The runner already works without an issue (`SessionSubAgents.ts`: the issue is read only when given; `settleIssue` returns at once without one).
- The runner moves a task to `in_review` after every finished child turn (`packages/sessions/src/services/DelegateIssues.ts`, `settleIssue`), and to `in_progress` with the assignee when a delegate starts (`startIssueFor`). Nothing moves a task on from `in_review` except the orchestrator.
- `ISSUE_TRANSITIONS` (`packages/core/src/Issues.ts`) already allows every move this plan needs. The app has a second copy (`apps/agent-harness-app/src/features/board/Board.ts`, `src/demo/Issues.ts`).
- Storage: `issues` has no link columns; `docs/ISSUES.md` says no new columns on an old table (`createSchema` adds tables, never columns), so a link needs a NEW table. Bus payloads carry no session id by design.
- The `reviewer` agent (`config/agents/reviewer.agent.yaml`) has `issue_write` (any state) and is told by prompt only never to close. It has no `agent_session`.
- Model-facing strings that mention the rule: `ISSUE_PROPERTY` (`Delegates.ts`), the error text (`Delegates.ts`), the `issue_write` description (`packages/sessions/src/IssueTools.ts`), the hook reason (`BuiltinHooks.ts`). They are evidence-gated: do not change them in s0 to s5.

## State table (new behaviour)

| From | Event | To | Actor |
|---|---|---|---|
| none | orchestrator files a task | `open` | `issue_write create`; link `origin` (session, turn) |
| `open` / `in_progress` | worker delegate starts with the issue | `in_progress` | runner; link `worker` (session, turn, job); assignee is the worker |
| `in_progress` | worker turn completed | `in_review` | runner (unchanged); the result is a comment |
| `in_progress` | failed, stopped, budget, suspended | `in_progress` | runner comment (unchanged) |
| `in_review`, setting `reviewer`, a builder finished, fewer than 2 review rounds | result carries `review="requested"` and the task number | `in_review` | the orchestrator launches `agent_reviewer` with the SAME `issue` number; the runner sees an `in_review` issue = a REVIEW RUN: it records link `reviewer`, changes neither state nor assignee, and sends the review brief |
| `in_review`, setting `off` | none | `in_review` | waits for a person, as today |
| `in_review`, review run | reviewer calls `issue_review` `complete` | `closed` (`completed`) | reviewer |
| `in_review`, review run | reviewer calls `issue_review` `incomplete` | `in_progress` | findings as a comment; the worker stays assignee; the orchestrator follows up the worker (`agent_message` or a new worker delegate, new `worker` link) |
| `in_review`, review run | the review fails, stops or runs out of budget | `in_review` | runner comment |
| `in_review`, setting `reviewer` | orchestrator `issue_write` update to `closed` | refused | new `AiErrorCode.IssueReviewRequired` |
| `closed` | reopen | `open` / `in_progress` | unchanged |

`issue_review` guard: allowed only for a session that carries the label `issue=<number>` (`ISSUE_LABEL_KEY` in `DelegateIssues.ts`), only when the issue is `in_review`; otherwise refused with a session error code. In a chat with no task it simply refuses.

## Steps (owner files, to avoid merge conflicts)

| Step | Title | Owns | Depends on |
|---|---|---|---|
| s0 | Optional task in code | `packages/agent/src/Delegates.ts` (schema and invoke logic only, NOT the strings), `packages/host/src/BuiltinHooks.ts` (logic only), `packages/host/src/BoundAgent.ts`, their tests, the G62 golden file, docs `AGENTS.md`, `HOOKS.md`, `GOLDEN.md` | none |
| s1 | Issue links | `packages/core/src/Issues.ts` (link role constants, `linked` log kind), `packages/sessions` records/repositories/services for issues and `DelegateIssues.ts`, `SessionSubAgents.ts` call site, `IssueTools.ts` `create` only, storage entity, protocol wire and methods, generated files, client-sdk, CLI, demo `Issues.ts`, `docs/ISSUES.md`, `docs/STORAGE.md`, `docs/specs/PROTOCOL_CATALOGUE.md` | none |
| s2 | Review setting | `packages/sessions/src/records/Settings.ts`, `SettingsGuard.ts`, core `DelegationReviewMode`, `config.explain`, the Sessions settings UI toggle, demo, `docs/CONFIGURATION.md` | none |
| s3 | `issue_review` tool | `ISSUE_REVIEW` and `ISSUE_TOOL_NAMES` in core, `IssueTools.ts` (new tool and guard), `packages/plugin-tools/src/Issues.ts`, `ErrorCodes.ts` (`IssueReviewRequired` and the review session code), app locales, the close refusal in `services/Issues.ts`, tests | s1 |
| s4 | Review run | `SessionSubAgents.ts` (review-run detection, no state pull-back, settle skip, `review="requested"` attribute for builder results when the setting is on and fewer than 2 rounds), `DelegateIssues.ts` (review brief), `packages/agent/src/tools/Jobs.ts` (the `review` attribute), `config/agents/reviewer.agent.yaml` (tools: `issue_read`, `issue_review`, `agent_session`, `agent_ask_parent`; instructions), `tests/agents/ShippedAgents.test.ts`, gate rows and the "Built, not benchmarked" report, docs | s1, s2, s3 |
| s5 | Board shows the links | `apps/agent-harness-app/src/features/board/*`, board tests, `docs/APP.md` | s1 |

Step s6 (NOT in the swarm): the orchestrator and builder prompt text, the string edits, the benchmark and its report. It needs the user's paid-run approval and the live profile.

## Acceptance items

- s0: a delegation without `issue` in a project chat starts (no error, no block) and leaves no task; an unknown or closed number is still blocked; the hook decision table is tested; the schema `required` is `["task"]`; G62 is updated; model-facing strings are unchanged.
- s1: a table `issue_links` (`id`, `issue_id`, `role` `origin|worker|reviewer`, `session_id`, `turn_id`, `job_id` nullable, `agent_ref` nullable, `created_at`; unique `(issue_id, role, session_id, turn_id)`); `issue_write create` records an `origin` link using the calling session's current turn; the runner records a `worker` link after the child turn starts; links are idempotent on a duplicate delivery; `Issue` on the wire carries `links[]`; `bun run protocol:generate` run; the SDK, CLI and demo updated; the bus payload carries no session id.
- s2: `delegation.review` (`off|reviewer`, default `off`) in the session ladder, explained by `config.explain`, shown as a toggle in Settings with the demo backend updated; table test over layers.
- s3: `issue_review` with the guard above; `complete` closes with `completed`; `incomplete` goes to `in_progress` with the findings as a comment; refusal tests (no label, wrong number, not `in_review`); with the setting `reviewer`, an orchestrator close of an `in_review` task is refused with `IssueReviewRequired`; with `off` it is allowed.
- s4: a delegation on an `in_review` issue is a review run (state and assignee unchanged, `reviewer` link recorded, brief names the issue, the origin turn and the worker session); a builder result carries `review="requested"` and the number only when the setting is `reviewer` and fewer than 2 `reviewer` links exist; the reviewer file no longer lists `issue_write`; `ShippedAgents.test.ts` and the evidence-gate guards pass with new rows and a "Built, not benchmarked" report; the orchestrator file is NOT changed.
- s5: the issue dialog shows "Created in turn" and "Worked by" (and "Reviewed by") with plain text when the viewer cannot open the session; board tests and axe pass.

## Risks

Old tasks have no links (show "unknown", no backfill). Sessions mid-flight keep their saved instruction snapshot. A user copy of `reviewer.agent.yaml` that still lists `issue_write` keeps the old power. If the orchestrator ignores `review="requested"` the task stays in `in_review` (the same as `off`): the benchmark measures this rate. Links hold session ids: the UI degrades to text.
