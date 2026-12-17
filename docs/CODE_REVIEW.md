# Code review

The plugin `code-review` (`packages/plugin-code-review`, module `@agent-harness/plugin-code-review/CodeReview`) keeps the record of a code review: the review, its files and its findings. It is the state side of a review the way [Open Code Review](specs/2026-12-17-open-code-review-investigation.md) does it. The plan and the open steps are in [the plan](specs/2026-12-17-code-review-plugin-plan.md).

The plugin runs no git and calls no model. A reviewing agent reads the code with its own tools (`bash`, `file_read`, `grep`) and uses the tool `review` to start a review, file findings and settle each file. A person or CI reads the same data through the public API.

## Data

Three collections of the plugin `code-review`, table tier, scopes `session` and `project`, `api: read_write`. The `data` row of `config/plugins.desktop.yaml` lists them in `apiAllow`. An absent text is `""` and an absent number is `0`.

| Collection | Fields |
|---|---|
| `reviews` | `state`, `mode`, `base`, `head`, `title`, `background`, `effort`, `failure`, `files_selected`, `files_excluded` |
| `items` (one per file) | `review_id`, `path`, `state`, `failure_class`, `reason`, `fingerprint`, `diff` |
| `findings` | `review_id`, `path`, `state`, `severity`, `category`, `start_line`, `end_line`, `side`, `content`, `existing_code`, `suggestion_code`, `fingerprint`, `round`, `note` |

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
| `start` | `mode` (`range`, `commit`, `workspace`), `base`, `head`, `title`, `background`, `effort`, `files[]` (`path`, `status`, `diff`, `size?`, `binary?`), `exclude[]`, `include[]` | `review_id`, `state`, `selected`, `excluded[]` |
| `file` | `review_id`, `findings[]`, `round?` | `filed[]`, `duplicates[]`, `refused[]`, `total`, `cap_reached` |
| `done` | `review_id`, `path`, `state` (`DONE` or `FAILED`), `failure_class?`, `reason?` | the file's state and the review's state, with the tally |
| `read` | `review_id`, `path?` | `review`, `items`, `findings`, `confirmed_findings`, `report` |
| `triage` | `finding_id`, `state`, `note?` | `id`, `state` |
| `finish` | `review_id`, `failure_class?` | final state; open files fail with the class |
| `cancel` | `review_id` | `cancelled`; open files fail as `cancelled` |

A refused call answers `{ "error": "..." }` that names the field or the state. It never throws a tool error for a mistake of the caller.

`confirmed_findings` is the block for the next round of the reviewer: the findings so far, code cut to 200 characters and text to 300, at most 30, with "Do not repeat them." `cap_reached` is true at 30 findings: a reviewer stops adding rounds.

## Public API

The collections are served as `code-review/reviews`, `code-review/items` and `code-review/findings`: `agha plugin-data list code-review findings --filter '{"field":"review_id","op":"eq","value":"rv-..."}'`, or `sdk.pluginData.collection<Finding>("code-review", "findings")`. A write through the API is a plain data write: it does not run the state machines. Use the tool `review` for a move that has a rule.

## Not built

The reviewer agent and its rules, the `review` operations (filter, relocate, summary), delegate mode and the PR comment poster are steps cr5 to cr8 of the plan.

Tests: `tests/code-review/Review.test.ts` (the machines), `tests/code-review/Pure.test.ts` (gates, anchoring, dedupe, report), `tests/code-review/Plugin.test.ts` (a host round trip).
