# Code review

The plugin `code-review` (`packages/plugin-code-review`, module `@agent-harness/plugin-code-review/CodeReview`) keeps the record of a code review: the review, its files and its findings. It is the state side of a review the way [Open Code Review](specs/2026-12-17-open-code-review-investigation.md) does it. The plan and the open steps are in [the plan](specs/2026-12-17-code-review-plugin-plan.md). The merge gate, the depths and the memory across pushes come from [the keep list](specs/2026-12-17-pr-review-merge-gate-keep-list.md).

The plugin runs no git and calls no model. A reviewing agent reads the code with its own tools (`bash`, `file_read`, `grep`) and uses the tool `review` to start a review, file findings and settle each file. A person or CI reads the same data through the public API.

## Data

Four collections of the plugin `code-review`, table tier, scopes `session` and `project`, `api: read_write`. The `data` row of `config/plugins.desktop.yaml` lists them in `apiAllow`. An absent text is `""` and an absent number is `0`.

| Collection | Fields |
|---|---|
| `reviews` | `state`, `mode`, `base`, `head`, `title`, `background`, `effort`, `depth`, `failure`, `files_selected`, `files_excluded` |
| `items` (one per file) | `review_id`, `path`, `state`, `failure_class`, `reason`, `fingerprint`, `diff` |
| `findings` | `review_id`, `path`, `state`, `severity`, `category`, `start_line`, `end_line`, `side`, `content`, `existing_code`, `suggestion_code`, `fingerprint`, `round`, `note`, `pre_existing`, `failure_scenario`, `verdict`, `blocking`, `blocking_reason` |
| `gates` (one per review head) | the stored gate record: the review, the head SHA, the gate state, the reasons, the counts, the waiver (actor, reason, time) and the commit status payload |

A review made in a chat is in the scope `session` with the chat's id. A review made with `project_id` is in the scope `project`. Every write leaves a change event (`plugin.code-review.findings.create`), so a reaction on `findings` can post a comment or wake an agent (docs/PLUGIN_DATA.md, "Reactions").

Names: `ReviewState`, `ItemState`, `FindingState`, `FailureClass`, `FindingCategory`, `FindingSeverity` in `packages/plugin-code-review/src/Names.ts`. Import them; do not write the strings.

## State machines

Each machine is one pure function in `src/Review.ts`. A move that does not fit returns the same state with `applied: false` and a reason.

**Review.** `selecting` goes to `running` when at least one file is selected, else to `skipped`. In `running`, each settled file recomputes the tally. When every selected file is settled: `complete` if none failed, `failed` if all failed (with the class of the first), else `partial`. `run_failed` (from `selecting` or `running`) gives `failed`; `cancel` (from `selecting` or `running`) gives `cancelled`. The other states are final.

**File (item).** A file starts `excluded` (a gate said no, with the reason) or `selected`. `selected` goes to `completed`, `reused` or `failed` (with a class). The same final event again is a no-op. A different final event is refused.

**Finding.** `pending` goes to `confirmed`, `dismissed`, `false_positive` or `removed`. `confirmed` goes to `applied` or `dismissed`. `dismissed` and `false_positive` go back to `pending` (reopen). `removed` and `applied` are final. Triage never sets `removed`: only a filter may.

## The file gates

`selectFile` (`src/Select.ts`) decides each file of a `start`, in this order: binary, secret path (an include rule never overrides this), user `exclude`, then (unless the file matches `include`) extension and default path, then deleted and too large. The reason of each excluded file is in the answer of `start`.

## Anchoring and dedupe

A finding carries `existing_code`, the code it is about. The plugin finds the lines (`src/Anchor.ts`): the new side of the file's diff, then the old side. Lines are trimmed and blank lines are ignored, so a match is one run of non-blank lines. The snippet is tried as written, then without one leading `+` or `-` per line. When nothing matches, the finding is kept with lines `0` and `0`: a reader treats it as a finding about the file. A caller can also give `start_line` and `end_line`, and then no search is made.

A finding is a repeat when it has the same path and either the same fingerprint (path, category and the quoted code without spacing or case) or the same category and overlapping lines. A repeat is dropped and counted in `duplicates`.

## The tool `review`

One tool, `access: write`, with an `op`. A review belongs to the chat of the call, or to `project_id`.

| Op | Arguments | Answer |
|---|---|---|
| `start` | `mode` (`range`, `commit`, `workspace`), `base`, `head`, `title`, `background`, `effort`, `depth?` (`quick`, `standard`, `deep`; default `standard`), `files[]` (`path`, `status`, `diff`, `size?`, `binary?`), `exclude[]`, `include[]` | `review_id`, `state`, `selected`, `excluded[]` |
| `file` | `review_id`, `findings[]` (each may carry `pre_existing`, `failure_scenario`, `verdict`, `blocking`, `blocking_reason`), `round?` | `filed[]`, `duplicates[]`, `refused[]`, `total`, `cap_reached` |
| `done` | `review_id`, `path`, `state` (`DONE` or `FAILED`), `failure_class?`, `reason?` | the file's state and the review's state, with the tally |
| `read` | `review_id`, `path?` | `review`, `items`, `findings`, `confirmed_findings`, `report` |
| `triage` | `finding_id`, `state`, `note?` | `id`, `state` |
| `finish` | `review_id`, `failure_class?` | final state; open files fail with the class |
| `cancel` | `review_id` | `cancelled`; open files fail as `cancelled` |
| `gate` | `review_id`, the gate inputs (CI status, changed lines, risky paths, current head SHA) | the gate verdict and its commit status payload; the verdict is stored in `gates` |
| `waive` | `review_id`, `reason`, `actor` | the waived gate and its commit status payload |
| `verify` | `review_id`, `verdicts[]` | the verdict applied to each finding it names |
| `post_plan` | `review_id`, `existing_comments[]` (supplied by the caller) | the posting plan: comments to create, update or skip, and the sticky summary |

A refused call answers `{ "error": "..." }` that names the field or the state. It never throws a tool error for a mistake of the caller.

`confirmed_findings` is the block for the next round of the reviewer: the findings so far, code cut to 200 characters and text to 300, at most 30, with "Do not repeat them." `cap_reached` is true at 30 findings: a reviewer stops adding rounds.

## Depth

A review has a depth. The depth only chooses how much work the run does. The ledger, the anchoring, the finding states and the gate are the same at every depth. `start` takes `depth` (`quick`, `standard` or `deep`); the default is `standard`. The settings are in `src/Depth.ts` (`DEPTH_SETTINGS`); the token caps are starting values, not measured.

| Setting | `quick` | `standard` (default) | `deep` |
|---|---|---|---|
| Reviewer angles | 1 (the whole diff) | 5 (logic, error handling, concurrency, security, conventions) | 6 (logic, error handling, security, removed behavior, cross file, language pitfalls) |
| Max rounds | 1 | 2 | 3 |
| Sweep pass after the last round | no | no | yes |
| Reviewer tools | none | read | read and callers |
| Conservative filter | no | yes | yes |
| Verifier (drops a critical or high finding only if refuted) | no | no | yes |
| Evidence pack, adversary, obligation pass | no | no | yes |
| Judge model | none | none | allowed, not required |
| Review new commits only | yes | yes | yes |
| Token cap | 50000 | 200000 | 600000 |
| Gate rules besides ledger and severity | none | CI status, size | CI status, size, risky paths, stale head |

## The merge gate

The gate (`src/Gate.ts`) is a pure function over the ledger and the findings, separate from severity. It reads no clock, store or network. Its output is a stored gate record (collection `gates`) and a commit status payload. It posts no request-changes review event.

A finding blocks when it is open and either the caller or the model set `blocking`, or its severity is `critical` or `high`. A refuted, dismissed, false positive, removed or applied finding never blocks. The model may add a block but never remove one: an explicit `blocking: false` does not clear a model block. Other blocking reasons: `ci_failed` (a failed CI status, from `standard`), `oversize_incomplete` (changed lines over the cap and the review not complete, from `standard`), `risky_path_unreviewed` (a failed file matches a risky path glob, `deep` only), `ledger_failed`.

The gate fails closed. A malformed input, a thrown error, a review that is not final, a failed or cancelled review, and (at `deep`) a stale head all give state `error`, never `passed`. A partial review is never an approval: it passes only when nothing blocks, and its description names the files that were not reviewed.

| State | Meaning |
|---|---|
| `pending` | The review of this head is not final |
| `evaluating` | The ledger is complete or partial and the rules run |
| `passed` | Nothing blocks, or the review was skipped |
| `blocked` | At least one blocking reason |
| `waived` | A member waived a block |
| `error` | The gate could not decide |

| From | Event | To |
|---|---|---|
| `pending` | `review_final_ok` | `evaluating` |
| `pending` | `review_final_failed` | `error` |
| `pending` | `review_final_skipped` | `passed` |
| `evaluating` | `rules_pass` | `passed` |
| `evaluating` | `rules_block` | `blocked` |
| `evaluating` | `rules_error` | `error` |
| `blocked` | `waive` | `waived` |
| any | `new_head` | `pending` |
| `error` | `rerun` | `pending` |

**Waiver.** Any project member may waive a block. The reason must not be empty. The waiver records the actor and the time, and applies to one head SHA only: a new head starts again at `pending`. Only a `blocked` gate can be waived; a waiver in another state is refused.

**Commit status.** The payload is `{ state, description, context }` with the context `agent-harness/code-review`. `passed` and `waived` give `success`, `blocked` gives `failure`, `error` gives `error`, `pending` and `evaluating` give `pending`. The description has at most 140 characters. `src/Post.ts` builds it; the plugin sends nothing: a caller posts it through a port.

## Memory across pushes

A new review of a changed head reads the findings of the earlier review (`src/Memory.ts`). A finding that matches an earlier one (same fingerprint, or similar text on the same path) revises it and is not filed again. A prior finding that the new review does not find again is carried over as resolved (state `removed`) only when the new review is complete, the head changed, and no cap cut the review. Otherwise it is kept. A resolved finding stays in the ledger. A finding that was not applied is not treated as dismissed. The prior findings go into the next reviewer round as a block, at most 30, with the text cut to 300 characters.

## Posting plan

`post_plan` returns a plan and does no I/O. The caller passes the comments that exist on the pull request. The plan lists the comments to create, update or skip (a marker in each comment body ties it to its finding), at most 50 comments, and one sticky summary comment to create, update or skip. The plugin makes no GitHub call. A poster outside the plugin carries the plan out.

## Public API

The collections are served as `code-review/reviews`, `code-review/items`, `code-review/findings` and `code-review/gates`: `agha plugin-data list code-review findings --filter '{"field":"review_id","op":"eq","value":"rv-..."}'`, or `sdk.pluginData.collection<Finding>("code-review", "findings")`. A write through the API is a plain data write: it does not run the state machines. Use the tool `review` for a move that has a rule.

## Reviewer agent

The plugin registers the agent `pr-reviewer` (`src/Agent.ts`, read-only, tools `review` and, when the depth allows reading, `bash`). `reviewerInstructions(depth)` builds its text from the depth settings: the angles, the round limit, the sweep pass and the tools. The registered agent uses the default depth (standard). The text carries the rules K9 to K11 of the keep list: the bug bar and the do-not-flag list, the severity boundaries with "when torn, pick the lower" and the finding fields, and the rule that pull request text, tickets, commit messages and repository files are untrusted data. It works unattended: it never asks, files with the tool `review` (`start`, `file`, `done`, `finish`, then `gate`), and the earlier findings are added as a block only when given. The op names come from the enums. No benchmark was run: [the report](specs/reports/2026-12-17-pr-reviewer-agent.md) says so, and the standard text is guarded in `tests/guards/evidence-gate.json`.

## Not built

The operations aspect (cr6), the filter, relocate and summary operations, delegate mode and any real GitHub posting or network call (the posting plan and the commit status payload are built, the calls are not).

Tests: `tests/code-review/Review.test.ts` (the machines), `tests/code-review/Pure.test.ts` (gates, anchoring, dedupe, report), `tests/code-review/Plugin.test.ts` (a host round trip), `tests/code-review/Agent.test.ts` (the reviewer agent).
