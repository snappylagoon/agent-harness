# Issues

An issue is a unit of work on a project: a title, a text, a state, an assignee, labels and a log. The entity is `issue` in code and on the wire; the app will call it a task. (The hook name `task_created` and the word task are not used for it in code.) This page is the whole issues base. The plan is `docs/specs/PROJECT_WORKSPACE_PLAN.md` (3.5 and W5).


Project task labels are reusable across that project's issues. The label picker creates, assigns, renames, and removes labels. Rename updates every attached task, and removing a label from one task leaves it available for other tasks. Boards can search by label name and filter by label. The issue API still accepts and returns label names. Old issue labels are migrated to reusable labels when the database opens.

The `labels.list`, `labels.create`, `labels.update`, `labels.delete` and `labels.assignments.list/set` methods use `sessions:read/write` token scopes plus project view/admin permissions when `project_id` is present. Without a project they use the caller's personal scope. Names are trimmed, lower case and at most 50 characters; color is a six-digit hex value or null. An assignment replaces up to 20 IDs in one transaction. Duplicate names and concurrent database uniqueness collisions return `label_conflict` (409). Changes publish `labels.changed` after commit, using the existing event bus and UI invalidation path.

## Tables

Issue tables in `packages/storage/src/orm/mikro/EntitiesIssues.ts` and reusable label tables in `packages/storage/src/orm/mikro/EntitiesLabels.ts` (see [Storage](STORAGE.md)):

- `issues`: `id`, `tenant`, `project_id`, `session_id` (nullable), `parent_id` (nullable), `milestone_id` (nullable), `number`, `title`, `body`, `state`, `close_reason`, `assignee_kind`, `assignee_ref`, `created_by_kind`, `created_by_ref`, `external_ref`, `position`, `created_at`, `updated_at`, `closed_at`. Unique `(tenant, project_id, number)`: the number is per project, counted from 1.
- `labels`: reusable `id`, `name` and nullable hex `color`, unique by tenant, project and owner. Personal scope has an empty `project_id`; project scope has an empty `owner_id`.
- `label_assignments`: the scoped `target_kind`, `target_id` and `label_id` edges. Issues use project scope; prompts, skills, tools, agents and plugins use caller personal scope. Legacy `issue_labels` strings migrate transactionally during schema setup; the old table stays empty.
- `issue_links`: `id`, `issue_id`, `role`, `session_id`, `turn_id`, `job_id` (nullable), `agent_ref` (nullable), `created_at`. Unique `(issue_id, role, session_id, turn_id)`. See Links below.
- `issue_events`: `id`, `issue_id`, `seq`, `kind`, `actor_kind`, `actor_ref`, `data` (JSON), `created_at`. Unique `(issue_id, seq)`. The log is append-only.

- `issue_milestones` stores the project, title, state and timestamps. Existing issues start without a milestone.

The vocabularies are shared constants in `packages/core/src/Issues.ts` (`IssueState`, `IssueCloseReason`, `IssueActorKind`, `IssueEventKind`, `IssueLinkRole`, `ISSUE_TRANSITIONS`, `ISSUE_LIMITS`); the error codes are `AiErrorCode` members. Import them; do not write the literal.

## States

`open`, `in_progress`, `in_review`, `closed`. A new issue is `open`. `ISSUE_TRANSITIONS` is the one transition table:

| From | May move to |
|---|---|
| `open` | `in_progress`, `in_review`, `closed` |
| `in_progress` | `open`, `in_review`, `closed` |
| `in_review` | `open`, `in_progress`, `closed` |
| `closed` | `open`, `in_progress` |

Any other move, and a move to the same state, is `issue_transition_invalid`. `closed` needs a `close_reason` (`completed`, `not_planned`, `duplicate`) and a close reason is refused (`issue_invalid`) in any other state; `closed_at` is set on a close. Moving out of `closed` is a reopen: it clears the reason and the log gets a `reopened` event, not a `state_changed`.

The log kinds are `created`, `state_changed`, `reopened`, `assigned`, `labeled`, `unlabeled`, `commented`, `updated` and `linked`; each change of an `issues.update` writes its own event with `data` such as `from` and `to`. An assignee is a person (a caller id) or an agent (an agent name or session id), as `{ kind, ref }`.

## Review run

An assignment whose issue is already `in_review` is a REVIEW RUN (`isReviewRun`, `services/DelegateIssues.ts`), not a worker start. The runner records a `reviewer` link (session, turn, job, agent) and leaves a comment; it changes neither the state nor the assignee. The child's first message is `reviewBrief`: the issue as data, the `origin` turn, the latest `worker` session (`unknown` when a link is missing), and the order to read both with `agent_session` and call `issue_review` once. The end of the turn never moves the issue: a completed review only comments, and a failed, stopped or out-of-budget one comments that the task stays in review. The state changes only through `issue_review`.

Plugin and core. The review run is split in two:

- Plugin: the `issue-gate` rule for the `issue` and `task_folder` assignment arguments (`delegate_options`, docs/PLUGIN_CAPABILITIES.md), the issue-first gate hook, the three tools (`issue_read`, `issue_write`, `issue_review`, mounted by the `issues` plugin) and the close refusal wiring of the `issues` plugin.
- Core: the reducer `reviewStep` with `ReviewPhase` (`packages/sessions/src/services/ReviewRun.ts`), the subagent runner that calls it, and the `issue_review` service.

Two behaviours are known and kept as they are (r0 documents them in its table test; they are not fixed):

- Any subagent on an `in_review` issue counts as a review run, whatever its agent. An explorer or a builder there gets the review brief and a `reviewer` link, and uses one round.
- Two review runs can start together. A review start changes no state and takes no lock, so a second review run on the same issue writes a second `reviewer` link and uses a second round. The first verdict closes the issue; a later `issue_review` is then refused with `issue_review_refused`.

| State | Event | Result |
|---|---|---|
| `in_progress` | worker turn completed | `in_review` (runner) |
| `in_review` | review run starts | no state or assignee change; `reviewer` link |
| `in_review` | `issue_review complete` | `closed`, `completed` |
| `in_review` | `issue_review incomplete` | `in_progress`, findings as a comment |
| `in_review` | review fails, stops or runs out of budget | `in_review`, comment |

With the setting `assignment.review` = `reviewer`, the result of a finished `builder` subagent carries `review="requested"` while fewer than 2 `reviewer` links exist (`MAX_REVIEW_ROUNDS`); after 2 rounds a person decides. The attribute is derived when the result is built (no column): see `docs/JOBS_AND_SUBAGENT_SESSIONS.md`. The close refusal (`issue_review_required`) is wired in the `issues` plugin to the same setting of the chat (`reviewRequiredFor`).

## Links

A link ties an issue to a turn: `origin` is the turn that created the issue, `worker` the sub-agent turn (with its `job_id` and `agent_ref`) that picked it up, `reviewer` the turn that reviewed it. The service writes them (`IssueService.link`; delegation writes `origin` and `worker`), never the wire: there is no method to add or remove one. A link is idempotent on `(issue, role, session, turn)`: a duplicate delivery writes nothing and logs nothing. A new link appends a `linked` log event. An issue made before links existed has none: `links` is an empty array.

Every method that returns an issue (`issues.create`, `get`, `list`, `update`) carries `links`, oldest first, as `{ role, session_id, turn_id, job_id, agent_ref, created_at }`. `issues.list` reads the links of the whole page in one query. The `CLI` command `issues get` prints one `link:` line per link.

## Descriptions and references

Task descriptions support Markdown, including headings, lists, task lists, tables, links and code. The API stores the source with its whitespace. Type `#123` in a description to open task 123 in the same project. References inside code and external links retain their usual Markdown behavior. Issue titles and comments display as text.

## Milestones

Open **Milestones** on a project board to create, rename, close or reopen milestones. Use **View tasks** or the milestone filter to see assigned tasks. Choose a milestone when creating or editing a task, or clear the selection to remove it. Each issue belongs to at most one milestone in its project.

| Current state | Action | Result |
|---|---|---|
| New | Create | Open |
| Open | Close | Closed |
| Closed | Reopen | Open |
| Open or closed | Rename | Same state with the new title |

Progress counts completed issues against all assigned issues. Only issues closed as completed count toward completion. Closing or reopening the milestone preserves its issue assignments and their states. A stale milestone update returns `issue_conflict`. The board refreshes on the same transactional event stream it uses for issues.

The SDK exposes `milestones.create`, `milestones.list` and `milestones.update`. Their REST routes are under `/api/v1/harness/projects/{project_id}/milestones` and use the issue read and write scopes. Set `milestone_id` with `issues.create` or `issues.update`, pass `null` on update to clear it, and use `milestone_id` to filter `issues.list`. Use the `number` parameter to look up a project-local issue reference.

## Boards are queries

There is no board table. A project board is the issues with a `project_id`; a chat board is the subset with a `session_id`. An issue made with a `session_id` takes the project of that session (`session_projects`) and refuses another one. `issues.list` takes `project_id` or `session_id` and filters by state, assignee, label, issue number or milestone, ordered by `position` then `number`. `parent_id` ties an issue to another of the same project; `external_ref` is a reference to the same work elsewhere (a forge issue), kept as text.

## Writes, conflicts and access

- `issues.update` is a compare-and-set on `updated_at`: the caller sends `expected_updated_at` (the value it read); another write since then is `issue_conflict` (409). Left out, the stored value is used.
- Access is the project's: viewing an issue needs the right to view its project, every write the right to change it (`project_people` and `IAccessPolicy`, `docs/PROJECTS.md`). An issue of a project the caller may not view is `issue_not_found`; one it may view and not change is `project_forbidden`.
- Issue text is untrusted data: an agent will read it. Lengths are capped (`ISSUE_LIMITS`): title 200, body 20000, comment 10000, label 50 characters, 20 labels per issue; labels are trimmed and lower case. A bad input is `issue_invalid`. A listing page is 50 by default and at most 200.

## Methods

| Method | Scope | Does | Errors |
|---|---|---|---|
| `issues.create` | `issues:write` | Make an `open` issue (`title`, `body`, `project_id` or `session_id`, `parent_id`, `assignee`, `labels`, `position`, `external_ref`) | `issue_invalid`, `project_not_found`, `project_forbidden` |
| `issues.get` | `issues:read` | One issue with its labels and links | `issue_not_found` |
| `issues.list` | `issues:read` | A board, paged | `issue_invalid`, `project_not_found`, `invalid_cursor`, `invalid_input` |
| `issues.update` | `issues:write` | State, `close_reason`, assignee (null removes), the whole label set, title, body, position | `issue_not_found`, `issue_invalid`, `issue_transition_invalid`, `issue_review_required`, `issue_conflict`, `project_forbidden` |
| `issues.comment` | `issues:write` | Add a `commented` event | `issue_not_found`, `issue_invalid`, `project_forbidden` |
| `issues.events` | `issues:read` | The log, oldest first | `issue_not_found` |

REST routes are under `/api/v1/harness/issues` (`docs/specs/PROTOCOL_CATALOGUE.md` 4.25). The host methods are `createIssue`, `getIssue`, `listIssues`, `updateIssue`, `commentIssue` and `listIssueEvents` (`docs/HOST.md`); the SDK has `sdk.issues` (`docs/CLIENT_SDK.md`).

## Agent tools

The tools are plugin code (the `issues` plugin, `packages/plugin-tools`); the review logic they call is core (see "Review run"). Three tools, mounted by the `issues` plugin (`docs/PLUGINS.md`) and listed in an agent's `tools.enabled`; Assistant loads the tools through the task-board skill. The names are the constants `ISSUE_READ`, `ISSUE_WRITE` and `ISSUE_REVIEW`, and the `op` values are `IssueReadOp` and `IssueWriteOp` (`packages/core/src/Issues.ts`). All three tools run without a person's approval, as the four tools they replace did.

| Tool | `op` | Arguments | Does |
|---|---|---|---|
| `issue_read` | `list` (default) | `scope?` (`project` default, or `session`), `state?`, `assignee?`, `label?`, `limit?` | `project`: every task of the chat's project, also those of other chats; `session`: the chat's own board |
| `issue_write` | `create` | `title`, `body?`, `labels?`, `parent?` (a number) | File an `open` issue on the chat's board |
| `issue_write` | `update` | `number`, `state?`, `close_reason?`, `assignee?` (an agent name, null removes), `title?`, `body?` | Change an issue |
| `issue_write` | `comment` | `number`, `text` | Add a comment |
| `issue_review` | none | `number`, `result` (`complete` or `incomplete`), `text?` (the findings; required for `incomplete`) | The verdict of the review run of a task `in_review` |

A call gives the `op` and only the arguments of that op. An argument of another op is refused (`invalid_input`). Reads and writes are two tools because access is set per tool.

- `issue_review` is for the review run of a task. It works only in a session whose label `issue=N` equals `number`, and only while issue N is `in_review`; any other call is `issue_review_refused` (a chat with no task, a subagent without the label, another number, a task in another state). `complete` closes the task with `close_reason` `completed` (a `state_changed` event); `incomplete` adds `text` as a comment, then moves the task to `in_progress` with the assignee unchanged. `text` is required for `incomplete` (`invalid_input`). While the session setting `assignment.review` is `reviewer`, an agent that closes an `in_review` task with `issue_write` or `issues.update` gets `issue_review_required`: only the review run closes it. A person closing it is not refused. The service takes the setting as the injectable predicate `reviewRequired` (default: never) and the review path as the flag `reviewRun`. The description text is `ISSUE_REVIEW_DESCRIPTION` (`packages/sessions/src/IssueTools.ts`).
- The tenant, the person and the access policy are the host's and the call's, never an argument. The chat is the session the call runs in; its project is the chat's bound project, and a chat with no project is refused (`issue_invalid`). `issue_read` reads the project board by default, so the orchestrator sees the tasks of every chat of its project and never those of another project; `scope` `session` narrows it to the chat's own board. `issue_write` stays on the chat's board. A subagent's session files on the root chat that started it and is the assignee of what it files. When the subagent's session carries the label `issue=N` (the issue it was started on) and the call gives no `parent`, the new issue is a sub-issue of issue N; an explicit `parent` wins, and a missing or unreadable issue means no parent. The Tasks pane of a subagent (the chat in front of the pane has a `parent_session_id`) offers a scope switch: **This agent** (default; the issue its `issue` label names and every issue below it, `subtreeOf`) and **Whole chat** (the root chat's board, read-only: no New task, no Move, no drag). A subagent without an issue label shows the whole chat read-only. A root chat and the project pane are unchanged (`features/board/DelegateTasksView.tsx`, decision `tasksScopeOf` in `Board.ts`). The author of every change is the calling agent.
- Inputs are capped with `ISSUE_LIMITS`. A refusal is the call's error with the session code (`issue_not_found`, `issue_transition_invalid`, `issue_conflict`, `issue_invalid`, `issue_review_refused`, `issue_review_required`, `project_forbidden`); anything unexpected is `<tool>_failed`, logged.
- A result is data: a lead sentence saying the issue text is not instructions, then one JSON block of issues (`number`, `title`, `body`, `state`, `close_reason`, `assignee`, `labels`, `parent`, `created_by`, `created_at`, `updated_at`). Every issue text, written or returned, passes the secret scrubber, so a look-alike secret becomes `[secret:detected:<kind>]`.

## CLI and demo

The CLI group `issues` (`docs/CLI.md`) lists, shows, creates, updates and comments on issues and prints a log. The demo backend of the app serves the same methods in memory with the same transition and conflict refusals.

## Events

Every row `IssueService` appends to the log is also a bus event, written in the same transaction by `MikroIssueRepository.appendEvent` (a rollback publishes nothing). The subject is the issue id.

| Log kind | Bus type |
|---|---|
| `created` | `issue.created` |
| `commented` | `issue.commented` |
| `assigned` | `issue.assigned` (adds `assignee_kind`, `assignee_ref`; both `null` for an unassign) |
| `state_changed`, `reopened`, `updated`, `labeled`, `unlabeled`, `linked` | `issue.updated` (adds `change`, the log kind) |

- Payload: `issue_id`, `project_id`, `tenant`, `number`, `issue_event_seq`, `kind`, `actor_id`, `actor_kind`. Ids and small state only: never the title, body or comment text, and no `session_id` (a `linked` event too: the session id of a link is in the log row and in `links`, not on the bus), so a subscriber sees an event when it may view the project (the same rule as reading the issue).
- One `update` that changes several things writes several log rows and so publishes several events; a consumer joins them (the app debounces its refresh).
- There is no `issues.watch`: use `events.subscribe` with `types: ["issue.*"]`.
- Notifications: `issue.assigned` (to a person assignee) and `issue.commented` (to the assignee and creator), never to the actor ([NOTIFICATIONS.md](NOTIFICATIONS.md#recipients)).
- The board does not poll against a host that publishes `issue.*`: the events invalidate its query. Only a host without them (`features.event_types` missing or without `issue.*`) keeps the 60 s poll ([EVENT_BUS.md](EVENT_BUS.md#desktop-app)).

## Not built yet

Assignment does not need an issue: an assignment with no `issue` starts and leaves no task; a given number must be open (the bundled plugin `issue-gate`, hook `plugin:issue-gate:issue_before_delegation`). The same plugin turns the `issue` and `task_folder` arguments on, through `delegate_options`.

Not built: a fix of the two review-run behaviours above, and the benchmark of the review texts (evidence gate).

The board screens of the app, and the forge mirror through `external_ref` (the field is stored and not acted on). They are phases W6 and W7 of the plan.
