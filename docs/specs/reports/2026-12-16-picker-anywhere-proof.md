# Composer pickers anywhere and sticky headings: browser proof

Status: built and run (2026-12-16). Branch `feature/composer-picker-anywhere`. Design: `docs/APP.md` ("Triggers anywhere", "Sticky group headings") and `docs/EDITOR.md`.

## What was run

The app ran on the demo backend (`/?demo#/chats/new`) from the Vite dev server of this worktree on port 14950 (stopped after the run). The browser was headless Microsoft Edge 1400 x 900, driven by playwright-core. The CodeMirror run had the flag `composerCodemirror` set in `localStorage` before the page loaded. The scripts are scratch files (`picker-anywhere/proof.cjs` and `push.cjs` in the chat scratch folder); they are not part of the repository. The demo has 3 skills and a long command list.

## Trigger in the middle of the text (both boxes, same result)

Steps: type "hello world", Home, 6 times ArrowRight, type "/", look at the menu, Esc, retype "/", ArrowLeft, retype, Enter.

| Step | Textarea | CodeMirror |
|---|---|---|
| Text and caret after the "/" | "hello /world", caret 7 | "hello /world", caret 7 |
| Rows in the menu | 3 (the skills only; a mid-text "/" lists no commands) | 3 |
| Menu bottom to box top (px) | 5 | 5 |
| After Esc: text, menu | text kept, menu closed | text kept, menu closed |
| ArrowLeft out of the token | menu closed | menu closed |
| Enter on the first row | "hello $pdf-report world", caret 18, menu closed, message not sent | same |

The menu is drawn above the whole composer, full width (as before). It does not move with the caret; what follows the caret is the token it reads and replaces.

## Sticky headings (a "/" at the start: 2 sections, Commands and Skills)

Top offset of each heading from the top of the list container (`[data-slot=command-list]`, 288 px high, scroll height 1722; the heading is 28 px high):

| scrollTop | Commands heading | Skills heading |
|---|---|---|
| 0 | 4 | 1540 |
| 120 | 0 | 1420 |
| 600 | 0 | 940 |
| 1434 (end) | 0 | 106 |

The same numbers in both boxes. To see the push, the list was shortened to 96 px for this one measurement:

| scrollTop | Commands heading | Skills heading |
|---|---|---|
| 1500 | 0 | 39.3 |
| 1520 | -15.7 (pushed away) | 19.7 |
| 1540 | -35.4 | 0 (stuck) |

Keyboard: 30 ArrowDown presses from the top, across the Commands to Skills boundary. Every highlighted row was inside the list and below the heading of its group (the first Skills row: top 234 px from the list top, heading bottom 234 px at that moment because the heading of its own group is in the flow above it). ArrowUp back over the boundary: 6 presses, the same result. Textarea and CodeMirror: no row hidden.

## Attachments in the CodeMirror box (caret after "ab", text "ab cd")

| Path | Text after | Caret | Pills | Thumbnails |
|---|---|---|---|---|
| "+" menu, Attachments, Attach files (file dialog, a PNG file) | "ab [Image #1] cd" | 13 | 1 | 1 |
| Paste of an image (ClipboardEvent with a PNG file) | "ab [Image #1] [Image #2] cd" | 24 | 2 | 2 |

No page error in any run.

## Screenshots

Folder: `C:/Users/U005345/AppData/Roaming/orca/chat-scratch/172fe566707deb2f5c878ccceb240a57/picker-anywhere/`

- `1-textarea-mid-menu.png`, `3-cm-mid-menu.png`: the menu after a "/" in the middle of the text.
- `2-textarea-after-pick.png`, `4-cm-after-pick.png`: the text after the pick.
- `5-textarea-sticky-scrolled.png`, `6-cm-sticky-scrolled.png`: the Commands heading stuck while rows scroll.
- `7-textarea-arrow-boundary.png`, `8-cm-arrow-boundary.png`, `10-push-next-heading.png`, `9-cm-attach-dialog-and-paste.png`.

## Not covered

Dark theme, a real IME, touch input, a screen reader, the menu placed at the caret (it stays above the composer), a drop of a file from the desktop (the tests cover the drop path).
