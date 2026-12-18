# Code review: the description of the tool `review`, with the merge gate ops

Status: Built. No benchmark was run. The text below is new model-facing wording, written from the op contract of the gate and not measured on any model. A benchmark of the wording, and of the reviewer agent that uses it, is open. This report exists so that the guard row `review_description` in `tests/guards/evidence-gate.json` names a report; it is the first row for this text, because [the first report](2026-12-17-code-review-tool-description.md) added the tool before the text was guarded.

## What changed

The description of the tool `review` (`REVIEW_TOOL_DESCRIPTION` in `packages/plugin-code-review/src/Tool.ts`) now names:

- an optional `depth` on `start` (quick, standard or deep; standard when absent);
- the finding fields `failure_scenario`, `pre_existing` and `blocking`;
- that `finish` carries earlier findings of the same base over;
- four ops: `verify` (record verdicts), `gate` (evaluate the merge gate and return a commit status), `waive` (a project member waives a blocked gate for one head, with a reason) and `post_plan` (what to create, update or skip, from comments the caller read; nothing is posted).

The input schema gained the arguments of these ops (`depth`, `verdicts`, `actor`, `head_sha`, `ci_status`, `changed_lines`, `risky_paths`, `current_head`, `existing_comments`, `max_inline`, `severity_floor`) and the finding fields above.

## The description

Keep the record of a code review. `op`: `start` (a new review from `mode`, `base`, `head`, `files` with each file's unified `diff`; files that cannot be reviewed are listed with the reason), `file` (file `findings` for a `review_id`: each needs `path`, `content`, `existing_code` copied from the diff, `category` and `severity`; lines are found from `existing_code`; a repeat is dropped), `done` (`review_id`, `path`, `state` DONE or FAILED: call it once per file when you have reviewed it), `read` (`review_id`, optional `path`: the files, the findings, what is already filed and the report), `triage` (`finding_id`, `state` confirmed, dismissed, false_positive, applied or pending, optional `note`), `finish` (`review_id`: closes files still open as failed, gives the final state and carries earlier findings of the same base over), `cancel` (`review_id`). `start` takes an optional `depth` (quick, standard or deep; standard when absent). A finding may also carry `failure_scenario`, `pre_existing` and `blocking`. Merge gate: `verify` (`review_id`, `verdicts`: each `finding_id` and `verdict` confirmed, plausible or refuted), `gate` (`review_id`, optional `ci_status`, `changed_lines`, `risky_paths`, `current_head`: rules over the ledger and findings; returns the gate state and a commit status; it fails closed, so an error is never a pass), `waive` (`review_id`, `reason`, `actor`: a project member waives a blocked gate for this head only), `post_plan` (`review_id`, `existing_comments` you read from the pull request: returns what to create, update or skip; nothing is posted). A review belongs to this chat, or to `project_id` when given. File findings only for files of the review, only for code the change touches, and do not repeat what `read` shows as filed.

## Where the wording comes from

The gate wording follows the owner's decisions in [the keep list](../2026-12-17-pr-review-merge-gate-keep-list.md): three depths with standard as the default, a gate that fails closed, a waiver with a reason that holds for one head, and a model flag that can add a block and never remove one. Evals come before reviewer prompt text, so no reviewer instruction changed here.
