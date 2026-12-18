Status: Built, steps F1 to F5. The chat-scope part (the chat folder list) is superseded by [Chat folders: library, list per chat, project toggle](2026-12-18-chat-folder-scopes-plan.md).

# Folder scopes: chat folders, project folders, shared-folder picker

## 0. Summary

- **Today** the folders a person gives the model (`workspace.folders.*`, one JSON file) are one list for every session. A project session reaches its own repos **and** that whole list, and the composer's Folders modal shows the whole list in a project. The previous fix only changed the chip.
- **Wanted.**
  1. A chat session (no project) reaches only the folders added in chat sessions. That list is shared by all chat sessions.
  2. A project session reaches only that project's folders (its repos). A folder added in a project belongs to that project alone. Nothing added in chat or in another project leaks in.
  3. Adding a folder to a project offers a picker of folders already used by **at least two projects**, so the same folder is easy to link again. Not every known folder.
- **Approach.** Do not invent a second store. A project's folders are its repos (`projects.repos.*`), a chat's are the existing workspace list. The work is (a) stop the engine from merging the chat list into project sessions, (b) make the modal scope-aware, (c) add one read method for shared folders and a picker.
- 5 items, 3 waves. S is under a day, M one to three days. Nothing here changes the system prompt, an agent's instructions or a tool description (the folders note is built text, checked in section 6), so the evidence gate does not apply.

## 1. What exists (verified in the code)

| Place | What it does now |
|---|---|
| `packages/agent/src/tools/WorkspaceFolders.ts` | `WorkspaceFolderStore`: one file, `{ folders: [{ path, access }] }`, one store per file in the process |
| `packages/plugin-tools/src/Builtin.ts:81` | `foldersOf(context)` = the session hook's folders (repos + reference folders) **then every folder of the store**. This is the leak into project sessions |
| `Builtin.ts:106,110,111` | `bashUnasked`, `inFullFolder` read `store.list()`: a `full` chat folder lets writes and moves run unasked **in a project session too** |
| `packages/host/src/Host.ts:1223` and `Workspace.ts:59` | The folders note is built with `sessionFolders(root, ...)`, which calls `folders()` with no session, so the model of a project session is told the global list |
| `packages/host/src/ProjectBinding.ts:163` | `foldersOf(context)`: the bound project's repos (always access `ask`) and the session's reference folders |
| `FoldersChip.tsx` | Fixed in `6624003`: in a project it reads `projects.repos.list` |
| `ComposerModals.tsx:31` | The Folders modal renders `FoldersTab`, which always reads `workspace.folders.list`. This is the bug in the screenshot |
| `workspace.folders.add` | Also makes a project for the folder (`hostEnsureFolderProject`); the modal's Project column shows it |
| `projects.repos.add/list/remove` | Link a folder to one project; refused when that project holds it already. `useFolderPaths.ts` already calls it for pasted paths in a project |

## 2. Scope model

A session has exactly one folder scope, derived from whether it is bound to a project (`ProjectBindings.get(sessionId)`):

| Scope | Folders the model may reach besides its own working folder | Where they are added | Where they are removed |
|---|---|---|---|
| Chat (no project) | The workspace list (`workspace.folders.*`) | `workspace.folders.add` | `workspace.folders.remove` |
| Project P | P's repos and P's reference folders. Nothing else | `projects.repos.add` on P | `projects.repos.remove` on P |

Rules:
- A folder in the chat list is never reachable from a project session, and a repo of P is never reachable from a chat or from another project. Linking the same path in two projects makes two independent entries.
- Access: chat folders keep `ask` or `full`. Project repos stay `ask` (the project has no access setting yet, `ProjectBinding.ts:86`). So `full` access has no effect in a project. Said in the UI (section 5).
- No transition table is needed for the scope: it is derived from the binding on each call, never stored. The one lifecycle in the UI, the picker, is in section 5.

## 3. Items

### Wave 1: the engine stops leaking (the correctness part)

**F1 (M): `foldersOf` is scope-aware.**
- `Builtin.ts`: a new option `projectBound?: (context: ToolCallContext) => boolean`. `foldersOf(context)` returns the session hook's folders only when it is true, else the session folders plus the store list (today's behaviour).
- `Workspace.ts`: `rowsWithSessionHooks` passes it, from `ProjectBindings.get(sessionId) !== null`.
- `unasked` for `bash`, `write_file`, `edit_file`, `move_file`: use the folders of the call's session, not `store.list()`. `AiUnaskedCall` already carries `conversationId`; the write lambdas need it passed (`plugin-agent/src/Tools.ts:124` passes it to the bash one today). In a project session the `full` list is empty, so these ask.
- The folders note (`Host.ts:1223`): `sessionFolders` takes the session, so a project session is told **no** chat folders (its repos are in the project note). A change here changes the note's text only when the list changes; it does not touch the fixed wording, so no gate row.
- Tests (table-driven, `tests/host`): scope x {chat folder reachable, own repo reachable, other project's repo refused, `full` chat folder unasked write}. Plus one cold-start check that the note of a project session lists no chat folder.

### Wave 2: the modal and the project add

**F2 (S): the composer's Folders modal is scope-aware.**
- `ComposerModals.tsx`: `Content` gets the scope (`useSidebarProject()`). Chat: today's `FoldersTab`. Project: a `ProjectFoldersTab` over `projects.repos.list/add/remove` (reusing `CollectionToolbar`, the table and the grid; columns Folder, Branch or kind, Actions; no Access select, since it is fixed at ask).
- Title and line follow the scope: "Folders for this chat" / "Folders for this project" with the right sentence ("Besides its own folder, the model can reach these, in every chat." vs "...only in this project.").
- The chip, the modal and the Settings > Folders page read the same scope. Settings > Folders stays the chat list and says so in its subtitle ("Folders for chats"); a project's folders are managed in Settings > Projects (already there, `ProjectsTab.tsx` `AddRepoForm`).
- Tests: `tests/app/FoldersChip.test.ts` (extend), a UI test that the modal in a project lists only that project's repos and an add calls `projects.repos.add`.

**F3 (S): adding in a project goes through `projects.repos.add`.**
- The "Add folder" form in a project calls `projects.repos.add({ projectId, path })`, not `workspace.folders.add` (which would put it in the chat list and make a project of it). `AddFolderForm` takes a `target` (chat | project id). The pasted-path flow (`useFolderPaths.ts`) already does this.

### Wave 3: shared folders

**F4 (M): `projects.folders.shared` (read).**
- New method in `packages/protocol/src/methods/Projects.ts`, REST `GET /projects/folders/shared`, scope `projects:read`, params `{ exclude_project_id?: string }`. Result `page({ path, projects: [{ id, name }] })`: every path that is a repo of **two or more projects the caller may view**, with those projects. `exclude_project_id` leaves out folders that project already holds.
- Host: one query over `projects.listRepos` for the caller's projects, grouped by the real path (same `samePlace` rule: Windows case and separators). No new table. Cost is linear in repos; add an index only if it measures slow.
- Not shared: a path held by one project, and anything in the chat list. Counted by distinct project, so two repos of one project at one path count once.
- Register in the Mirror, the client SDK, the CLI row table, the conformance cases, the demo host (`demo/Projects.ts`). The existing guards list these places.
- Tests: table (0, 1, 2, 3 projects; same project twice; case-different paths; a project the caller cannot view; `exclude_project_id`).

**F5 (M): the picker in the project's Add folder form.**
- Above the path field: "Folders other projects share" with a searchable list from `projects.folders.shared`, each row "name, path, used by A, B". Selecting a row fills the path; Add links it (`projects.repos.add`). Typing or Browse still works for any other folder.
- Picker state (one reducer, `FolderPickerState.ts`):

| State | Event | Next |
|---|---|---|
| Loading | list ok | Ready(items) |
| Loading | list error | Failed(message) (the path field stays usable) |
| Ready | pick row | Picked(path) |
| Picked | edit path | Ready |
| Picked | add ok / add error | Closed / Picked + error |
| any | stale list result for an older project | ignored |

- Empty list: the picker is hidden, not an empty box.
- Tests: reducer table; a UI test (list shown, pick fills the path, add calls `projects.repos.add`, a folder the project holds is not offered).

## 4. Migration and compatibility

- The existing chat list is unchanged and stays the chat list. Nothing is moved or deleted.
- Folders the user added earlier through the global list that they wanted in a project must be linked to that project once (the picker makes it a click only when two projects already share it; otherwise Browse or paste).
- A host with no workspace list (`workspace_folders_not_configured`) still works for projects: F2's project tab does not need it.
- Behaviour change for running sessions: a project session loses access to the chat list on its next turn. Said in the docs.

## 5. UI notes

- Chip, modal title and tooltip say the scope: "This project's folders" / "Folders the model can also reach".
- In a project the access is fixed at Ask; the tab says "Writes ask first" in the header line instead of showing a select.
- Chrome geometry rules (`--chrome-height`, `--chrome-control-height`) apply to the toolbar; verify the row geometry in a window, not only in DOM tests.

## 6. Gates and docs

- Evidence gate: no change to `config/system_prompt.md`, an agent's instructions, a tool description or the meter line. The folders note keeps its fixed text; only the list it receives changes. Checked before building: if the note text must change, stop and write the benchmark report first.
- Docs: `docs/PLUGINS.md` ("Folders you add"), `docs/PROJECTS.md`, `docs/APP.md`, and the API table for the new method; `bun run docs:check` and `bun run test:guards` (the new method is registered where the guards look).
- Tests while developing: the scoped files only. At the end: `bun run golden --tier=fast`, then `--tier=app` for the modal.

## 7. Sequence and sizes

| Id | Item | Size | After |
|---|---|---|---|
| F1 | Engine scope (`foldersOf`, unasked, note) | M | none |
| F2 | Scope-aware modal and project tab | S | none |
| F3 | Project add through `projects.repos.add` | S | F2 |
| F4 | `projects.folders.shared` | M | none |
| F5 | Picker | M | F3, F4 |

F1, F2 and F4 can run in parallel; F3 and F5 follow.

## 8. Open questions (recommended answer first)

1. **Does adding a chat folder still make a project for it?** Today `workspace.folders.add` also creates a Coding or Folder project. Recommend: **keep it**, so the folder shows up under Projects as now and can later be shared; the plan does not depend on it. Alternative: stop, which makes chat folders purely chat-scoped.
2. **Should the shared picker also offer chat-list folders?** Recommend **no**: the rule given is "shared by at least two projects".
3. **Per-project access.** Repos are `ask` only. Recommend leaving it out; a `full` access per project repo is a separate, permission-model change.
4. **Settings > Folders page name.** Recommend renaming the subtitle to "Folders for chats" and leaving the tab name.
