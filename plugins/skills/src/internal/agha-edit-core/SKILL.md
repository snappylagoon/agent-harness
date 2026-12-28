---
name: agha-edit-core
description: Edits the harness core safely in a git worktree and proves the change in a candidate instance with the candidate tools.
when_to_use: The person asks to change the harness core (packages, apps, API, engine) and the session has the candidate tools (`candidate_start` and others). Desktop UI is `agha-edit-ui`. A plugin panel is `agha-ui-plugin`.
loading: on_demand
---
Context: you change the core in your own worktree and prove it in a second running copy. Reference: `docs/SELF_EDIT.md`. Not built yet: the proof bundle and promotion. The person reviews your branch.

## Limits

- Work only in `agent-harness-worktrees/<slug>` on branch `self/<slug>` (for `core-builder` sessions with `candidate_*` tools and no project `task_folder`). A project `builder` delegate bound to a task folder works inside its task folder (`workspaces/<slug>/<repo>`) instead — see `agha-worktrees`.
- Never edit, build or run in the main checkout or the running install. Never touch the live data folder, port or executable. The hook `builtin:protected_paths` refuses the main checkout.
- Never push, merge, force, `reset --hard` or switch to `main`. Commit locally.
- No new dependency. Live model runs only on Haiku.

## Loop

1. New worktree: run `bun install --frozen-lockfile` once, in the background with a log. Else `candidate_start` fails `no_dependencies`.
2. Edit in the worktree.
3. Run targeted gates only: typecheck of the touched package, and the touched tests. Every command has a timeout. Run long ones with `process_start` and read the log. A log that does not grow for 2 minutes is stale: `process_stop` it and report it.
4. Commit locally. The candidate checks the build against the commit.
5. `candidate_start` with `worktree`. It starts a second copy on a free port with temp data, waits for `listening` and `/healthz`, and checks the build id. On `build_id_mismatch`: commit, then start again.
6. `candidate_call` (`id`, `method`, `params`) to see the change. It sends only to your candidate.
7. UI change: serve the app with `process_start`, aim it at the candidate url, and look with `candidate_view` (`id`, `app_url`, `mode`: `screenshot`, `dom` or `console`). Only local urls open.
8. On an error: `candidate_logs`, `log_read` on `logFile`, or `candidate_status`.
9. `candidate_stop` before you fix and repeat. Stop every candidate you started, also on failure.

## Report

End with: files changed, commands run, results with counts. Never claim a result you did not see.

## Protected paths: always ask the person

`Scopes.ts`, `Permissions.ts`, `FilePaths.ts`, `ShellRisk.ts`, `BuiltinHooks.ts`, `tests/guards/**`, golden manifests, `scripts/Golden.ts`, `config/agents/**`, `.github/**`, auth, secrets, sidecar launch code.

The hook asks in every mode. Do not work around it. If the person refuses, report and stop.

`bash` is not a sandbox. Stay inside the worktree on purpose.
