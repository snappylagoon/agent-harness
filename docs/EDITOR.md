# The editor core and the CodeMirror message box

Status: built, and the default of the chat message box. The box is a CodeMirror editor. The switch "CodeMirror message box" (the flag `composerCodemirror`, kept in the browser storage of the window; its default is on) turns it off, and the box is the plain textarea again. The component tests start with the switch off (`pinFlagDefault` in `tests/app/Dom.ts`); the files about the CodeMirror box set it themselves. The editor core is built to be reused: a future file editor starts with markdown files.

## Parts

All parts are in `apps/agent-harness-app/src/features/editor/`, except the composer's own two files.

| File | What it holds |
|---|---|
| `EditorCore.tsx` | The React component `EditorCore`. It mounts one CodeMirror `EditorView`, keeps its text equal to the `value` prop, and takes a profile. |
| `Profiles.ts` | The type `EditorProfile` and the profiles `composerProfile`, `markdownProfile` and `yamlProfile`. |
| `Extensions.ts` | The named extension factories a profile is built from (`wrapping`, `showLineNumbers`, `placeholderText`, `readOnlyState`, `undoHistory`, `submitKeys`, `historyKeys`, `autosizeTheme`, `colours`) and the type `EditorCommands`. |
| `EditorTheme.ts` | The colours from the app's CSS variables. The read-only code viewer uses the same file. |
| `Pills.ts` | The attachment pills and the reference pills (below). |
| `ReferenceTokens.ts` | The pure scanner, wikilink formatters and rules of the `[Label](scheme:target)` wikilink tokens and `$skill`, `!prompt` and `@path` shorthand tokens, the kind registry and the pill states. No CodeMirror import. |
| `AttachmentTokens.ts` | The pure helpers for `[Image](image:<id>)`, `[<name>](attachment:<id>)` and legacy `[Image #N]` / `[File #N]` tokens. No CodeMirror import. |
| `Controller.ts` | `ComposerBoxHandle` and `EditorController`: what a host sees of a box, whichever editor is behind it. |
| `chat/ComposerCodeMirror.tsx` | The composer's box. `Composer.tsx` loads it with `lazy`, so CodeMirror is not in the chat's own code while the textarea is the box. |
| `chat/ComposerTokens.ts` | How the composer puts attachment wikilink tokens into the text when files or images are added. |

`EditorCore` loads the language with the viewer's loader (`features/viewer/ViewerLanguages.ts`, `LanguageId`), so there is one list of languages.

## The core

`EditorCore` props: `value`, `onChange(text, caret)`, `profile`, `commands`, `extras`, `attributes`, `autoFocus` and `handleRef`.

- The text is controlled. A `value` that differs from the document replaces the difference only, so the caret stays where it was. That change is marked as external: it is not reported to `onChange` and it is not in the undo history. A text put into an empty box has the caret at its end.
- `onChange` runs for the person's edits only: typing, paste, undo and `replaceRange`.
- `commands` is what the host does for the keys (`onSubmit`, `onSave`). The profile's keymap reads it when a key is pressed, so a new object on each render is fine. A command the host does not give is not bound.
- `extras` are CodeMirror extensions of the host on top of the profile's (for example `attachmentCount.of(n)`, `attachmentItems.of(list)` and `referenceCatalogue.of(catalogue)`). `attributes` go to the editable element: the accessible name and aria state.
- `handleRef` receives a `ComposerBoxHandle` once the view exists: `focus`, `selectionStart`, `selectionEnd`, `setSelectionRange` and `closest`, the part of a textarea that the composer, its pickers and dictation use. It also has `editor`, an `EditorController` with `getValue`, `getLanguage`, `getSelection`, `replaceRange`, `pills` and `removePill`.

## Unified wikilink tokens (`[Label](scheme:target)`)

In the CodeMirror composer, every inline pill—whether an image attachment, file attachment, workspace file or folder, user prompt, or skill—is backed by a plain-text Markdown wikilink token pointing directly to its target ID or path:

| Kind | Draft wikilink token | Shorthand / legacy fallback | Pill label |
|---|---|---|---|
| Image attachment | `[Image](image:<id>)` (also `orca-image:<id>`, `agh-image:<id>`) | `[Image #N]` | `Image #N` (live position) or `Image removed` |
| File attachment | `[<escapedName>](attachment:<id>)` (also `agh-attachment:<id>`) | `[File #N]` | `<filename>` (with file-type icon) or `<filename> (removed)` |
| Workspace file | `[<escapedBaseName>](file:<encodedPath>)` | `@path` / `@"path"` | `<baseName>` (with file-type icon) |
| Workspace folder | `[<escapedBaseName>/](folder:<encodedPath>)` | `@path` / `@"path"` | `<baseName>/` (with folder icon) |
| User prompt | `[<name>](prompt:<name>)` | `!name` | `<name>` (with prompt icon) |
| Skill | `[<name>](skill:<name>)` | `$name` | `<name>` (with skill icon) |
| Issue | `[<label>](issue:<key>)` (built by `issueLinkToken`; the key is `#41` or `owner/repo#41`) | none | `<label>` (defaults to the key; circle-dot icon) |

Label brackets are escaped (`\[`, `\]`, `\\`) and target whitespace, `%`, `(` and `)` are percent-encoded (`encodeReferenceTarget` / `decodeReferenceTarget`), so paths like `C:/my dir/(auth)/[id].tsx` round-trip unambiguously while ordinary web links (`[Docs](https://example.com)`) stay plain text.

## The attachment pills

Every staged attachment (both raster images and non-image files) receives a stable ID (`fileKey(file)` / reused receipt ID) and inserts a wikilink token at the caret when added in CodeMirror mode (`[Image](image:<id>)` or `[report.pdf](attachment:<id>)`). `Pills.ts` resolves the token's ID against `attachmentItems` (falling back to `attachmentCount` for legacy `[Image #N]` / `[File #N]` tokens), draws a rounded chip (`span.cm-attachment-pill`) with the file or image icon and live label, and registers it in `EditorView.atomicRanges` so arrow keys skip it in one press and Backspace/Delete remove it whole.

When an attachment is uploaded during `runSend` (`features/chat/SendSteps.ts`), temporary draft UUIDs are remapped to the server `receipt.id`s via `remapAttachmentIds` before `turns.start` / `turns.steer` is called, so persisted user messages carry stable attachment IDs. Removing a chip from the attachment strip removes its wikilink token via `removeAttachmentById` (and legacy positional tokens via `removeAttachmentToken`). If a wikilink remains whose attachment is no longer present, the pill renders muted (`data-state="unavailable"`).

## The reference pills

`ReferenceTokens.ts` (`scanReferences`, table tests in `tests/app/ReferenceTokens.test.ts`) scans both wikilinks (`skill:`, `prompt:`, `file:`, `folder:`, `issue:`) and hand-typed word-start shorthand tokens (`$skill`, `!prompt`, `@path`). `$` and `!` reject shell-like words (`$1`, `$HOME`, `!!`, `!==`).

A kind is one row of `REFERENCE_KINDS` (`PillKind`: `skill`, `prompt`, `file`, `folder`, `issue`; the wire values equal `ContextReferenceKind`): sigil, accessible prefix, colour token, icon and label. Explicit `file:`, `folder:` and `issue:` wikilinks carry their kind directly in the scheme, so they draw immediately as pills without waiting on transient picker state, while `skill:` and `prompt:` wikilinks (and shorthand `$name` / `!name`) validate against `referenceCatalogue` (`loading` | `failed` | `ready` with `skills`, `prompts`, `paths`, `folders`):

| State | Event | Next |
|---|---|---|
| Text | text changes or the catalogue becomes ready, and the token is known (or is an explicit `file:`/`folder:`/`issue:` wikilink) | Pill |
| Pill | the catalogue becomes ready without the skill or prompt | Unavailable (muted; send is allowed, the host skips it) |
| Pill or Unavailable | the catalogue is loading or failed | unchanged (no validation) |
| Text | the catalogue is loading or failed | Text |
| Unavailable | the catalogue knows it again | Pill |

**What send carries.** The text stays the source of truth, and `referencesForSend(text, known, drawnSkills, drawnPrompts)` builds canonical wire `references` (`[{ kind, id, label? }]`) covering `skill`, `prompt`, `file`, `folder`, `issue`, `image` and `attachment` tokens. An `issue` reference is kept on `AiMessage.references` only: the host does not expand it into the prompt and the council does not read it as a file. The target is the issue key, and `#` and `/` need no encoding. The host stamps canonical `references` onto `AiMessage.references` (`packages/core/src/Messages.ts`, stripped before model calls in `aiMessageForModel`) so transcript rendering (`features/chat/MessageChips.ts` and `ReferenceChip.tsx`) reconstructs chips reliably across reloads.

## Tests

`tests/app/AttachmentTokens.test.ts`, `tests/app/ReferenceTokens.test.ts`, `tests/app/ReferencePills.test.tsx`, `tests/app/MessageChips.test.ts`, `tests/app/ReferenceChip.test.tsx`, `tests/host/SkillMentions.test.ts`, `tests/protocol/TurnReferences.test.ts`, `tests/app/EditorCore.test.tsx`, `tests/app/ComposerCodeMirror.test.tsx`, `tests/app/ComposerPickerAnywhere.test.tsx`, `tests/app/ViewerImportGraph.test.ts`.
