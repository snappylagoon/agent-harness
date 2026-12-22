# Turn changes scoped to the session: plan (tool paths and bash attribution)

Status: Plan, not built (2026-12-22). Covers options A and B of the investigation. Option C (every session in its own worktree) is kept for the future and is only described in "Not now". How it works today: [Changes](../CHANGES.md).

## Goal

The files changed for a turn show what this session did in that turn. Writes by other sessions, by the person or by a build in the same tree do not show as this turn's work. Nothing is hidden silently: a changed file with no attribution is shown in a separate, collapsed group.

## Today (what is wrong)

- `takeCheckpoint` (`packages/plugin-projects/src/Checkpoints.ts:74`) writes the whole working tree (`git add -A` into a temporary index) as a hidden commit under `refs/agha/checkpoints/<session>/<n>`. A turn is the `git diff` between its start and end checkpoint (`turnChangesFromRefs`, `turnDiffFromRefs` in `packages/host/src/methods/TurnCheckpoints.ts`).
- That diff has no author. Every write in the tree between the two checkpoints counts.
- `Host.trackedRepos` (`Host.ts:3688`) has two modes:
  - **worktree** (the session has a task folder, its own checkout): no leak, unless two sessions share one worktree;
  - **in place** (a project session with no task folder edits the linked repo): several sessions and the person write to one tree. **This is where the leak is.** In place mode takes a new base at each turn start, so changes made between turns are not credited, but changes made at the same time are.
- Undo (`restoreTurns`, `TurnRestore.ts`) restores the whole diff of the turn, so it can also undo another session's file. In place mode is view only, so Undo is already refused there; the leak in worktree mode with a shared worktree is the same bug.

## Rules

1. **Never drop a changed file.** The list is the checkpoint diff, grouped by attribution. A file the diff holds and the ledger does not name goes to the `other` group.
2. **Git data stays exact.** Added and removed lines, statuses and hunks come from `checkpointDiff`, limited to paths. The ledger decides which group a path is in, not what its diff is.
3. **A tool path is exact.** A file tool that succeeded in this session and turn names its path. No guess is needed.
4. **A bash call is attributed by a before and after fingerprint of the dirty paths.** The result is `exact` when no other writer was known to be active in the same repo during the call, and `shared` when one was.
5. **The ledger is written when a tool call ends**, from the tool call's own record, through the transactional bus path (AGENTS.md), not from a poll.
6. **Undo restores the `session` group only** by default. The other groups need an explicit choice in the dialog.

## Design

### Groups

| Group | Meaning | In the list | In totals | Undo |
|---|---|---|---|---|
| `session` | Named by a successful file tool of this turn, or by a bash call attributed `exact` | Open | Counted | Restored |
| `shared` | Changed during a bash call of this turn while another writer was active in the repo | Open, marked "may include another session" | Counted separately | Asked |
| `other` | In the diff, named by no call of this turn | Collapsed, "N other changes in the tree" | Not counted | Not restored |

A path a file tool named is always `session`, even when another session also wrote it in the same turn: the line counts are then the file's whole diff, and the row says so (`also changed by another session`) when the overlap registry shows it.

### The ledger (option A and B share it)

New record `SessionTurnTouch`: `sessionId`, `turnId`, `callId`, `repo`, `path` (relative to the repo root), `op` (`write`, `edit`, `move_from`, `move_to`, `delete`, `bash`), `source` (`tool` or `bash`), `confidence` (`exact` or `shared`), `at`. Stored in a table `session_turn_touches` (migration, entity, repository port), one row per call and path. Cleaned with the session, like the checkpoint refs.

### Option A: tool paths

- The file tools are `file_write` (ops `write` and `edit`) and `move_file` (`BuiltinNames.ts`). The call record (`SessionToolCall.call`, `AiToolCall.input`) holds the path. `move_file` writes two rows (source and destination).
- When a call reaches the state `completed` (not an error), the host resolves each path the same way the tool does (`Workspace.inside`) to a repo and a repo-relative path, then stores a `tool` row. A failed or denied call stores nothing.
- A call in a repo the session does not track stores nothing.

### Option B: bash attribution

`bash` has no declared paths, so the host measures it.

State of one bash call (one reducer, exhaustive events):

| State | Event | Next |
|---|---|---|
| `idle` | call started | `armed` (store the fingerprint before) |
| `armed` | call ended ok or failed | `measured` (take the fingerprint after) |
| `armed` | turn cancelled or session closed | `abandoned` (nothing stored) |
| `measured` | no other writer overlapped | `settled`, rows `exact` |
| `measured` | another writer overlapped | `settled`, rows `shared` |
| `measured` | the fingerprint could not be taken | `unknown` (nothing stored; the files fall in `other`) |

- **Fingerprint:** the set of dirty paths in the repo with a content id each: `git status --porcelain=v1 -z --untracked-files=all` for the names, then `git hash-object` for each name that exists (a missing file has the id `deleted`). The cost grows with the number of dirty paths, not with the repo. A path count limit (for example 5,000) turns the state into `unknown` with a note.
- **Delta:** a path whose id differs between before and after (changed, added, deleted) belongs to the call.
- **Overlap registry (in the host, in memory):** for each repo path, the calls that may write now, with `sessionId`, `callId`, start and end time. A `bash`, `file_write`, `move_file`, `process_start` and terminal call enters it when it starts and leaves when it ends. A call whose time range overlaps the range of a call of another session in the same repo is `shared`. A call that overlaps one of its own session (parallel tool calls) stays `exact` for the session, because both belong to the session.
- **Known limit:** a write by the person, a watcher or a build during a bash call is not known to the registry and is credited to the call. The `shared` group exists for the cases the host can see. A file watcher is not part of this plan.
- Background processes (`process_start`, terminals) write outside any call. Their writes land in `other` unless a later bash call's delta happens to include them. This is shown in the docs.

### Reading the changes

- `turnChangesFromRefs` and `turnDiffFromRefs` take the ledger rows of the turn and return `files` with a `group` on each, plus `added` and `removed` for the `session` group and a separate `shared` and `other` count.
- Stored order: `session`, `shared`, `other`. The wire shape adds `group` and the per-group counts; old readers that ignore `group` still see every file.
- The in-place mode still takes a base per turn start. Both modes use the same ledger.
- A turn recorded before this change has no ledger rows. It shows all files as `session` as today, with no group markers (`legacy`), so old turns do not move files into `other`.

### The app

- `TurnDiffPane`, the turn chip (`TurnChip.tsx`) and the changes list show the `session` group first with its totals, a `shared` group marked "may include another session", and a collapsed "N other changes in the tree" row.
- The turn chip counts the `session` files only, and shows "+N" for the others.
- Undo opens a dialog that names the `session` files, lists the `shared` ones as unchecked, and never lists `other`.
- Sessions with no task folder (in place) keep Undo refused; the grouping still applies to the view.

### Undo

`restoreFromCheckpoint` gets a `paths` option, so `restoreTurns` restores the chosen paths only. The conflict check (`dryRun`) runs on those paths only. `RestoreState` and its table do not change.

## Steps

| Step | Slice | Depends on |
|---|---|---|
| t0 | Facts check: name the tool-call-completed bus event and its payload; confirm `move_file` argument names and how `Workspace.inside` resolves a path; confirm where the host can read the tool call record at completion; write the findings in this spec | none |
| t1 | Ledger: record, entity, migration, repository, port, cleanup with the session; the typed bus event for stored touches | t0 |
| t2 | Option A: the host subscriber that writes `tool` rows when a file tool call completes; table tests (write, edit, move, failed, denied, untracked repo) | t1 |
| t3 | Option B: the fingerprint functions, the overlap registry, the per-call reducer with its transition table; the subscriber that writes `bash` rows; tests for each state and the overlap cases | t1 |
| t4 | Reading: grouped `turnChangesFromRefs` and `turnDiffFromRefs`, the wire shape, `legacy` turns, `paths` option for diff and restore | t2, t3 |
| t5 | App: the grouped list, the chip count, the Undo dialog, the invalidation on the new event; docs `docs/CHANGES.md`; this spec's status | t4 |

Tests (short, one behavior each, tables for cases of one rule):

- tool path table: call kind and result against rows stored;
- bash reducer transition table, including cancel and fingerprint failure;
- overlap table: own parallel calls, other session overlap, no overlap, back to back;
- grouping table: ledger rows against the diff, giving `session`, `shared`, `other`, `legacy`;
- two sessions, one repo, different files: each turn lists only its own file (the scenario of the request);
- undo with `paths`: restores the `session` files, leaves the others, conflict check on those paths only.

Verify with `bun run golden`, `bun run docs:check` and `bun run test:guards`. No wire literal is written twice: group names, ops and sources are `as const` enum objects.

## Risks

- **Cost of the fingerprint** on a tree with thousands of dirty paths. The path limit and the `unknown` state bound it. Measure it in t3.
- **False credit** when the person edits during a bash call. Stated in the docs. The `shared` and `other` groups never hide a file.
- **The overlap registry is per host process.** A second host on the same repo is not seen. The result is `exact` where it could have been `shared`. Stated in the docs.
- **Schema change.** One new table and a wire shape that adds fields only.

## Not now

- **Option C:** every session works in its own worktree, even in place project sessions, with a merge back as the council has. It removes the leak at the root and needs no attribution. It changes how the agent edits the person's checkout, so it is a separate plan.
- A file watcher to attribute writes outside calls.
- The snapshot service for folders that are not git repos (`createTurnSnapshots`): the same ledger can filter its stat and diff by path in a later step.
- A session-scoped branch view (`BranchView`): it reads commits, not turns, and keeps today's behavior.

## Decisions to confirm

1. Undo restores the `session` group by default, `shared` only when chosen (recommended).
2. The `other` group is collapsed and not counted in the turn chip (recommended).
3. Old turns show as `legacy`, all files as `session` (recommended).
