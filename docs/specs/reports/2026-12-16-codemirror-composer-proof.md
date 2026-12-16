# CodeMirror composer: geometry and behaviour proof

Status: built and run (2026-12-16). Branch `feature/composer-codemirror`. The CodeMirror message box is an experiment behind the app option "CodeMirror message box" (flag `composerCodemirror`); the textarea stays the default. Design: `docs/EDITOR.md`.

## What was run

The app ran on the demo backend (`/?demo#/chats/new`) from the Vite dev server of this worktree on port 14940 (stopped after the run). The browser was headless Microsoft Edge 1400 x 900, driven by playwright-core. The CodeMirror page had the flag set in `localStorage` before the page loaded. The script is a scratch file (`composer-cm/proof.cjs` in the chat scratch folder); it is not part of the repository.

Steps on the CodeMirror page: click the box; type "Look at this"; Shift+Enter; type "second line"; drop one PNG on the box; check the pill and the thumbnail; type "and more"; drop a second PNG; Backspace twice at the end of the text; select all and Delete.

## Numbers (CSS px; text 14 px, line height 20 px in both boxes)

| Measure | Textarea | CodeMirror |
|---|---|---|
| Box height, empty | 64 | 64 |
| Box height, two lines | 64 | 64 |
| Box height, six lines | 136 | 136 |
| Box width | 1028 | 1028 |
| Composer frame height, empty | 112 | 112 |
| Composer frame height, two lines, no attachment | 112 | 112 |
| Composer frame height, two lines, one thumbnail | not measured | 200 (the thumbnail row adds 88) |
| Pill height | not applicable | 20 (the line height; the line did not grow) |

The CodeMirror box is not taller than the textarea for the same text.

## Behaviour seen

- The editable element has `role="textbox"`, `aria-multiline="true"` and `aria-label="Message"`.
- After the drop the thumbnail row showed `#1` and the second line held `second line`, a pill with the text "Image #1" and nothing after it but a space.
- A second drop added the pill "Image #2" at the caret, after "and more". The thumbnail row showed `#1` and `#2`.
- First Backspace removed the space after the last pill (2 pills, 2 thumbnails kept). Second Backspace removed the pill "Image #2" whole (1 pill, 1 thumbnail, `#1` kept).
- Select all and Delete removed the other pill and its thumbnail: 0 thumbnails left.
- No page error was raised.

## Screenshots

- `C:/Users/U005345/AppData/Roaming/orca/chat-scratch/172fe566707deb2f5c878ccceb240a57/composer-cm/1-cm-pill-and-thumbnail.png`
- `C:/Users/U005345/AppData/Roaming/orca/chat-scratch/172fe566707deb2f5c878ccceb240a57/composer-cm/2-cm-two-pills.png`
- `C:/Users/U005345/AppData/Roaming/orca/chat-scratch/172fe566707deb2f5c878ccceb240a57/composer-cm/3-cm-after-backspace.png`
- Textarea reference: `.../composer-cm/0-textarea-two-lines.png`

## Not covered

Dark theme, narrow widths (the footer row is not changed by this work), a real IME, touch input, a screen reader, a paste of an image from the clipboard (the drop path was used; paste shares the same `add`), and a send with tokens to a real model.
