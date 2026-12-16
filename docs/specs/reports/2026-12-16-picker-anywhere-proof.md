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

## Correction (2026-12-16, branch fix/slash-commands-and-skills)

The rows "3 (the skills only; a mid-text "/" lists no commands)" above are wrong for the user's rule and are replaced. The rule now: "/" lists Commands and Skills at the start of the text and anywhere else; "$" lists Skills only. Every section shows its heading. The heading did not show because `showGroups` (`PickerEntries.ts`) drew headings only when more than one kind was in the list; a list with one kind (the old mid-text "/" and "$") had none. It is removed. The sticky heading CSS in `components/ui/command.tsx` was not the cause.

Run: Vite dev server on port 14960 (stopped after), demo backend, a session made by sending "hi" (commands run only with a session), headless Edge 1400 x 900, playwright-core. Script and `result.json`: `slash-menu/proof.cjs` in the chat scratch folder. Same numbers in the CodeMirror box and the textarea. No page error.

| Step | Result (both boxes) |
|---|---|
| "asd /" at the end | menu "Commands", headings Commands (30 rows) and Skills (3 rows) |
| "asd / more", caret after the "/" | the same two headings, 30 and 3 rows; text kept, caret 5 |
| "asd $r" | menu "Skills", one heading Skills (3 rows) |
| Heading style | position sticky, top 0px, background oklch(1 0 0) (opaque), visible |
| 40 ArrowDown presses over both sections | every highlighted row inside the list and below the stuck heading |
| "asd /pwd more", Enter on /pwd | the command ran (its notice showed), text "asd more", caret 4, no message sent |
| "asd /label", Enter on /label (needs arguments) | text "/label asd ", caret 7, nothing ran |
| "asd /release-notes more", pick the skill | text "asd $release-notes more", caret 18, menu closed, nothing sent |

Screenshots (folder `.../172fe566707deb2f5c878ccceb240a57/slash-menu/`): `1-cm-asd-slash.png`, `2-textarea-asd-slash.png`, `3-cm-dollar.png`.

## Feather (2026-12-16)

The list of the cmdk menus fades its edges like the chat history (`fadeMask`, 24 px). Headless Edge 1400 x 900, demo backend, "asd /", the CodeMirror box and the textarea gave the same numbers (list 288 px high, 1722 px of rows):

| Scroll | Top fade | Bottom fade | Mask |
|---|---|---|---|
| 0 | no | yes | clear down to 24 px above the bottom, then to transparent |
| 300 (Commands heading stuck at 0) | yes | yes | clear for 28 px (the heading), transparent at 28 px, clear again at 52 px, bottom 24 px fade |
| 1434 (end) | yes | no | heading clear, fade in below it, no bottom fade |

12 ArrowDown presses from the top: the highlighted row was never closer than 24 px to the bottom edge of the list (it stays out of the feather). Screenshots: `chat-scratch/.../feather/cm-1-top.png`, `cm-2-mid.png`, `cm-3-bottom.png` and the same three for the textarea.
