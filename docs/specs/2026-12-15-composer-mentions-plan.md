# Composer mentions: `/` commands and skills, `@` files and folders

Status: built (15 Dec 2026): s0 files.find, s1 pure app side, s2 wiring and UI.

## What the person asked for

- Typing `/` lists commands **and** skills in the composer's inline menu. `/skill:` shows only skills; `/cmd:` (also `/command:`, `/commands:`) shows only commands.
- Typing `@` lists files and folders of the folders in the session's context. `@file:` shows only files, `@folder:` only folders. It is for projects most of all: point the agent at context.
- The filters wait while the person types (no request per key), and every state has a proper state machine.

## What exists (reviewed)

| Piece | Where | State |
|---|---|---|
| Picker machine (Closed, Open, Dismissed; triggers Commands `/` at draft start, Skills `$` at a word start) | `features/chat/PickerState.ts` (`detectTrigger`, `reducePicker`, `choiceOf`) | built, table-tested |
| Hook wiring box, keys, lists, popover | `features/chat/usePicker.tsx` | built |
| Rows, ranking, filter | `features/chat/PickerEntries.ts` (`PickerRow`, `filterRows`) | commands and skills only |
| Popover (cmdk in a Popover) | `ComposerContextMenuPicker.tsx`, `PickerRow.tsx` | one list, no groups |
| Lists | `Menus.ts` `useCommandList`, `useSkillList` | built |
| `$skill` expansion | docs/COMMANDS.md "Skill mentions" | engine appends the skill block; `/` must still insert `$name ` so it keeps working |
| One level of a granted folder | `files.tree` (`packages/host/src/methods/FilesTree.ts`, `rootsOf`, `SEARCH_SKIPPED`) | no search by name, one level only |
| Folder scope (chat: the shared list; project: its own folders) | `rootsOf`, `Builtin.ts` | built; mentions must follow the same roots |

Gap: nothing finds a file by name across a root, and the picker knows two row kinds only.

## Design

### Words (one table, `MentionSyntax.ts`)

| Typed | Trigger | Filter | Inserts on choice |
|---|---|---|---|
| `/` + query | Slash (draft start, first word) | commands and skills | command: `/name ` (as today: runs when it needs no arguments); skill: `$name ` |
| `/skill:q` | Slash | skills only, query `q` | `$name ` |
| `/cmd:q`, `/command:q`, `/commands:q` | Slash | commands only | as above |
| `$q` | Skills (unchanged) | skills | `$name ` |
| `@q` | Mention (a word start, anywhere) | files and folders | `@path ` |
| `@file:q` / `@folder:q` | Mention | files / folders | `@path ` |

`detectTrigger` returns `{ trigger, anchor, scope, query }`; the prefix is parsed by one pure function and never leaks into the query. An unknown prefix (`/foo:bar`) is an ordinary query. A path is inserted absolute, in quotes when it has a space (`@"C:/a b/c.ts"`); an email (`a@b`, not a word start) never opens it.

### Engine: `files.find`

New method (session or project scope, like `files.tree`): input `{ sessionId | projectId, query, kind?: "file" | "folder", limit? }`, output `{ items: { name, path, dir, kind, root }[], truncated }`. It walks the same roots as `files.tree` (`rootsOf`), skips `SEARCH_SKIPPED`, never follows links, proves each path inside a real root, ranks name-prefix over name-contains over path-contains, and is bounded (entries visited, time, `limit` default 30, max 100). No roots: an empty list, never the disk. Protocol, host method, REST route, SDK, CLI, demo client, dispatcher method count and `docs/` follow the existing method pattern. Read-only, no new permission.

### State machines (AGENTS.md: one reducer, a transition table, stale events)

1. **Picker** (`PickerState.ts`): keep Closed / Open / Dismissed; Open gains `scope: all | skills | commands | files | folders`, derived from the typed prefix. `TextChanged` re-detects; a scope change resets the index, a query change within one trigger does too.
2. **Search lifecycle** (new `MentionSearchState.ts`, pure reducer, used for `@`):

| State | Event | Next |
|---|---|---|
| Idle | QueryChanged(q, scope) | Waiting(q, scope, ticket) (Idle if q is empty and the scope has no listing) |
| Waiting | QueryChanged | Waiting (new ticket: the wait restarts) |
| Waiting | WaitElapsed(ticket) | Loading(q, scope, ticket) and the request starts |
| Waiting | WaitElapsed(old ticket) | unchanged (stale) |
| Loading | QueryChanged | Waiting (the answer in flight becomes stale) |
| Loading | Loaded(ticket, items) | Loaded(q, items) |
| Loading | Failed(ticket, error) | Failed(q, error) |
| Loading / Failed | Loaded or Failed with an old ticket | unchanged (stale, ignored) |
| Loaded | QueryChanged | Waiting, keeping the last items on screen until the new ones arrive |
| Failed | Retry / QueryChanged | Loading / Waiting |
| any | Closed | Idle (the pending timer and request are cancelled) |

The wait is one named constant (`MENTION_WAIT_MS = 150`); the first character after `@` waits the same. `/` and `$` filter in memory and do not wait. The view is derived from the state: loading row, error row with retry, empty message, list.
3. **Popover**: draws the state only (no flags); groups ("Commands", "Skills", "Files", "Folders") when more than one kind shows.

### Not in this plan

- Server-side expansion of `@path` (reading the file into the message): the agent's file tools already reach the same folders, so the path is enough. It would be a model-facing change (evidence gate) and is a follow-up.
- Changing `config/system_prompt.md`, tool descriptions or any prompt: forbidden here without a benchmark report.

## Steps

| Step | What | Depends on |
|---|---|---|
| s0 | `files.find`: protocol, host, REST, SDK, CLI if the pattern has one, demo client, dispatcher count, docs, tests (scoped; chat scope and project scope, links, skipped folders, limit, no roots) | none |
| s1 | Pure app side: `MentionSyntax.ts` (prefix parsing, scope table), `PickerState` (scopes, the Mention trigger, `choiceOf` for skills from `/` and for `@`), `PickerEntries` (file rows, merged rows, grouping), `MentionSearchState.ts` (the lifecycle reducer above), table tests for each | none |
| s2 | Wiring and UI: `usePicker` (debounce timer owned by the hook, request via `files.find`, stale tickets ignored, cancel on close), `ComposerContextMenuPicker`/`PickerRow` (groups, file and folder rows, retry), demo client support, docs/APP.md and COMMANDS.md, a component test per state | s0, s1 |

## Acceptance

- `/` shows commands and skills; `/skill:` skills only; `/cmd:` commands only; choosing a skill leaves `$name ` in the box and the existing expansion still works.
- `@` shows files and folders of the roots the session reaches (chat: the shared folders; project: its own); `@file:` and `@folder:` filter; a project never shows another project's folders.
- Typing quickly sends one `files.find` after the wait, not one per key; a slow earlier answer never replaces a newer one; Esc and a click away cancel the pending request.
- Every state in the table above is reachable in a test and every stale event is shown to do nothing.
- Chrome rules: the popover keeps the current widths; no prompt or tool text changes.
