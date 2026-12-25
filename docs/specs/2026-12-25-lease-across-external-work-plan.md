# Lease held across external work: plan

Status: Built 2026-12-25 (steps l1 to l6), with the gaps listed here.

Built:
- l1: `MikroUnit.outside(fn)`, `leaseSafe`, `assertLeaseFree`, `LeaseHeldAcrossExternalError`, `setStrictExternalLease` (the strict preload turns it on) and the host-log kind `lease_across_external`. Test: `tests/storage/LeaseOutside.test.ts`.
- l2: `ProjectService` and `ProjectWorkspaceService` run git through `outsideSafe`; `worktree_*` tools use two units; `worktree_write` has a per-project queue and the tool error `queue_aborted`. Tests: `tests/sessions/ProjectsLeaseSafe.test.ts` (service methods and the host methods `createProject` and `createProjectWorkspace`, so b10 has a test), `tests/sessions/WorktreeTools.test.ts`.
- l3: the journal flush retries on a lease timeout (host-log `journal_retry`, bound 120 s), and a tool lease timeout returns the retryable tool error `database_busy`. Tests: `tests/sessions/JournalRetry.test.ts`, `tests/agent/ToolLeaseTimeout.test.ts`.
- l4: the at-risk scan collapses ignored folders (`--directory`); `addWorktree` is idempotent. Tests: `tests/projects/WorktreeSafety.test.ts`, `tests/projects/Worktrees.test.ts`.
- l5: the memory and history search query embedding runs outside the lease (`tests/sessions/QueryVectorLease.test.ts`); the guard `tests/guards/NoGitInUnit.test.ts`.
- l6: docs (STORAGE, LOGGING, HOST, AGENT_SESSIONS) and this status.

Not built, or not proven:
- Audit result: the audit of the host methods found no site that the scan sees, and made no commit. The exception list `gitInUnit` in `tests/guards/ratchet-exceptions.json` is empty. The tool audit fixed only the query embedding.
- `assertLeaseFree` is wired into the two git runners only. The tool shell (`Bun.spawn`), model calls and `fetch` under a unit are not guarded by it.
- `NoGitInUnit` is a text scan: it sees git in the same function that opens the unit, and nothing deeper in a call chain.
- No acceptance test blocks git for 20 s. `WorktreeTools.test.ts` proves the lease is free and a read finishes in 100 ms while a write is blocked in git; it does not run a turn to show that none ends with `database_busy`.
- The l4 item "background lane of the git scheduler" was not checked or changed in this work.
- The golden gate was not run by the steps; the final stage runs it.

## Problem

The database has one connection and one lease (`ConnectionTransactions` in `packages/storage/src/orm/mikro/Unit.ts`). A unit takes the lease at its first statement and keeps it until `commit` or `rollback`. The nested lease guard ([plan](2026-12-24-nested-lease-guard-plan.md)) catches a unit that opens a second unit. It does not catch one unit that awaits slow external work (git, a shell, the network) while it holds the lease.

Evidence (host log and `sidecar-stderr.log`, 2026-12-25): the tool `worktree_write` opens the unit `worktrees.open` (`packages/plugin-tools/src/Worktrees.ts`, `packages/sessions/src/WorktreeTools.ts`, function `calling`). Inside it, `ProjectWorkspaceService.create`, `sync` and `remove` run git. One call waited 20 s for `git ls-files --others --ignored` and timed out. The unit held the lease for 15 to 20 s. Every other unit waited and failed with `lease_timeout`, among them the journal flush of the turn (`turn.execute`). The turn ended with `database_busy` ("nothing of it was kept"). Six `worktree_write` calls failed in a row. The scale plan names the same flaw as step b10 ([host scale plan](2026-12-23-host-scale-and-stress-plan.md)): `projects.create` and `projects.workspaces.create`.

Rule this plan adds: a unit never awaits slow external work while it holds the lease.

## Steps

| Step | Layer | Change |
|---|---|---|
| l1 | Primitive and guard | `outside` on the unit, and a strict-mode guard for external calls under the lease. |
| l2 | Fix the git sites | Git run from a service unit releases the lease first; the worktree tool serialises per project. |
| l3 | Resilience | A busy database delays a turn; it does not end it. |
| l4 | Cheap git | The ignored-file scan is cheap, and `create` is idempotent. |
| l5 | Audit | Every other tool or method that opens a unit and awaits external work. |
| l6 | Docs | Pages of `docs/` and the status of this spec. |

l1, l3 and l4 are independent. l2 and l5 need l1. l6 needs all of them.

### l1. Primitive and guard

- `MikroUnit.outside(label, fn)` (or the name the code fits best): commits the unit if it is active (this releases the lease), runs `fn` with no lease held, and lets the unit begin again lazily at its next statement. It is legal only when the caller accepts that the writes before the call are committed. It must work with the flow token of the nested lease guard (the flow is released, then a new token is made).
- Export a helper that wraps any async function so it runs through `outside` when the unit is active (for a git runner).
- Guard: `assertLeaseFree(what)`. In strict mode it throws `LeaseHeldAcrossExternalError` (names the holder label and `what`) when the current flow holds the lease. In normal mode it logs the new host-log kind `lease_across_external` (warn, holder, what, stack) and goes on. Document the kind in `docs/LOGGING.md`.
- Wire the guard into the one place each: the git runner (`runGitAsync` and the sync runner in `packages/plugin-projects`), `Bun.spawn` for the tool shell is out of scope unless it runs under a unit.
- The strict preload (`tests/setup/NestedLeaseStrict.ts`) turns the new guard on too.
- Tests (`tests/storage/`): table tests: outside releases the lease (a parallel unit gets it while `fn` runs); the unit works after `outside`; a nested unit inside `fn` passes; the guard throws in strict mode and logs in normal mode; a flow with no lease passes.

### l2. Fix the git sites

- `ProjectService` and `ProjectWorkspaceService` (`packages/sessions/src/services/Projects.ts`, `ProjectWorkspaces.ts`) call git while their unit is active. Give them a lease-safe runner (the l1 wrapper) so every git call releases the lease first. Order each method as read, then git, then one short write, where the code allows it, so that no half state is committed before git.
- `worktreeTools` (`packages/sessions/src/WorktreeTools.ts`): the unit is used only to resolve the session and project and to check access. After that the unit must not stay open across git.
- One `worktree_write` at a time per project (a per-project queue in the tool; queued calls wait, they do not fail).
- Host methods `projects.create` and `projects.workspaces.create` (b10): no lease across the git await.
- Tests: a fake runner that blocks; while it blocks, a second unit takes the lease within 100 ms (table over create, sync, remove, recreate); no `lease_timeout`.

### l3. Resilience

- The journal flush (`packages/sessions`, the `turn.execute` unit named in the log) keeps its buffer and retries with backoff on `LeaseTimeoutError` instead of abandoning the turn. Bound the total wait (for example 2 minutes) and then fail with the cause `database_busy` as today. Log each retry.
- A tool call that gets `LeaseTimeoutError` returns a tool error the agent can read (a retryable error, for example kind busy) and the turn continues. Reuse the existing tool error type.
- Do not edit a tool description, the system prompt or any guarded text (evidence gate).
- Tests: flush retries and succeeds when the lease frees; flush fails after the bound; a tool lease timeout does not end the turn.

### l4. Cheap git

- `git ls-files --others --ignored --exclude-standard` (the scan in `packages/plugin-projects`, find it with a grep for `ls-files`) must not walk `node_modules` and other big ignored trees on every call: use `--directory` or a pathspec that skips them, or cache the result per worktree for a short time. Keep the output the callers need; add a test that shows the call count or the argument list.
- `create` of a worktree is idempotent: if the folder and branch of a half-made worktree exist (a retry after a failed turn), it continues or reports it, and does not fail again with a name clash. Add a test.
- Worktree git reads that are background work use the background lane of the git scheduler (`GitScheduler.ts`), if they do not already.

### l5. Audit

- With the guard from l1 in strict mode, find every site that awaits git, a spawn, a fetch or a model call inside a unit: the tools `files`, `memory`, `issues`, `task_board`, `timers`, and the host methods in `packages/host/src/methods`. Fix each with the l1 wrapper or by splitting the unit. Do not change files owned by l2 (the two services and `WorktreeTools.ts`).
- Each site that cannot be fixed now goes into an exception list in `tests/guards/ratchet-exceptions.json` (the list may only shrink) with the reason in the commit message. A guard test scans for `unitOfWork(` labels that call `runGit` in the same function.
- Report the audit as a table in the step's final message (site, what it awaits, fixed or listed).

### l6. Docs

- `docs/STORAGE.md` (the lease, `outside`, the guard), `docs/LOGGING.md` (the `lease_across_external` kind), `docs/HOST.md` (git and the lease). Do not edit `AGENTS.md` (the evidence gate hashes it). Add this spec to the index in `docs/specs/README.md` and set its status.

## Acceptance

- A `worktree_write` that blocks on git for 20 s does not stop another unit from taking the lease, and no turn ends with `database_busy` because of it.
- The strict guard throws in tests for any git call made under the lease; the exception list is short and named.
- The golden gate (`bun run golden --tier=fast`) passes except the known failures.

## Not in scope

- A runner process outside the host (see the investigation in the chat of 2026-12-25; a spec follows the host CPU profile).
- Changing the 15 s lease timeout.
