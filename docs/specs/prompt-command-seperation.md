# Separating Commands, Prompts, Skills, and File Attachment References

Status: Built (`sp0` to `sp7`; how it works: [COMMANDS.md](../COMMANDS.md), [EDITOR.md](../EDITOR.md)): separated `Commands`, `Prompts`, `Skills`, and unified `File Attachment References` across kernel, plugins, sessions, protocol, SDK, CLI, ACP, and the desktop app, with unified `[Label](scheme:target)` CodeMirror wikilink tokens.

## 1. Root Causes Identified

1. **`CommandKind.Prompt` fused reusable prompt templates into slash commands.** `packages/kernel/src/Entries.ts` and `packages/plugin-commands` modeled three unrelated behaviors (`prompt`, `action`, `client`) inside `ctx.commands`. User markdown templates lived in `config/commands/*.md` and `<appData>/commands/*.md` and executed through `commands.run`, which prevented combining prompts with file attachments (`Composer.tsx` blocks commands when attachments are staged) and required the dual-part `TextSourceKind.CommandLine` + `TextSourceKind.Command` storage workaround.
2. **`ctx.prompts` and `prompts.*` were already occupied by internal Operation Prompts (`op_*`).** Because `config/prompts/op_*.md` and `prompts.{list,get,set,reset}` serve internal background operations (`op_title_generate`, `op_summaries_session`, etc.), user prompts were routed through `commands.{save,delete,import,export}` instead of owning their own registry and API. This caused UI collisions where `Settings -> Prompts` edited `commands.list` (`kind === "prompt"`), while `<EntityPicker kind="prompts">` and `CouncilPromptPicker` queried `op_*` operation prompts.
3. **Skills were dual-registered as Prompt Commands.** `registerSkill` (`packages/plugin-skills/src/Directory.ts`) registered every user-invocable skill in both `ctx.skills` and `ctx.commands`, causing collisions and duplicate paths.
4. **File mentions (`@path`) and uploaded attachments (`[Image #N]`) were split and incomplete.**
   - Non-image attachments (PDFs, text/code files, Office docs, large pasted text snippets) had no inline editor pill (`ComposerTokens.ts` only created `[Image #N]` tokens for raster images).
   - `@file` and `@folder` pills relied on transient local picker state (`picker.picked`), and `useKnownReferences.ts` hardcoded empty `paths` and `folders` sets—causing `@file` and `@folder` chips to disappear in sent transcript bubbles and across reloads.
   - `@` and `/f:` did not unify staged/session attachments with workspace file/folder references.

---

## 2. Architectural Decisions

1. **Keep `ctx.prompts` / `config/prompts/op_*.md` for internal Operation Prompts; introduce `ctx.userPrompts` / `user_prompts.*` for User Prompts.**
   - Preserves the `AGENTS.md` rule that `config/prompts/` and `op_*` ids belong to internal operation prompts, and keeps `DocumentVersions` (`kind = "prompt"`) and `prompt_get` / `prompt_edit` intact.
   - Houses User Prompts inside `@agent-harness/plugin-prompts` (`UserDirectory`, `UserExamples`, `UserMarkdown`, `Template`) with `ctx.userPrompts` (`Registry<IUserPromptEntry>`), `config/user-prompts/*.md`, `<appData>/user-prompts/*.md`, and protocol methods `user_prompts.{list,get,save,delete,import,export}`.
   - Auto-migrates existing user markdown files from `<appData>/commands/*.md` into `<appData>/user-prompts/*.md` on startup when the destination file does not yet exist.

2. **Make `turns.start` / `turns.steer` the only way an LLM turn starts.**
   - Remove `CommandKind.Prompt`. `CommandKind` is `{ Action: "action", Client: "client" }` only.
   - `commands.run` executes only `action` or `client` commands and never starts or queues a turn.
   - Remove `expand_commands` and `ICommandGate.expand` from `turns.start` / `turns.steer` (retaining read-only display compatibility for historical `command` / `command_line` transcript parts).
   - Move `/delegate` from `plugin-commands/Turns.ts` to shipped User Prompts (`config/user-prompts/delegate.md` -> `!delegate`).

3. **Remove Skills from `ctx.commands`; migrate Bundle markdown templates to `ctx.userPrompts`.**
   - `registerSkill` registers exclusively in `ctx.skills`.
   - Marketplace bundles (`packages/plugin-marketplace`) register `prompts/*.md` (and legacy `.claude-plugin` `commands/*.md`) into `ctx.userPrompts` as `!bundle:name` prompts.

4. **Unified `[Label](scheme:target)` CodeMirror wikilink tokens (with shorthand & legacy fallback) keep plain text as the source of truth while rendering every reference and attachment as an atomic pill.**
   - Skill pill: `[<name>](skill:<name>)` in CodeMirror (hand-typed / textarea shorthand `$skill-name`) -> `ContextReferenceKind.Skill`
   - Prompt pill: `[<name>](prompt:<name>)` in CodeMirror (hand-typed / textarea shorthand `!prompt-name`) -> `ContextReferenceKind.Prompt`
   - Workspace file / folder pill: `[<escapedBaseName>](file:<encodedPath>)` and `[<escapedBaseName>/](folder:<encodedPath>)` in CodeMirror (shorthand `@path` / `@"path with spaces"`) -> `ContextReferenceKind.File` | `ContextReferenceKind.Folder`
   - Attachment pill: `[Image](image:<id>)` (raster images; also recognizes `orca-image:<id>`, `agh-image:<id>`, and legacy `[Image #N]`) and `[<escapedName>](attachment:<id>)` (all non-image files; also recognizes `agh-attachment:<id>`, `agh-file:<id>`, and legacy `[File #N]`), backed by the `attachmentItems` CodeMirror facet rendering live numbering/filename or muted removed state (`ContextReferenceKind.Image` | `ContextReferenceKind.Attachment`). Temporary draft UUIDs are remapped to uploaded server `receipt.id`s via `remapAttachmentIds` on send.

5. **Persist canonical `references: ContextReference[]` on user `AiMessage`.**
   - Optional `references` on `AiMessage` (stripped by `aiMessageForModel` before provider conversion, like `caller` and `AiText.source`) preserves `$skill`, `!prompt`, `@file`, `@folder`, and `[Image #N]` / `[File #N]` chips across live feeds, reloads, queue edits, regeneration, and branching with no database table migration.

6. **Server-side Prompt Expansion (`TextSourceKind.Prompt`) and File Reference Validation.**
   - `SessionQueue` expands `!prompt-name` tokens and typed `prompt` references into hidden sourced text parts (`{ kind: "text", source: { kind: TextSourceKind.Prompt, name } }`) wrapped in `[Prompt: name]\n...\n[/Prompt]`, bounded by `PROMPT_MENTION_LIMITS = { prompts: 5, chars: 20_000 }`.
   - Text after `!prompt-name` up to the next `!prompt` or `$skill` token supplies `$ARGUMENTS`, positional `$1..$9`, and `name=value` declared `$arg` values without blocking send when optional or missing.
   - Workspace `@file` / `@folder` references are validated against session granted roots and clickable in the transcript to open `files.view` in the CodeMirror file viewer. Picking an existing session attachment from `/f:` or `@` reuses its `{ id, sha256, name, mediaType }` receipt without re-uploading.

---

## 3. Trigger, Filter & Pill Grammar

### 3.1 Composer Trigger & Filter Matrix (`MentionSyntax.ts`)

| Typed at word start | Trigger | Scope | Groups & Order Shown | Action on `Enter` |
|---|---|---|---|---|
| `/` + `<q>` | `Slash` | `Default` | **1. Skills -> 2. Prompts -> 3. Commands** | Skill: `$name ` pill · Prompt: `!name ` pill · Command: runs `commands.run` (if 0 required args & no confirm) or inserts `/name ` |
| `/s:<q>` *(also `/skill:`, `/skills:`)* | `Slash` | `Skills` | **Skills** | `$name ` pill (never sends) |
| `$<q>` *(or `Ctrl+Shift+K`)* | `Skills` | `Skills` | **Skills** | `$name ` pill (never sends) |
| `/p:<q>` *(also `/prompt:`, `/prompts:`)* | `Slash` | `Prompts` | **Prompts** | `!name ` pill (never sends) |
| `!<q>` | `Prompts` | `Prompts` | **Prompts** | `!name ` pill (never sends) |
| `/c:<q>` *(also `/cmd:`, `/command:`, `/commands:`)* | `Slash` | `Commands` | **Commands** (`action` & `client` only) | Runs `commands.run` or inserts `/name ` |
| `/f:<q>` *(also `/file:`, `/files:`, `/folder:`, `/folders:`)* | `Slash` | `Files` (`FilesAll` / `FilesOnly` / `FoldersOnly`) | **1. Attachments** (staged + session) **-> 2. Files -> 3. Folders** | Workspace: `@path ` pill · Attachment: `[Image #N] ` / `[File #N] ` pill (never sends) |
| `@<q>` *(also `@file:<q>`, `@folder:<q>`)* | `Files` | `Files` (`FilesAll` / `FilesOnly` / `FoldersOnly`) | **1. Attachments** (staged + session) **-> 2. Files -> 3. Folders** | Workspace: `@path ` pill · Attachment: `[Image #N] ` / `[File #N] ` pill (never sends) |

### 3.2 Lexical Disambiguation Rules

- **Word boundary**: Every trigger and pill token starts at UTF-16 index `0` or after whitespace, and pill tokens end at whitespace or end-of-text.
- **`!` Prompts**: Picker opens on `/^!([A-Za-z][A-Za-z0-9_:-]*)?$/` at word start. `Hello!` (mid-word), `!==`, `!=`, `!0`, `!(expr)`, and `!!name` (escaped literal `!`) never open the picker or become pills. Prose words like `!important` stay plain text unless a prompt named `important` exists in `catalogue.prompts`.
- **`$` Skills**: Rejects `$1`, `$20k`, `$HOME` (all-caps/digits/underscore shell vars), `a$b`, and `$$name`.
- **`@` Files**: Rejects emails (`a@b.com`), quotes paths containing whitespace (`@"C:/My Project/file.ts"`).
- **`/` Mid-draft**: At draft start, `/` always opens. Mid-draft (after whitespace), `/p:`, `/s:`, `/c:`, `/f:` always open; bare `/<q>` opens when `<q>` is empty or prefixes a known skill, prompt, command, or scope prefix, and is suppressed inside `@path/with/slashes` (`caretReferenceWins`).

---

## 4. State Machines & Legal Transitions

### 4.1 Picker & Search Reducer (`PickerState.ts` + `MentionSearchState.ts`)

`MentionScope`: `Default` | `Skills` | `Prompts` | `Commands` | `FilesAll` | `FilesOnly` | `FoldersOnly`.

| Picker State | Event | Guard | Next State | Side Effect |
|---|---|---|---|---|
| `Closed` | `TextChanged` | `detectTrigger` matches `/`, `!`, `$`, `@` | `Open(trigger, scope, query, index: 0)` | Enables list queries; if `Files*`, dispatches `Search.QueryChanged` (150 ms debounce) |
| `Open` | `TextChanged` | Same trigger & anchor; scope or query changed | `Open(..., newScope, newQuery, index: 0)` | Entering/staying in `Files*` issues new ticket; leaving `Files*` dispatches `Search.Closed` |
| `Open` | `Enter` | Highlighted row exists (`PickerRows.Row`), no IME | `Closed` | Applies `choiceOf(row)` (inserts pill token or runs 0-arg command); consumes key |
| `Open` | `Tab` | Highlighted row exists, no IME | `Closed` | Inserts token (`$name `, `!name `, `@path `, `[File #N] `, or `/cmd `) |
| `Open` | `Enter` | No row & list/search is `Loading` (`PickerRows.Loading`) | `Open` | `PickerKey.Hold`: consumes key, nothing sent |
| `Open` | `Enter` | No row & list/search is `Ready/Empty/Failed` (`PickerRows.None`) | `Closed` | `PickerKey.Pass`: falls through to `submit()` |
| `Open` | `Escape` | Typed trigger | `Dismissed(trigger, anchor)` | Keeps raw text; cancels pending file search |

### 4.2 Unified Pill Lifecycle (`ReferenceTokens.ts` + `AttachmentTokens.ts` + `Pills.ts`)

| Pill Family | Current State | Event / Condition | Next State |
|---|---|---|---|
| Catalogue (`$skill`, `!prompt`, `@path`) | `Text` | Catalogue `Ready` and ID known | `Pill` (atomic widget with kind icon & label) |
| Catalogue (`$skill`, `!prompt`, `@path`) | `Pill` | Catalogue `Ready` and ID removed | `Unavailable` (muted atomic widget; host records `unresolved`) |
| Catalogue (`$skill`, `!prompt`, `@path`) | `Pill` / `Unavailable` | Catalogue `Loading` or `Failed` | Unchanged (no flicker to raw text) |
| Attachment (`[Image #N]`, `[File #N]`) | `Text` | `1 <= N <= attachmentItems.length` | `Pill` (atomic widget with media/extension icon & filename) |
| Attachment (`[Image #N]`, `[File #N]`) | `Pill` | Tray item `K` removed | Token `#K` removed from draft; tokens `> K` decremented |

### 4.3 Submit & Host Expansion Flow

1. **Client (`Composer.tsx`)**:
   - Draft matching `/^\/[a-z][a-z0-9_:-]*/` -> `LineKind.Run` -> calls `commands.run` (`action` | `client` only; refuses if attachments are staged).
   - All other drafts -> `LineKind.Send` -> uploads new `File` blobs (reused session receipts skip upload), collects `referencesForSend`, and calls `turns.start`.
2. **Host (`SessionQueue.ts`)**:
   - Partitions `references` into known (`skill`, `prompt`, `file`, `folder`, `attachment`, `image`) vs `ignored_references`.
   - Expands `!prompt` mentions/references -> appends hidden `TextSourceKind.Prompt` parts (`PROMPT_MENTION_LIMITS`).
   - Expands `$skill` mentions/references -> appends hidden `TextSourceKind.Skill` parts (`SKILL_MENTION_LIMITS`).
   - Stamps canonical `references` onto `AiMessage.references` so transcripts, live feeds, queues, edits, regenerations, and branches render all chips deterministically.

---

## 5. Vertical Slices

| Slice | Scope | Primary Packages / Files |
|---|---|---|
| `sp0` | Wire & Core Primitives (`ContextReferenceKind`, `TextSourceKind.Prompt`, `AiMessage.references`, `promptMentionsWithArguments`, `user_prompts.*` & narrowed `commands.*` schemas, generated OpenAPI & SDK) | `packages/core`, `packages/protocol`, `apps/agent-harness-api`, `apps/agent-harness-client-sdk` |
| `sp1` | User Prompts Registry & Plugin (`ctx.userPrompts`, `config/user-prompts/*.md` including `delegate.md`, `plugin-prompts/{UserDirectory,UserExamples,UserMarkdown,Template}`, host `UserPrompts.ts`, migration from `<appData>/commands`) | `packages/kernel`, `packages/plugin-prompts`, `packages/host`, `config/user-prompts`, `config/plugins*.yaml` |
| `sp2` | Decouple Commands, Skills & Bundles (remove `CommandKind.Prompt`, `plugin-commands/{Directory,Examples,Markdown}`, `CommandFiles.ts`, `/delegate`, skill-to-command registration; route bundle templates to `ctx.userPrompts`; update CLI & ACP) | `packages/plugin-commands`, `packages/plugin-skills`, `packages/plugin-marketplace`, `packages/host`, `apps/agent-harness-cli`, `packages/acp-agent` |
| `sp3` | Host Prompt Pill Expansion & Persisted Message References (`expandPromptMessage`, `AiMessage.references` persistence, queue edit / regenerate / branch / compaction / embedding skip / export support) | `packages/sessions`, `packages/agent`, `packages/host` |
| `sp4` | Editor Pills for `!prompt`, `$skill`, `@path`, and All `[File #N]` / `[Image #N]` Attachments (`ReferenceTokens.ts`, `AttachmentTokens.ts`, `Pills.ts`, `ComposerTokens.ts`, reused session file receipts in `SendSteps.ts`) | `apps/agent-harness-app/src/features/editor`, `apps/agent-harness-app/src/features/chat` |
| `sp5` | Unified `/` Picker (`Skills -> Prompts -> Commands`) & `/p:`, `/s:`, `/c:`, `/f:`, `!`, `$`, `@` Filters + `+` Menu (`MentionSyntax.ts`, `PickerState.ts`, `PickerEntries.ts`, `usePicker.tsx`, `ComposerMenu.tsx`, `PlusLists.tsx`) | `apps/agent-harness-app/src/features/chat` |
| `sp6` | Transcript Chips, `Settings -> Prompts`, Entity Pickers & Demo Backend (`UserMessageBubble.tsx`, `MessageChips.ts`, `PromptLibraryTab.tsx`, `Kinds.ts`, `CouncilPromptPicker.tsx`, `demo/*`) | `apps/agent-harness-app/src/features/{chat,settings,pickers,council}`, `apps/agent-harness-app/src/demo` |
| `sp7` | Documentation, Ratchet Cleanup & Golden Verification (`docs/*`, `ratchet-exceptions.json`, `bun run test:guards`, `bun run docs:check`, `bun run typecheck`, `bun run golden`) | `docs`, `tests/guards` |
