# issue_read project scope: built, not benchmarked

Status: Built, not benchmarked.

## Context

The orchestrator read only the board of its own chat with `issue_read`. Asked for the project task board, it saw only its own delegation tasks and said the board was empty. `issue_read` now has a `scope` argument, and a plain call returns the whole project board.

## Gated texts that changed or are new

- `issue_read` description (`ISSUE_READ_DESCRIPTION`): now says "the task board of this project" and names `scope`. It is a guarded text from this change (row `issue_read_description`).
- The `scope` argument description of `issue_read`: "`project` (default): every task of the project. `session`: only this chat's own."

## What was built

`scope` is `project` (default) or `session` (`IssueReadScope`). `project` lists every task of the project the session is bound to, including tasks of other chats. `session` keeps the old list of the chat's own board. `issue_write` is unchanged. A chat with no project is still refused. Code tests cover each rule.

## What was NOT measured

- Whether the orchestrator picks `project` when the user asks for the board, and `session` when it needs only its own tasks.
- Whether a default of the whole project floods a delegate with tasks it does not need (tokens per `issue_read`).

## Benchmark design

Ask the orchestrator on the live profile, in a project with tasks of several chats, for the board, for its own tasks and for a task by state. Compare the tasks returned with the expected ones and count tokens per call. This needs approval for a paid run.
