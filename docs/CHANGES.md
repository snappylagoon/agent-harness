# Changes: what each turn did to the working folder, and undo

A session with a working folder keeps a snapshot of it at the start and at the end of every turn. From those snapshots the host answers what a turn changed, shows the diff and puts the files back. The app shows it as a turn chip and a Changes pane. This page says how it works as built; the method tables are in [HOST.md](HOST.md) ("Turn snapshots (service)" and "Turn changes"), the wire in [PROTOCOL.md](PROTOCOL.md), the plan and its decisions in [specs/FREEHAND_ADOPTION_PLAN.md](specs/FREEHAND_ADOPTION_PLAN.md) (F6).

## The snapshot service

`createTurnSnapshots` (`packages/host/src/Snapshots.ts`) keeps one hidden git repository per session, outside the folder, with one ref per turn. The user's folder is never written to, and there is no database table. `checkpoint` never throws: it returns a checkpoint or `{ off: reason }` (`SnapshotOff`: `no_folder`, `home_or_root`, `too_many_files`, `bad_id`, `locked`, `git_failed`, `disabled`). Left out of a snapshot: `node_modules`, `.venv`, `__pycache__`, `.git`, `dist`, `target`, nested git repositories, files over 1 MB and anything `holdsSecrets` flags, so a `.env` never enters the store. More than 50,000 files turns snapshots off for that folder.

The host takes them only when it is given `snapshotsDir`, in the background, never in the turn's path: `<turn id>.base` on `turn.started`, `<turn id>` on `turn.ended`, `turn.failed` and `turn.cancelled`, then the bus event `turn_changes.recorded`. A failure never fails the turn. Details and the git settings for Windows are in HOST.md.


## Task folder sessions

A session in a task folder does not use the hidden snapshot repository. The host takes one hidden-ref checkpoint of each repo worktree per turn, under `refs/agha/checkpoints/<session>/<n>` (the user's index, HEAD and branches are not touched; see [PROJECTS.md](PROJECTS.md) "Checkpoints"). A turn's changes are the diff from the checkpoint before it to its own, so a branch switch during a run shows in the next turn. The wire is the same. With several repos the paths start with the repo name. Undo is not built for these sessions: it answers `{ off: "no_folder" }`.

## The feed, scopes and the watch kind

Three REST methods (`packages/protocol/src/methods/TurnChanges.ts`, bodies in `packages/host/src/methods/TurnChanges.ts`):

| Method | Scope | What |
|---|---|---|
| `sessions.turn_changes.list` | `turn_changes:read` | Per ended turn, oldest first: files (`path`, `status`, `from`, `added`, `removed`) and totals |
| `sessions.turn_changes.diff` | `turn_changes:read` | The unified hunks of one file (`path`) or all of a turn |
| `sessions.turn_changes.undo` | `turn_changes:undo` | Put a turn's files back, or the turn and every later one (`after`) |

The scopes are in `packages/protocol/src/Scopes.ts`. Each method answers `{ off: reason }` (a result, not an error) when there are no snapshots. Errors: `session_not_found`, `session_forbidden`, `turn_not_found`, and for undo `turn_changes_conflict`.

The watch: `changes()` (`packages/host/src/methods/Changes.ts`) turns the bus event into the `DomainChange` kind `turn_changes` (`{ seq, sessionId, turnId, files }`), so a client refreshes without polling. The command line has `agha sessions turn-changes ls | diff | undo` (`apps/agent-harness-cli/src/commands/TurnChanges.ts`, [CLI.md](CLI.md)).

## Undo

An undo is all or nothing and file level. Files the turn added are deleted, the others are written back from the turn's start snapshot, a rename is reversed, and the audit event `turn_changes.undone` is published. Before writing anything it compares each file with the state when the last turn of the range ended: a file the person changed since, another session working in an overlapping folder, or a turn of the range still running refuses the whole undo with `turn_changes_conflict` (409) and the paths in `detail`. Nothing is merged.

## In the app

`apps/agent-harness-app/src/features/changes/` holds it: `useTurnChanges.ts` (one query per session, refreshed by the feed), `TurnChip.tsx` (the chip on an ended turn card, such as "3 files +12 -4"), `ChangesPane.tsx` (the `changes` pane: turns newest first, files, the diff by `DiffView.tsx`, undo behind a confirmation that names the files), `Changes.ts` (the pure texts: chip, conflict, off) and `Focus.ts` (open the pane on a turn). [APP.md](APP.md) ("Changes pane and turn chip") has the behaviour and the test hooks.

## The `bash:inside_folder` allow rule

The engine's `allow` entry `bash:inside_folder` (the composer's "Accept edits" mode wrote it until that mode was removed in favour of Always ask, Auto decide and Full access; the app no longer offers or writes it, the engine and old sessions still honour it). It is `BASH_INSIDE_FOLDER` in `packages/agent/src/tools/ShellWrites.ts`. `bashUnasked` then lets a command run without asking when `writesInsideFolder(command, root, shell, cwd)` is true: the command has a write and every write target resolves, from the text alone, inside the real session folder and not to a place of secrets. It is conservative: a variable or `~` in a path, a subshell, `cd`, a program that is not a known reader or writer (`curl`, installs, `git`), the folder itself, `..` and `.git` all refuse, and the call asks as before. `classifyCommand` stays the first gate. It is a guardrail, not a sandbox; the snapshot is the undo. See [AGENT_LOOP.md](AGENT_LOOP.md) and [PLUGINS.md](PLUGINS.md).

## What is verified

Unit and happy-dom tests cover the service, the host methods, the protocol, the command line, the app's pure parts and list, and the `writesInsideFolder` table. The live WebView2 spec `tests/e2e/Changes.webview2.ts` ran on Haiku on 2026-12-12 and passed (5 of 5): the chip, the diff, the undo and its conflict work in the real app. The checkpoint time on a 20,000 file folder (kill criterion of F6) has not been measured.
