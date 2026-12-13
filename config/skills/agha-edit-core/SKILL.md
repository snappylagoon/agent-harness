---
name: agha-edit-core
description: Explains how an agent edits the agent-harness core safely, in its own git worktree, proves the change in a candidate instance with the candidate tools, and what needs the person.
when_to_use: The person asks to change the harness core itself (packages, apps, the API, the engine), and the session has the candidate tools (`candidate_start` and the others). A change to the desktop UI is `agha-edit-ui`; a plugin panel is `agha-ui-plugin`.
loading: on_demand
---
# Editing the harness core

Full page: `docs/SELF_EDIT.md`. Plan: `docs/specs/SELF_EDIT_CORE_PLAN.md`. Built so far: the candidate loop below. Not built yet: the proof bundle, the handover to the running install and the promotion (phases S2 and S3). Today the person reviews your branch and promotes it.

## Where you work

- Only in your own worktree: `agent-harness-worktrees/<slug>` on branch `self/<slug>`. Run every command with it as the working directory.
- Never edit, build or run anything in the main checkout or the running install, never touch the live data folder, port or executable. The hook `builtin:protected_paths` refuses the main checkout.
- Never push, merge, force, `reset --hard` or switch to `main`. Commit locally.
- No new dependency. Live model runs only on Haiku.

## The loop

0. A new worktree has no node_modules: run `bun install --frozen-lockfile` in it once (in the background with a log; it takes about a minute) before the first `candidate_start`, which otherwise fails `no_dependencies`.
1. Make the edit in the worktree.
2. Run targeted gates only: the typecheck of the package you touched and the test files you touched or that exercise the change. Never the full suite unless your brief says so. Give every command a timeout; run a long one in the background with `process_start` (arguments `command`, `name`, `workdir`, `env`) and read its log. A log that did not grow for 2 minutes is stale: `process_stop` it and report it.
3. Commit locally (the candidate checks the build against the commit).
4. `candidate_start` with `worktree` (the folder you edited; `workdir` is optional). It starts a second copy of the program on a free port with a temp data folder, a token and a key of its own, waits for `listening` and `/healthz`, and checks that the build id equals the worktree commit; if not it stops and fails `build_id_mismatch` (commit, then start again). It answers `{id, pid, url, port, logFile, dataDir, buildId, worktree}`.
5. `candidate_call` (`id`, `method`, `params`) to see the change: `method` is a catalogue name such as `sessions.create`; it answers `{status, body}`. It sends only to the candidate you started.
5b. For a UI change, serve the app yourself (`process_start` of the app dev server in the worktree, pointed at the candidate url) and look at it with `candidate_view` (`id`, `app_url` as `http://127.0.0.1:<port>`, `mode` `screenshot`, `dom` or `console`). Only local urls are opened; no Edge or Chrome installed is `no_browser`.
6. On an error, `candidate_logs` (`id`, `tail`, `level`, `since`, `until`, `offset`, `limit`) or `log_read` on its `logFile`; `candidate_status` (`id`) shows state, health and the last lines.
7. `candidate_stop` (`id`, `grace_seconds`) before you fix and repeat from step 1. Stop every candidate you started, also on failure.

## What the proof bundle will hold (not built)

The commit sha, the gate reports, the candidate log summary, the diff and the cost. Until it exists, end with a report of what changed (files), the commands you ran and the results with counts. Never claim a result you did not see.

## Protected paths always need the person

The permission, scope and file-path rules (`Scopes.ts`, `Permissions.ts`, `FilePaths.ts`, `ShellRisk.ts`), `BuiltinHooks.ts`, `tests/guards/**`, the golden manifests, `scripts/Golden.ts`, `config/agents/**`, `.github/**`, auth, secrets and the sidecar launch code. The hook asks in every mode; do not work around an ask. If the person refuses, report it and stop.

`bash` is not a sandbox: the hook is a text match, so stay inside the worktree on purpose.
