Status: N1 to N5 built (2026-12-09): the note-source list, the environment note (`EnvironmentNote.ts`, `SystemInfo.ts`) and the session setting `notes.enabled` (default `[environment, git]`; `user` off unless named). Section 9 points chosen: 1 and 2 not built (no manual refresh; the setting is per session and per type through the layers), 3 the working folder stays in the system piece, 4 `user_name` stays in the git block. N3 (the git note, `GitNote.ts`, `GitReader.ts`) choices: the snapshot is kept in memory per session, keyed by each repo's `branch@HEAD sha`, and not persisted (a restart re-tells once); the caps are constants (status 20 lines, commits 5, subject 100 characters); secret-named paths are filtered from status; the task folder's worktrees are read when a task folder is active. N4 (user note, `UserNote.ts`): off unless notes.enabled names user; name and email from git config in the session folder or the notes.user setting per field; point 4 stays: user_name remains in the git block; the app and core hide every leading note (a gap found: only the first was hidden). N5 (golden live test G61 in `tests/golden/notes`) is written, not run: its live run is the owner's gate; the plan is built except that gate. The shape was agreed in chat: reuse the turn note, no new wire parameter. Defaults in section 4 are recommendations for the owner to confirm.

# Environment notes: telling the model where it works

## 1. Purpose

Claude Code tells its model the working folder, whether it is a git repo, the platform and shell, today's date, a git snapshot (branch, status, recent commits) and the user's git name and email. Our own engine tells the model its working folder (a system piece), the folders a person gave (a turn note) and the project (a turn note), and nothing else: no date, no OS, no git state. A model that writes shell commands (the `bash` tool replaces the file tools) needs the OS, the shell and the branch it is on. This plan adds that information as **turn notes**: in the user message, never in the system text, written when it changes.

## 2. What exists (investigation, 2026-12-09)

| Piece | Where |
|---|---|
| The turn note | `packages/agent/src/TurnNote.ts`: `AiTurnNote {name, text, idle}`, `aiMessageWithTurnNotes(user, history, notes)`. A note is a leading text part `<note name="...">` of the turn's user message, stored with it, replayed byte for byte, written on the first turn and again only when the text differs from the last note of its name. A harness with its own loop (a CLI) is not handed notes. |
| Where notes enter | `Agent.ts:172` (`note`), `Request.ts:34`, `Turn.ts:330`, `plugin-agent/src/Host.ts:186`. |
| Who builds them | `packages/host/src/Host.ts:977`: the host builds a list in a stable order: `foldersNote(...)` (`Workspace.ts:77`), then `projectNote(binding)` (`ProjectBinding.ts:110`). The list is built inline. |
| The system text | `config/system_prompt.md` plus the `workspace` piece (the working folder path) and the skills list (`docs/SYSTEM_PROMPT.md`). No date, OS or git. |
| Git helpers | the shared `runGit`, the probe and the marker reader in `packages/plugin-projects` (branch, default branch and remotes without the git binary). |
| Redaction | the host's redactor scrubs resolved secrets from tool results, traces and stored text (`docs/SECRETS.md`). |
| Session settings | layers 3 and 4, one home per setting (`packages/sessions/src/records/Settings.ts`). |

## 3. Shape

Three new notes beside the two that exist. Each is `{name, text, idle}`. The text is `key: value` lines in a fixed order, so equal state gives equal bytes.

```
<note name="environment">
date: 2026-12-09
platform: win32 (x64)
os_version: Windows 11 Enterprise 10.0.26300
shell: PowerShell 5.1
timezone: Europe/Lisbon
</note>

<note name="git">
This is a snapshot taken when the session started or the branch changed. It does not update: run git for the live state.
repo: agent-harness (C:\Users\...\agent-harness)
  branch: main
  default_branch: main
  user_name: <name>
  status:
    M docs/APP.md
    ?? work/
  recent_commits:
    54f3b4dc Merge feature/projects-sidebar: the Chats and Projects toggle
    bfa12221 Merge feature/folder-auto-project: ...
</note>

<note name="user">
name: <name>
email: <email>
</note>
```

| Note | Content | Told | Idle (nothing to tell) |
|---|---|---|---|
| `environment` | date, platform and arch, OS version, the real shell (the same helper as the `bash` tool), timezone | first turn; again when any line changes (the date, once a day) | never |
| `git` | one block per repo of the session's folder or project: branch, default branch, git user name, status (at most 20 lines, a count line past that), recent commits (at most 5, subjects cut at 100 characters) | first turn; again only when branch or HEAD changes, never for a working-tree change | not a git folder, or git cannot answer and no marker reader result |
| `user` | the person's name and email | only when the section is on; again when it changes | off |

- The folders note (`workspace_folders`) and the project note stay as they are and keep the facts they own (the folders given, the project, its repos and task folder). The `git` note adds only branch history and status, so a branch is not told twice with different words.
- In a project session the `git` blocks are the repos' worktrees when a task folder is active, the linked checkout otherwise.
- The working folder path stays in the `workspace` system piece for now (open point 3).
- Cache: a note appends to the user message and never rewrites the history, so a changed date or branch costs only the tokens of one note, not the prefix.
- Order in the message: `workspace_folders`, `project`, `environment`, `git`, `user`.

## 4. Policy

| Question | Rule |
|---|---|
| Sections | session setting `notes.enabled`, a list of note names, default `["environment", "git"]`; `user` is never on unless the setting names it. The folders and project notes are not part of it (they have their own rules). |
| Name and email | `user_name` in the `git` block comes from `git config user.name`; the `user` note takes name and email from `git config user.name` and `user.email`, or the setting `notes.user` when set. Off by default: both go to the model provider like any message. |
| Snapshot | taken on the first turn of a session and again when the branch or HEAD sha differs from the last note; the note says it is a snapshot. |
| Failure | a git call that fails or times out (2 s each) omits that repo's block (the marker reader still gives branch and remotes, no status or commits). A note never fails or delays a turn beyond the timeout. |
| Secrets | the text passes the host's redactor before it becomes a note (commit subjects and paths can hold a token). A secret-named path (`.env`, `*.pem`) is left out of the status list. |
| CLI harnesses | not handed notes (existing rule); Claude Code and Codex add their own. |
| Display | a client may hide a note by its `<note name="...">` wrapper; the app hides the new names too (checked in P4). |

## 5. Code shape (the refactor)

The host builds the notes list inline (`Host.ts:977`). Replace it with a small list of **note sources**:

```ts
type NoteSource = {
  name: string;                                        // the note's name, a shared constant
  build(session: SessionNoteContext): Promise<AiTurnNote | null>;  // null: nothing to tell
};
```

- `SessionNoteContext` holds what a source needs: the session, its settings, the folder (or project binding), a clock and a git reader (injected, so tests need no real git or clock).
- Sources are registered in one array in a stable order (`packages/host/src/Notes.ts`): folders, project, environment, git, user. The folders and project notes move onto it without changing their text.
- Names are shared constants (`NoteName`), imported by the sources, the settings and the app (the guards forbid a second literal).
- Sources are async with a timeout each; a throwing source is skipped and logged as a host event, never fails the turn.

## 6. Phases

| Phase | Scope | Acceptance |
|---|---|---|
| N1 | `Notes.ts` source list; the folders and project notes move onto it with byte-identical text; `NoteName` constants | existing tests for both notes pass unchanged; a table test fixes the order |
| N2 | `environment` note (clock, platform, shell helper, timezone) and the `notes.enabled` setting with its layer, `docs/SESSIONS` or settings docs | first turn writes it; unchanged second turn does not; a new day writes it once (fake clock); off writes nothing |
| N3 | `git` note: snapshot, caps, redaction, per repo, worktree-aware, marker fallback | temp repo: branch and commits told; a commit on the same branch re-tells (HEAD changed), an edit to a file does not; git missing still gives branch from the marker reader; a token in a commit subject is redacted |
| N4 | `user` note, the settings docs, the app hides the new notes, docs (SYSTEM_PROMPT.md, PLUGINS.md, AGENT_SESSIONS.md, PROJECTS.md), changelog | the note appears only when enabled; the app does not show the wrapper |
| N5 | golden live test (a new id, in the style of G60): the model answers 'which branch and which shell' from the notes alone | structure: both notes in the first user message, the answer names the branch and shell |

## 7. Tests

AGENTS.md style: one behaviour each, tables for the rules (rendering, when a note is re-told, caps, redaction, failure per source), `aiMessageWithTurnNotes` with a fake history, a fake clock and a fake git reader, temp repos for the git cases, `bun run test:guards` green. No test depends on the machine's real date, OS or git config.

## 8. Risks

- **Stale information.** A date or a snapshot can go stale mid-session; the note says it is a snapshot and the model has `bash` for the live state.
- **Privacy.** The path of the folder, the branch, commit subjects and the user's name go to the model provider, as with Claude Code. Email stays opt-in. The setting shows what is sent.
- **Prompt injection.** Commit subjects and file names are attacker-controlled text when a repo is untrusted: they sit in a user-message note and are labelled data; the redactor does not stop instructions. Cap and quote them; treat the git note like other external content.
- **Cost.** Each note adds tokens once per change; the caps bound it.
- **Windows.** The shell and OS strings must match the `bash` tool's helper, and paths use the platform's separators.

## 9. Open points

1. Should the `git` note refresh on a manual action ('refresh context') as well as a branch change?
2. Should `notes.enabled` be per session type as well as per session (the settings layers allow it)?
3. Should the working folder path leave the system piece and move into a note, so the system text is the same for every session (better cache sharing across sessions)?
4. Is `user_name` in the `git` block enough, or should the `user` note be the only place for a name?

## 10. Decisions (owner, 2026-12-09)

1. Reuse the turn note: no `extra_context` wire parameter, no protocol or SDK change.
2. Environment, git and user are separate notes, built by the host through a source list.
3. Recommended defaults, to confirm: `user` off; git snapshot on the first turn and on a branch or HEAD change; status capped at 20 lines and commits at 5.
