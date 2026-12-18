Status: Built, steps fc0 to fc4, with decisions D1 to D6 (section 2) as implemented (how it works: docs/PLUGINS.md, "Folders you add"). Supersedes the chat-scope part of [Folder scopes](2026-12-15-folder-scopes-plan.md), whose steps F1 to F5 are built.

# Chat folders: a global library, a list per chat, a project toggle

## 0. Summary

- **Today** the folders a chat can reach are one global JSON list (`workspace.folders.*`, `WorkspaceFolderStore`). It has no session field. The dialog "Folders for this chat" edits that list, so an add or a remove changes **every** chat.
- **Today** every repo added to a project is also written into that list (`registryOf`, `packages/host/src/methods/Projects.ts:50-58`, access `ask`). So every chat reaches every project's repos, the Project column shows them, and removing a repo from a project removes the path from the chat list.
- **Wanted.**
  1. A **global library** of folders (with a default access each). Only the Global scope changes it.
  2. A **list per chat**. A new chat starts with a copy of the library. The dialog edits this list.
  3. Add folder offers a scope: **global** (library and this chat) or **this chat only** (default).
  4. Project folders are **not** listed in `/chats` by default. A per-chat **toggle** adds or removes them.
  5. One resolver gives the reach of a session. The file tools, `bash`, the file tree, terminals, git and the folders note all use it.
- 5 steps. Nothing here changes the system prompt, an agent's instructions, a tool description or the fixed text of a note. Only the list that goes into the `workspace_folders` note changes, so the evidence gate (AGENTS.md) does not apply. A step that must change a fixed text stops and asks.

## 1. What exists (verified in the code, 2026-12-18)

| Place | What it does now |
|---|---|
| `packages/agent/src/tools/WorkspaceFolders.ts:73-150` | `WorkspaceFolderStore`: one file `{ folders: [{ path, access }] }`, one store per file per process. `access` is `ask` or `full`. No scope field. |
| `packages/host/src/methods/WorkspaceFolders.ts:37-75` | `workspace.folders.list/add/remove`. No session id. `full` needs an operator. Add also calls `hostEnsureFolderProject`, then writes the access back. Nothing is published on change. |
| `packages/host/src/methods/Projects.ts:50-58, 229-246` | `registryOf` writes project repos into the global store with `ask` (replaces a `full` entry). `hostFolderProjects` fills the Project column. |
| `packages/sessions/src/services/Projects.ts:184, 331, 370, 391` | `ProjectService` calls the registry on create, repo add, repo remove and project remove. |
| `packages/plugin-tools/src/Builtin.ts:89-96, 119-126` | `foldersOf`: project-bound sessions get only the project's folders. A chat gets the session list plus the whole global list. `reach(undefined)` is the global list. |
| `packages/host/src/Workspace.ts:59-70` | `sessionFolders` reads the global list for a chat. |
| `packages/host/src/Host.ts:3980`, `methods/FilesTree.ts:81-86`, `terminals/Cwd.ts:62-66`, `methods/Terminals.ts:120` | Each reads the global list. Terminals ignore the project binding. |
| `packages/host/src/ProjectBinding.ts:107-119, 187-194` | A project session's folders: its repos (always `ask`) and its reference folders (`ask`). |
| `apps/agent-harness-app/src/features/chat/ComposerModals.tsx:29-43`, `settings/FoldersTab.tsx`, `ProjectFoldersTab.tsx`, `chat/useFolderPaths.ts`, `chat/FoldersChip.tsx` | The dialog, its two tabs, pasted paths and the chip. Scope comes from the route (`useSidebarProject()`), never from the session. |

## 2. Decisions (closed)

| # | Decision |
|---|---|
| D1 | A new chat starts with a **copy** of every library folder, with its access. The copy is made once. A later change in the library does not change existing chats. |
| D2 | Add folder has a scope: `global` (writes the library **and** this chat's list) or `chat` (this chat's list only). The default is `chat`. |
| D3 | The project folders toggle is a per-chat flag. Default **off**. |
| D4 | `full` access stays operator-only, in both scopes. |
| D5 | A chat that exists before this change takes a copy of the library on its first read (lazy copy). A one-time cleanup first removes from the library every path that only a project owns. |
| D6 | A project session is unchanged. It reaches only its own repos and reference folders. The toggle exists only for a chat (`/chats`). |

Open points that have a default and need no answer: the toggle label is "Project folders"; the badge texts are "Global" and "This chat".

## 3. Model

### 3.1 Data

| Item | Spelling | Notes |
|---|---|---|
| Table `session_folders` | columns `session_id`, `path`, `access`, `position`, `created_at` | One row per folder of a chat. Key `(session_id, path)`, the path compared case-insensitively as the store does. Removed with the session. |
| Table `session_folder_prefs` | columns `session_id` (key), `project_folders_enabled`, `seeded_at` | `project_folders_enabled` is an independent yes/no fact (a boolean is right). `seeded_at` is null until the copy of the library was made. |
| Entities | camelCase fields, one to one | `packages/storage/src/orm/mikro/Entities*.ts`, with a migration. |
| Library | the existing `WorkspaceFolderStore` | Unchanged shape. It no longer receives project repos. |

Check the exact table and index spelling against the migration conventions before writing the migration. Use the existing repository pattern of `packages/storage`.

### 3.2 Reach (a pure function)

```
sessionReach(session) =
  if session is project-bound:   projectFolders(session)            // unchanged, D6
  else:                          chatList(session)                  // rows of session_folders
                                 + (prefs.project_folders_enabled ? repos of the chat's project : [])
```

- A chat has no project binding. "The chat's project" means the project the chat is attached to through the sidebar scope or its parent. Step fc2 must find out how a chat names its project today and state it in the commit. If a chat has no project, the toggle is disabled and the list is empty.
- Access of a project folder is `ask`, as today.
- The function is pure over its inputs (rows, flag, project repos) so a table test covers it. It lives with the engine (`packages/plugin-tools` or `packages/host`, whichever already owns `foldersOf`), and one export is used by every consumer.

### 3.3 Transitions (the dialog)

| State | Event | Next state | Effect |
|---|---|---|---|
| Chat list (seeded) | `add(path, access, scope=chat)` | same | insert into `session_folders` |
| Chat list | `add(path, access, scope=global)` | same | insert into the library and `session_folders` |
| Chat list | `remove(path, scope=chat)` | same | delete from `session_folders` only |
| Chat list | `remove(path, scope=global)` | same | delete from the library only. Chats keep their copies |
| Chat list | `set_access(path, access, scope)` | same | update the row in the scope named. `full` needs an operator |
| Chat list | `set_project_folders(enabled)` | same | update `project_folders_enabled` |
| Not seeded | first read or write | Chat list (seeded) | copy the library, set `seeded_at`, then apply the event |
| any | session deleted | gone | rows removed |
| any | event for another session id | unchanged | ignored (stale) |

The seed is idempotent: two concurrent first reads make one copy (the key `(session_id, path)` and a transaction on `seeded_at`).

### 3.4 Wire

- New methods, keyed by session id: `session.folders.list`, `session.folders.add`, `session.folders.remove`, `session.folders.set_access`, `session.folders.set_project_folders`. Spell the names, the argument `scope` and its values (`global`, `chat`) as constants in `packages/core` (wire names have one home, AGENTS.md). `workspace.folders.*` stays and means the library only.
- `session.folders.add` with `scope=global` calls the same library code as `workspace.folders.add`, then inserts into the chat list. It must not create a project as a side effect any more (see fc0).
- One event kind for a change of a chat's list or flag, and one for the library. Publish through the transactional bus path. The app invalidates through the existing invalidation map (`features/events/invalidation/`), not with a new subscription per component.
- The list row carries `origin`: `global` (the path is also in the library) or `chat`. The UI badge reads it.

## 4. Steps

Order: fc0 and fc1 start together (they touch different files), fc2 needs fc1, fc3 needs fc1, fc4 needs all.

### fc0 (M): stop the leak (deps: none)

- `registryOf` no longer writes into the library. A project keeps its repos in `project_repos` only. Remove the registry calls in `ProjectService` that exist only for this, or make the registry a no-op for the library.
- `workspace.folders.add` no longer creates a project (`hostEnsureFolderProject`). The Project column and `hostFolderProjects` stay only if another screen uses them. If none does, remove them and the `project` field from the list row. Check `FoldersTab.tsx:117-147` and the protocol schema.
- One-time cleanup (D5): remove from the library every path that is a project repo and was not added by hand. Because the library cannot tell the two apart, the cleanup removes a path only when a project repo holds it **and** its access is `ask`. State this rule in the commit. Run it once, guarded by a marker in the library file.
- A remove only touches the entry of its own store.
- Tests: table (project repo add and remove x library content; library `full` entry survives a repo add of the same path).

### fc1 (M): per-chat storage, seed and wire (deps: none)

- Tables, entities, migration, repository, seed (D1, D5), the five methods, the constants, the events (section 3.4), the CLI rows if `tests/cli/rows/Folders.rows.ts` lists the methods.
- The `workspace.folders.*` methods publish the library event.
- Tests: transition table (3.3), seed idempotence, `full` needs an operator, stale event ignored, session delete removes rows.

### fc2 (M): one resolver, five consumers (deps: fc1)

- Implement `sessionReach` (3.2) and use it in: `foldersOf` and the `unasked` and `inFullFolder` checks (`Builtin.ts`), the folders note input (`Workspace.ts` `sessionFolders`, `Host.ts:1503`), `Host.ts:3980` (git folders), `FilesTree.ts:81-86`, and the terminal cwd check (`Cwd.ts`, `Terminals.ts:120`). `reach(undefined)` (no session) returns an empty list, not the library.
- A terminal for a project session must not accept a chat-list folder as cwd (the investigation found it does).
- Tests: table (scope x list x toggle x consumer). The existing `tests/host/FolderScopes.test.ts` table is extended, not duplicated.
- Do not change the fixed wording of the folders note.

### fc3 (M): dialog, toggle, settings (deps: fc1)

- `ComposerModals.tsx`: the chat dialog reads and writes `session.folders.*` with the current session id. Title "Folders for this chat". Subtitle states that the list belongs to this chat. Remove the line "in every chat".
- The Add folder form gets a scope control (D2) with the default `chat`. Rows show the badge (`origin`). Remove and access change follow the table in 3.3 and name the scope in the control.
- The toggle "Project folders" sits in the dialog header, next to the search. It is disabled with a hint when the chat has no project (D6).
- Settings, Folders: two sections, "Global" (the library, `workspace.folders.*`) and "This chat" (the current chat, `session.folders.*`, only when a chat is open). The project tab and `projects.repos.*` are unchanged.
- `useFolderPaths.ts` (pasted paths) and `FoldersChip.tsx` read the chat list through the same hooks.
- Invalidation: add the new event kinds to the existing map. Keep the geometry rules of AGENTS.md (chrome height tokens) for the new header controls.
- Tests: component tests for the scope control, the badge and the toggle; extend `tests/app/ProjectFoldersModal.test.tsx` and `FoldersChip.test.ts`.

### fc4 (S): docs, guards, golden row (deps: fc0 to fc3)

- Update `docs/PLUGINS.md` (the given list is per chat now), the page that describes workspace folders (find it with `bun run docs:check` output or a search for `workspace.folders`), and the status line of `2026-12-15-folder-scopes-plan.md` (built F1 to F5; superseded in part).
- Add this spec to `docs/specs/README.md`.
- Add one golden row for folder scope (chat list is per chat; the toggle changes reach). Reuse existing steps and worlds. Run `bun run test:guards` for the stray-literal and ratchet checks. Lower, never raise, `ratchet-exceptions.json`.

## 5. Risks and checks

| Risk | Check |
|---|---|
| The cleanup removes a folder the person added by hand | The rule in fc0 is narrow (project repo with the same path and `ask`). The commit lists what it removes. A path added by hand with `ask` and also held by a project is removed from the library. The chat copy (D5) keeps it for existing chats. |
| An existing chat loses a folder | Lazy seed (D5) copies the library after the cleanup, so it loses only the paths that only a project owned. |
| Two windows disagree | Events (3.4) and the invalidation map. |
| Packaged app differs from dev | Run the `bundle-safety` checklist for the migration and any new file read at run time. |
| Live checks | The real app and window geometry are pending gates for the owner. The swarm does not run them. |
