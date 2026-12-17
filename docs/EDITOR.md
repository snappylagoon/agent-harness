# The editor core and the CodeMirror message box

Status: built, and the default of the chat message box (2026-12-16). The box is a CodeMirror editor. The switch "CodeMirror message box" (the flag `composerCodemirror`, kept in the browser storage of the window; its default is on) turns it off, and the box is the plain textarea again. The component tests start with the switch off (`pinFlagDefault` in `tests/app/Dom.ts`); the files about the CodeMirror box set it themselves. Not tried by hand yet: a real IME, touch and a screen reader. The editor core is built to be reused: a future file editor starts with markdown files.

## Parts

All parts are in `apps/agent-harness-app/src/features/editor/`, except the composer's own two files.

| File | What it holds |
|---|---|
| `EditorCore.tsx` | The React component `EditorCore`. It mounts one CodeMirror `EditorView`, keeps its text equal to the `value` prop, and takes a profile. |
| `Profiles.ts` | The type `EditorProfile` and the two profiles `composerProfile` and `markdownProfile`. |
| `Extensions.ts` | The named extension factories a profile is built from (`wrapping`, `showLineNumbers`, `placeholderText`, `readOnlyState`, `undoHistory`, `submitKeys`, `historyKeys`, `autosizeTheme`, `colours`) and the type `EditorCommands`. |
| `EditorTheme.ts` | The colours from the app's CSS variables. The read-only code viewer uses the same file. |
| `Pills.ts` | The attachment pills and the reference pills (below). |
| `ReferenceTokens.ts` | The pure scanner and rules of the `$skill` and `@path` tokens, the kind registry and the pill states (the reference pills, below). No CodeMirror import. |
| `AttachmentTokens.ts` | The pure helpers for the tokens (below). No CodeMirror import. |
| `Controller.ts` | `ComposerBoxHandle` and `EditorController`: what a host sees of a box, whichever editor is behind it. |
| `chat/ComposerCodeMirror.tsx` | The composer's box. `Composer.tsx` loads it with `lazy`, so CodeMirror is not in the chat's own code while the textarea is the box. |
| `chat/ComposerTokens.ts` | How the composer puts a token into the text when an image is added. |

`EditorCore` loads the language with the viewer's loader (`features/viewer/ViewerLanguages.ts`, `LanguageId`), so there is one list of languages.

## The core

`EditorCore` props: `value`, `onChange(text, caret)`, `profile`, `commands`, `extras`, `attributes`, `autoFocus` and `handleRef`.

- The text is controlled. A `value` that differs from the document replaces the difference only, so the caret stays where it was. That change is marked as external: it is not reported to `onChange` and it is not in the undo history. A text put into an empty box has the caret at its end.
- `onChange` runs for the person's edits only: typing, paste, undo and `replaceRange`.
- `commands` is what the host does for the keys (`onSubmit`, `onSave`). The profile's keymap reads it when a key is pressed, so a new object on each render is fine. A command the host does not give is not bound.
- `extras` are CodeMirror extensions of the host on top of the profile's (for example the facet value `attachmentCount.of(n)`). `attributes` go to the editable element: the accessible name and aria state.
- `handleRef` receives a `ComposerBoxHandle` once the view exists: `focus`, `selectionStart`, `selectionEnd`, `setSelectionRange` and `closest`, the part of a textarea that the composer, its pickers and dictation use. It also has `editor`, an `EditorController` with `getValue`, `getLanguage`, `getSelection` and `replaceRange`.

## The profile

A profile is a plain object. A new use of the editor is a new profile, not a change of the core.

| Field | Meaning |
|---|---|
| `id` | `ProfileId`: `composer` or `markdown`. |
| `language` | A `LanguageId` (`plain` for none). Loaded when the editor mounts. |
| `wrap`, `lineNumbers`, `readOnly`, `undoHistory` | Switches. |
| `placeholder` | Text shown while the box is empty, or null. |
| `autosize` | `{ minHeight, maxHeight }`: the box grows with its text between the two and scrolls past the larger. Null: the host sets the height. |
| `keymap(commands)` | The key bindings, in order, given the host's commands. |
| `extensions` | Any other CodeMirror extension: widgets, themes. |

The extension points are therefore: a new profile, a new named factory in `Extensions.ts`, an entry in `extensions` of a profile, `extras` of a host, and a new language in the viewer's loader.

### The two profiles

- `composerProfile({ placeholder, readOnly })`: plain text, wrapping, no line numbers and no gutters. Enter, Ctrl+Enter, Cmd+Enter and Alt+Enter call `onSubmit` (never while an IME composes). Shift+Enter is a new line. Undo and redo. The height is 4rem (the textarea's `min-h-16`) up to 40vh. It has the attachment pills.
- `markdownProfile({ placeholder, readOnly, lineNumbers })`: the markdown language, wrapping, the normal editing keys and the undo history. Line numbers are optional. The host sets the height. It is only a profile: there is no file editor in the app yet.

### How a file editor would use the markdown profile

1. Load the text of the file (for example with the file API) into the host component state.
2. Render `<EditorCore value={text} onChange={(next) => setText(next)} profile={markdownProfile({ lineNumbers: true })} commands={{ onSave: save }} />` inside a lazy chunk of its own (the core imports CodeMirror).
3. Add a binding of `onSave` (Mod-s) to the profile, or write a new profile built on `markdownProfile` that does. The host owns saving: it writes `text` back, and reads `handleRef.current.editor.getValue()` if it needs the document at once.
4. Another file type is a new profile with another `language`.

## The attachment pills

An image attachment is a token `[Image #N]` in the text of the message. N is the number the thumbnail shows in the attachment row (1 based; it counts every attachment, not only the images). The token is plain text, so copy, a saved draft and the sent message carry it. `Pills.ts` draws a token as a rounded grey chip with a small image icon and "Image #N", through a `MatchDecorator` with `Decoration.replace` and a `WidgetType`, and lists the chips in `EditorView.atomicRanges`: the caret skips a chip, and Backspace and Delete remove it whole. Selection and copy still work on the text underneath. A token above the number of attachments (`attachmentCount`) has nothing to stand for and stays plain text.

`AttachmentTokens.ts` (pure, table tests in `tests/app/AttachmentTokens.test.ts`): `findTokens`, `tokenInsertion` (the tokens at a range with a space around them as needed), `renumber`, `removeAttachmentToken`, `deletedTokens`, `reconcileEdit` and `attachmentIndexOf` (token number to the index in the row).

Rules in the composer, when the CodeMirror box is on:

- An image added (the "+" menu, paste or drop) gets its token at the caret. A file that is not an image keeps its chip and has no token.
- A thumbnail removed takes its token with it, and the tokens above it move down.
- A pill deleted by hand (Backspace, Delete, cut, a selection) takes its attachment with it, and the tokens above it move down. An attachment never stays attached without its pill. Undo of the insert removes the token and so the attachment; a redo puts back only text.
- The sent text keeps the `[Image #N]` tokens. The attachments travel separately, in the order of their numbers, so the model can match a token to its file.

## The reference pills

A skill is a token `$name`; a file or a folder is `@path`, or `@"a path with spaces"` (quoted as `quotePath` writes it). The token is plain text, and the text stays the source of truth: copy, a draft and the sent message carry it, and a pill is only a CodeMirror view over it (`Decoration.replace` with a widget, `span.cm-reference-pill` with `data-kind` and `data-state`, role `img`, the label `Skill: review`). Offsets are UTF-16 code units. The picker still inserts text; there is no insert of a pill.

Grammar (`ReferenceTokens.ts`, `scanReferences`, table tests in `tests/app/ReferenceTokens.test.ts`): a token starts at a word start (the start of the text or after whitespace) and ends at whitespace or the end of the text. So `$20k`, `a$b`, `x@y.com` and `$review,` stay text. `$` takes only the shape of a skill name (a letter first, then letters, digits and `- _ . :`) and rejects shell-like words: `$1` and any digit-first word, `$`, `${x}`, `$(x)` and the all-caps names (`$HOME`, `$PATH`, `$MY_VAR`). A lower-case or mixed-case word is a skill candidate.

A kind is one row of `REFERENCE_KINDS` (`PillKind`: `skill`, `file`, `folder`; the wire values equal the context reference kinds): sigil, accessible prefix, colour token, icon (a function of the id: a skill is the graduation cap; a file the icon of its extension and a folder the folder, both from `fileIconName`) and label (a skill shows its name; a file or folder shows the base name, a folder with a trailing slash).

Whether a token is a pill depends on the catalogue, the facet `referenceCatalogue` (the last value wins; the default is `loading`). The catalogue is a union by status: `loading`, `failed`, or `ready` with `skills`, `paths` (files and folders) and `folders` (which of the paths are folders). The composer box takes it as the optional prop `references`; the composer feeds it with the skills list and the paths the person picked.

| State | Event | Next |
|---|---|---|
| Text | text changes or the catalogue becomes ready, and the token is known | Pill |
| Pill | the catalogue becomes ready without it | Unavailable (muted; send is allowed, the host skips it) |
| Pill or Unavailable | the catalogue is loading or failed | unchanged (no validation) |
| Text | the catalogue is loading or failed | Text |
| Unavailable | the catalogue knows it again | Pill |


`referenceState(token, catalogue, previous)` is the pure function; the plugin remembers what it drew for `previous`, so a failed list never turns a pill into text. The plugin scans the whole document when it changes or the catalogue changes. The pills are in `EditorView.atomicRanges` with the image pills: an arrow skips one in one press, Backspace and Delete remove the whole token. While an IME composes, the decorations only move with the text and are rebuilt when it ends.

**What send carries.** The text stays the source of truth: it is sent as typed, with `$name`, `@path` and `[Image #N]` in it. Send also builds `references` (`[{ kind, id, label? }]`, the wire `ContextReference`) from the text with `referencesForSend(text, known, drawnSkills)`: the valid tokens, once each, plus the skill pills drawn Unavailable (the skill was a pill and is now gone), so the host records them `unresolved` and skips them; a missing skill warns and never blocks the send. There are no offsets on the wire (the model reads the text; offsets in a client are UTF-16). The composer hands the list to `onSend(text, files, references?)` (absent when empty), and both screens that start a turn put it into `turns.start` with `startRequest` (`features/chat/SendSteps.ts`). A message sent while a turn runs goes through the same call, so the host queues or steers it with its references.

`EditorController.pills(kind?)` returns the drawn pills (`kind`, `id`, `label`, `state`, `from`, `to`); `removePill({ from, to })` deletes the token and one space beside it as an edit of the person (undo covers it), and does nothing when the range is not exactly a drawn pill. `caretReferenceWins(text, caret)` is true when the word at the caret is an `@` token, so `@src/app/x.ts` does not open the slash picker (the picker step calls it). `buildReferences(text, known)` lists the valid tokens once each. The textarea has no pills.

**Picker keys with pills.** A skill or file picked from the `# The editor core and the CodeMirror message box

Status: built, and the default of the chat message box (2026-12-16). The box is a CodeMirror editor. The switch "CodeMirror message box" (the flag `composerCodemirror`, kept in the browser storage of the window; its default is on) turns it off, and the box is the plain textarea again. The component tests start with the switch off (`pinFlagDefault` in `tests/app/Dom.ts`); the files about the CodeMirror box set it themselves. Not tried by hand yet: a real IME, touch and a screen reader. The editor core is built to be reused: a future file editor starts with markdown files.

## Parts

All parts are in `apps/agent-harness-app/src/features/editor/`, except the composer's own two files.

| File | What it holds |
|---|---|
| `EditorCore.tsx` | The React component `EditorCore`. It mounts one CodeMirror `EditorView`, keeps its text equal to the `value` prop, and takes a profile. |
| `Profiles.ts` | The type `EditorProfile` and the two profiles `composerProfile` and `markdownProfile`. |
| `Extensions.ts` | The named extension factories a profile is built from (`wrapping`, `showLineNumbers`, `placeholderText`, `readOnlyState`, `undoHistory`, `submitKeys`, `historyKeys`, `autosizeTheme`, `colours`) and the type `EditorCommands`. |
| `EditorTheme.ts` | The colours from the app's CSS variables. The read-only code viewer uses the same file. |
| `Pills.ts` | The attachment pills and the reference pills (below). |
| `ReferenceTokens.ts` | The pure scanner and rules of the `$skill` and `@path` tokens, the kind registry and the pill states (the reference pills, below). No CodeMirror import. |
| `AttachmentTokens.ts` | The pure helpers for the tokens (below). No CodeMirror import. |
| `Controller.ts` | `ComposerBoxHandle` and `EditorController`: what a host sees of a box, whichever editor is behind it. |
| `chat/ComposerCodeMirror.tsx` | The composer's box. `Composer.tsx` loads it with `lazy`, so CodeMirror is not in the chat's own code while the textarea is the box. |
| `chat/ComposerTokens.ts` | How the composer puts a token into the text when an image is added. |

`EditorCore` loads the language with the viewer's loader (`features/viewer/ViewerLanguages.ts`, `LanguageId`), so there is one list of languages.

## The core

`EditorCore` props: `value`, `onChange(text, caret)`, `profile`, `commands`, `extras`, `attributes`, `autoFocus` and `handleRef`.

- The text is controlled. A `value` that differs from the document replaces the difference only, so the caret stays where it was. That change is marked as external: it is not reported to `onChange` and it is not in the undo history. A text put into an empty box has the caret at its end.
- `onChange` runs for the person's edits only: typing, paste, undo and `replaceRange`.
- `commands` is what the host does for the keys (`onSubmit`, `onSave`). The profile's keymap reads it when a key is pressed, so a new object on each render is fine. A command the host does not give is not bound.
- `extras` are CodeMirror extensions of the host on top of the profile's (for example the facet value `attachmentCount.of(n)`). `attributes` go to the editable element: the accessible name and aria state.
- `handleRef` receives a `ComposerBoxHandle` once the view exists: `focus`, `selectionStart`, `selectionEnd`, `setSelectionRange` and `closest`, the part of a textarea that the composer, its pickers and dictation use. It also has `editor`, an `EditorController` with `getValue`, `getLanguage`, `getSelection` and `replaceRange`.

## The profile

A profile is a plain object. A new use of the editor is a new profile, not a change of the core.

| Field | Meaning |
|---|---|
| `id` | `ProfileId`: `composer` or `markdown`. |
| `language` | A `LanguageId` (`plain` for none). Loaded when the editor mounts. |
| `wrap`, `lineNumbers`, `readOnly`, `undoHistory` | Switches. |
| `placeholder` | Text shown while the box is empty, or null. |
| `autosize` | `{ minHeight, maxHeight }`: the box grows with its text between the two and scrolls past the larger. Null: the host sets the height. |
| `keymap(commands)` | The key bindings, in order, given the host's commands. |
| `extensions` | Any other CodeMirror extension: widgets, themes. |

The extension points are therefore: a new profile, a new named factory in `Extensions.ts`, an entry in `extensions` of a profile, `extras` of a host, and a new language in the viewer's loader.

### The two profiles

- `composerProfile({ placeholder, readOnly })`: plain text, wrapping, no line numbers and no gutters. Enter, Ctrl+Enter, Cmd+Enter and Alt+Enter call `onSubmit` (never while an IME composes). Shift+Enter is a new line. Undo and redo. The height is 4rem (the textarea's `min-h-16`) up to 40vh. It has the attachment pills.
- `markdownProfile({ placeholder, readOnly, lineNumbers })`: the markdown language, wrapping, the normal editing keys and the undo history. Line numbers are optional. The host sets the height. It is only a profile: there is no file editor in the app yet.

### How a file editor would use the markdown profile

1. Load the text of the file (for example with the file API) into the host component state.
2. Render `<EditorCore value={text} onChange={(next) => setText(next)} profile={markdownProfile({ lineNumbers: true })} commands={{ onSave: save }} />` inside a lazy chunk of its own (the core imports CodeMirror).
3. Add a binding of `onSave` (Mod-s) to the profile, or write a new profile built on `markdownProfile` that does. The host owns saving: it writes `text` back, and reads `handleRef.current.editor.getValue()` if it needs the document at once.
4. Another file type is a new profile with another `language`.

## The attachment pills

An image attachment is a token `[Image #N]` in the text of the message. N is the number the thumbnail shows in the attachment row (1 based; it counts every attachment, not only the images). The token is plain text, so copy, a saved draft and the sent message carry it. `Pills.ts` draws a token as a rounded grey chip with a small image icon and "Image #N", through a `MatchDecorator` with `Decoration.replace` and a `WidgetType`, and lists the chips in `EditorView.atomicRanges`: the caret skips a chip, and Backspace and Delete remove it whole. Selection and copy still work on the text underneath. A token above the number of attachments (`attachmentCount`) has nothing to stand for and stays plain text.

`AttachmentTokens.ts` (pure, table tests in `tests/app/AttachmentTokens.test.ts`): `findTokens`, `tokenInsertion` (the tokens at a range with a space around them as needed), `renumber`, `removeAttachmentToken`, `deletedTokens`, `reconcileEdit` and `attachmentIndexOf` (token number to the index in the row).

Rules in the composer, when the CodeMirror box is on:

- An image added (the "+" menu, paste or drop) gets its token at the caret. A file that is not an image keeps its chip and has no token.
- A thumbnail removed takes its token with it, and the tokens above it move down.
- A pill deleted by hand (Backspace, Delete, cut, a selection) takes its attachment with it, and the tokens above it move down. An attachment never stays attached without its pill. Undo of the insert removes the token and so the attachment; a redo puts back only text.
- The sent text keeps the `[Image #N]` tokens. The attachments travel separately, in the order of their numbers, so the model can match a token to its file.

## The reference pills

A skill is a token `$name`; a file or a folder is `@path`, or `@"a path with spaces"` (quoted as `quotePath` writes it). The token is plain text, and the text stays the source of truth: copy, a draft and the sent message carry it, and a pill is only a CodeMirror view over it (`Decoration.replace` with a widget, `span.cm-reference-pill` with `data-kind` and `data-state`, role `img`, the label `Skill: review`). Offsets are UTF-16 code units. The picker still inserts text; there is no insert of a pill.

Grammar (`ReferenceTokens.ts`, `scanReferences`, table tests in `tests/app/ReferenceTokens.test.ts`): a token starts at a word start (the start of the text or after whitespace) and ends at whitespace or the end of the text. So `$20k`, `a$b`, `x@y.com` and `$review,` stay text. `$` takes only the shape of a skill name (a letter first, then letters, digits and `- _ . :`) and rejects shell-like words: `$1` and any digit-first word, `$`, `${x}`, `$(x)` and the all-caps names (`$HOME`, `$PATH`, `$MY_VAR`). A lower-case or mixed-case word is a skill candidate.

A kind is one row of `REFERENCE_KINDS` (`PillKind`: `skill`, `file`, `folder`; the wire values equal the context reference kinds): sigil, accessible prefix, colour token, icon (a function of the id: a skill is the graduation cap; a file the icon of its extension and a folder the folder, both from `fileIconName`) and label (a skill shows its name; a file or folder shows the base name, a folder with a trailing slash).

Whether a token is a pill depends on the catalogue, the facet `referenceCatalogue` (the last value wins; the default is `loading`). The catalogue is a union by status: `loading`, `failed`, or `ready` with `skills`, `paths` (files and folders) and `folders` (which of the paths are folders). The composer box takes it as the optional prop `references`; the composer feeds it with the skills list and the paths the person picked.

| State | Event | Next |
|---|---|---|
| Text | text changes or the catalogue becomes ready, and the token is known | Pill |
| Pill | the catalogue becomes ready without it | Unavailable (muted; send is allowed, the host skips it) |
| Pill or Unavailable | the catalogue is loading or failed | unchanged (no validation) |
| Text | the catalogue is loading or failed | Text |
| Unavailable | the catalogue knows it again | Pill |


`referenceState(token, catalogue, previous)` is the pure function; the plugin remembers what it drew for `previous`, so a failed list never turns a pill into text. The plugin scans the whole document when it changes or the catalogue changes. The pills are in `EditorView.atomicRanges` with the image pills: an arrow skips one in one press, Backspace and Delete remove the whole token. While an IME composes, the decorations only move with the text and are rebuilt when it ends.

**What send carries.** The text stays the source of truth: it is sent as typed, with `$name`, `@path` and `[Image #N]` in it. Send also builds `references` (`[{ kind, id, label? }]`, the wire `ContextReference`) from the text with `referencesForSend(text, known, drawnSkills)`: the valid tokens, once each, plus the skill pills drawn Unavailable (the skill was a pill and is now gone), so the host records them `unresolved` and skips them; a missing skill warns and never blocks the send. There are no offsets on the wire (the model reads the text; offsets in a client are UTF-16). The composer hands the list to `onSend(text, files, references?)` (absent when empty), and both screens that start a turn put it into `turns.start` with `startRequest` (`features/chat/SendSteps.ts`). A message sent while a turn runs goes through the same call, so the host queues or steers it with its references.

`EditorController.pills(kind?)` returns the drawn pills (`kind`, `id`, `label`, `state`, `from`, `to`); `removePill({ from, to })` deletes the token and one space beside it as an edit of the person (undo covers it), and does nothing when the range is not exactly a drawn pill. `caretReferenceWins(text, caret)` is true when the word at the caret is an `@` token, so `@src/app/x.ts` does not open the slash picker (the picker step calls it). `buildReferences(text, known)` lists the valid tokens once each. The textarea has no pills.

, `/` or `@` list puts plain text in the box (`$name `, `@path `), and the pill is drawn from it. Enter picks the highlighted row and never sends. Enter while the list loads is held (`PickerKey.Hold`: the key is consumed and nothing is sent). Enter with a ready list and no row passes to the box, which sends the text as typed. The rules are in docs/APP.md, "The pickers". The textarea has no pills: it keeps the token as plain text, and the host reads the same `$name` scan of the text.

## Chips in the sent transcript

A sent message draws the same tokens as chips: `features/chat/MessageChips.ts` (`splitMessageText`) cuts the text with `scanReferences` and `resolveKind` (same word-start and trailing-space rules, UTF-16 offsets) and `ReferenceChip.tsx` draws each known token (`data-slot="reference-chip"`, `data-kind`, the full id as tooltip, the label `Skill: review`). The chip shares the icon shapes (`PillIcons.ts`, from `features/kinds/KindShapes.ts`) and the look of the editor pill (20px, rounded, `bg-muted`, 12px text). The stored text is unchanged.

## What it does not change

The pickers read the text and the caret from the editor. `EditorCore` has an `onCaret(text, caret)` prop next to `onChange`: it is called when only the selection changed (a click or an arrow), so a picker whose token the caret left can close. A change of the text calls `onChange` only. The trigger rules are in `docs/APP.md` ("Triggers anywhere"); the same `detectTrigger` and `insertToken` serve the textarea.

Every way to add an attachment goes through one function of the composer (`add`): drop, paste of files and images, the Attach files dialog of the plus menu, and the `/attach` command. An image gets its `[Image #N]` token at the caret of the CodeMirror box (at the end of the text while the editor is not yet loaded); a file that is not an image stays a chip without a token. With the default textarea box there is no token: the image is only a thumbnail. Tests: `tests/app/ComposerCodeMirror.test.tsx`.

The textarea path is untouched and is the default. The pickers (`@`, `/` and `$`), paste of files and images, drop of files, Enter and Shift+Enter, the busy and read-only states, the draft kept by the host, the editing of a queued message and dictation work in both paths: they use the same `ComposerBoxHandle`. The accessible name is the textarea's ("Message"); the editable element has the role `textbox` and `aria-multiline`.

Tests: `tests/app/AttachmentTokens.test.ts`, `tests/app/EditorCore.test.tsx`, `tests/app/ComposerCodeMirror.test.tsx`, `tests/app/ViewerImportGraph.test.ts`. Proof of the geometry: `docs/specs/reports/2026-12-16-codemirror-composer-proof.md`.
