# Code review: the description of the tool `review`

Status: Built. No benchmark was run: the tool is new, so no earlier text changed and no row of `tests/guards/evidence-gate.json` is touched. A benchmark of the wording, and of the reviewer agent that will use it, is open (step cr5 of [the plan](../2026-12-17-code-review-plugin-plan.md)).

## Context

The plugin `code-review` ([CODE_REVIEW.md](../../CODE_REVIEW.md)) adds one tool, `review`. The text the model reads is `REVIEW_TOOL_DESCRIPTION` in `packages/plugin-code-review/src/Tool.ts`. The input schema (`REVIEW_INPUT_SCHEMA`) has a `description` on the arguments that need one: `existing_code` ("the exact code the finding is about, copied from the diff"), `background`, `include`, `exclude` and `state`.

## The description

Keep the record of a code review. `op`: `start` (a new review from `mode`, `base`, `head`, `files` with each file's unified `diff`; files that cannot be reviewed are listed with the reason), `file` (file `findings` for a `review_id`: each needs `path`, `content`, `existing_code` copied from the diff, `category` and `severity`; lines are found from `existing_code`; a repeat is dropped), `done` (`review_id`, `path`, `state` DONE or FAILED: call it once per file when you have reviewed it), `read` (`review_id`, optional `path`: the files, the findings, what is already filed and the report), `triage` (`finding_id`, `state` confirmed, dismissed, false_positive, applied or pending, optional `note`), `finish` (`review_id`: closes files still open as failed and gives the final state), `cancel` (`review_id`). A review belongs to this chat, or to `project_id` when given. File findings only for files of the review, only for code the change touches, and do not repeat what `read` shows as filed.

## Where the wording comes from

The last sentence and the `existing_code` rule are the rules of the Open Code Review prompts that drive its quality: no comment on a file outside the review set, none on unchanged code, none repeated ([investigation](../2026-12-17-open-code-review-investigation.md), section 7). They are not measured on our models yet.
