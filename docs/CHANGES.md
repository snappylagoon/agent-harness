# Changes: what each turn did to the working folder, and undo

A session with a working folder keeps a snapshot of it at the start and at the end of every turn. From those snapshots the host answers what a turn changed, shows the diff and puts the files back. The app shows it as a turn chip and a Changes pane. This page says how it works as built; the method tables are in [HOST.md](HOST.md) ("Turn snapshots (service)" and "Turn changes"), the wire in [PROTOCOL.md](PROTOCOL.md), the plan and its decisions in [specs/FREEHAND_ADOPTION_PLAN.md](specs/FREEHAND_ADOPTION_PLAN.md) (F6).

## The snapshot service

`createTurnSnapshots` (`packages/host/src/Snapshots.ts`) keeps one hidden git repository per session, outside the folder, with one ref per turn. The user's folder is never written to, and there is no database table. `checkpoint` never throws: it returns a checkpoint or `{ off: reason }` (`SnapshotOff`: `no_folder`, `home_or_root`, `too_many_files`, `bad_id`, `locked`, `git_failed`, `disabled`). Left out of a snapshot: `node_modules`, `.venv`, `__pycache__`, `.git`, `dist`, `target`, nested git repositories, files over 1 MB and anything `holdsSecrets` flags, so a `.env` never enters the store. More than 50,000 files turns snapshots off for that folder.

The host takes them only when it is given `snapshotsDir`, in the background, never in the turn's path: `<turn id>.base` on `turn.started`, `<turn id>` on `turn.ended`, `turn.failed` and `turn.cancelled`, then the bus event `turn_changes.recorded`. A failure never fails the turn. Details and the git settings for Windows are in HOST.md.


## Workspace sessions

A session in a workspace does not use the hidden snapshot repository. The host takes one hidden-ref checkpoint of each repo worktree per turn, under `refs/agha/checkpoints/<session>/<n>` (the user's index, HEAD and branches are not touched; see [PROJECTS.md](PROJECTS.md) "Checkpoints"). A turn's changes are the diff from the checkpoint before it to its own, so a branch switch during a run shows in the next turn. The wire is the same. With several repos the paths start with the repo name. Undo works by checkpoint ref (see "Undo"). A session with no workspace cannot undo: it is refused with `task_folder_required`.

A project session with no workspace edits its linked git repos in place. The host checkpoints those repos the same way (`Host.trackedRepos`), and takes a base checkpoint at the start of every turn, so a change the person made between turns is not credited to a turn. The list and the diff work; this is view only, and undo is refused with `task_folder_required`. The Branch view still needs a workspace. The hidden refs are not yet removed.

## The feed, scopes and the watch kind

Five REST methods (`packages/protocol/src/methods/TurnChanges.ts`, bodies in `packages/host/src/methods/TurnChanges.ts`):

| Method | Scope | What |
|---|---|---|
| `sessions.turn_changes.list` | `turn_changes:read` | Per ended turn, oldest first: files (`path`, `status`, `from`, `added`, `removed`) and totals |
| `sessions.turn_changes.diff` | `turn_changes:read` | The unified hunks of one file (`path`) or all of a turn |
| `sessions.turn_changes.undo` | `turn_changes:undo` | Put a turn's files back, or the turn and every later one (`after`) |
| `sessions.branch_changes.list` | `turn_changes:read` | Per repo of the workspace: `repo` (folder name), `branch`, `base`, the files (`path`, `status`, `added`, `removed`), `truncated` and `omitted` |
| `sessions.branch_changes.diff` | `turn_changes:read` | The hunks of one file of the branch (`path`, `repo`?), with `binary` and `truncated` |

The scopes are in `packages/protocol/src/Scopes.ts`. Each method answers `{ off: reason }` (a result, not an error) when there are no snapshots. Errors: `session_not_found`, `session_forbidden`, `turn_not_found`, and for undo `turn_changes_conflict` and `task_folder_required`. The branch methods answer `{ off: "no_folder" }` for a session that is not in a workspace.

The watch: `changes()` (`packages/host/src/methods/Changes.ts`) turns the bus event into the `DomainChange` kind `turn_changes` (`{ seq, sessionId, turnId, files }`), so a client refreshes without polling. The command line has `agha sessions turn-changes ls | diff | undo` and `agha sessions branch-changes <session>` and `agha sessions branch-changes diff <session> <path>` (`apps/agent-harness-cli/src/commands/TurnChanges.ts`, [CLI.md](CLI.md)).

## Branch changes

The branch view is not per turn: it is what the branch of each repo worktree changed since its recorded base (`branch.<name>.base`, then the default branch). `sessions.branch_changes.list` reads the file list and the line counts only. It is capped at 500 files per repo: `truncated` and `omitted` say what is not listed. `sessions.branch_changes.diff` reads the patch of one file when a person opens it, cut at 1 MB (`truncated`). A repo whose base does not resolve shows `base: null` and no files. The git work is in `packages/plugin-projects/src/BranchDiff.ts` and the bodies in `packages/host/src/methods/BranchChanges.ts` ([PROJECTS.md](PROJECTS.md) "Branch diff and restore").

## Undo

Only a session in a workspace can undo. Any other session is refused with `task_folder_required` (409, `detail: {}`); the hidden snapshot repository no longer restores. An undo is all or nothing and file level, and it is one run of a small machine (`packages/host/src/methods/TurnRestore.ts`): asked, then checked, then written, or refused. For each repo it finds the checkpoint before the turn and, with `after`, the end checkpoint of the last turn, and puts the files back from the first one (files the turn added are deleted, the others are written back). It checks every repo before it writes any: a file the person changed since the range ended, in any repo, or a turn that is still running refuses the whole undo with `turn_changes_conflict` (409) and the paths in `detail.conflicts` (with several repos a path starts with the repo name). Nothing is merged. On success it publishes the audit event `turn_changes.undone` and answers `{ undone }`. The undo of the conversation only (a rewind) is another path and is not changed.

## In the app

`apps/agent-harness-app/src/features/changes/` holds it: `useTurnChanges.ts` (one query per session, refreshed by the feed), `TurnChip.tsx` (the chip on an ended turn card, such as "3 files +12 -4"), `ChangesPane.tsx` (the `changes` pane: turns newest first, files, the diff by `DiffView.tsx`, undo behind a confirmation that names the files), `Changes.ts` (the pure texts: chip, conflict, off) and `Focus.ts` (open the pane on a turn). [APP.md](APP.md) ("Changes pane and turn chip") has the behaviour and the test hooks.

## The `bash:inside_folder` allow rule

The engine's `allow` entry `bash:inside_folder` (the composer's "Accept edits" mode wrote it until that mode was removed in favour of Always ask, Auto decide and Full access; the app no longer offers or writes it, the engine and old sessions still honour it). It is `BASH_INSIDE_FOLDER` in `packages/agent/src/tools/ShellWrites.ts`. `bashUnasked` then lets a command run without asking when `writesInsideFolder(command, root, shell, cwd)` is true: the command has a write and every write target resolves, from the text alone, inside the real session folder and not to a place of secrets. It is conservative: a variable or `~` in a path, a subshell, `cd`, a program that is not a known reader or writer (`curl`, installs, `git`), the folder itself, `..` and `.git` all refuse, and the call asks as before. `classifyCommand` stays the first gate. It is a guardrail, not a sandbox; the snapshot is the undo. See [AGENT_LOOP.md](AGENT_LOOP.md) and [PLUGINS.md](PLUGINS.md).

## What is verified

Unit and happy-dom tests cover the service, the host methods, the protocol, the command line, the app's pure parts and list, and the `writesInsideFolder` table. The live WebView2 spec `tests/e2e/Changes.webview2.ts` ran on Haiku on 2026-12-12 and passed (5 of 5): the chip, the diff, the undo and its conflict work in the real app. The checkpoint time on a 20,000 file folder (kill criterion of F6) has not been measured.
