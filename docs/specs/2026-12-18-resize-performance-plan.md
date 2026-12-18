# Faster sidebar resize: plan

Status: Phase 1 built (steps rz1 to rz5; real-window numbers not measured yet). Phase 1 only (steps rz1 to rz5). Phases 2 and 3 are listed at the end and are not part of this work.

## Why

After the commit `b5a501cd` ("sidebar resize is a live CSS preview") the centre no longer freezes during a drag. The whole centre is laid out again on every frame: the chat, the dock, the composer and the Tasks board. The app became slow, and the Tasks screen is the slowest.

The findings come from reading code (no measurement yet). The reports are in the session scratch folder `resize-perf/` (`ours.md`, `orca.md`, `t3code.md`, `deepseek.md`, `tasks.md`) and are summarised here.

| # | Cause | Where | Evidence |
|---|---|---|---|
| 1 | The left drag writes `--sidebar-width` on the wrapper of the whole app. A custom property is inherited, so the browser checks every element below it again on each frame (about 1 300 elements on a board of 6 columns and 50 cards). | `components/ui/sidebar.tsx` (the wrapper write), `features/surfaces/RightSidebar.tsx` | T3 Code writes an inline width on two boxes only; its code comment says the variable "restyles the whole app". |
| 2 | `SyncResize.ts` calls `api.layout()` and then `updateAllPositions()` inside the observer callback: a write, then reads, then more writes. This forces extra layouts per frame. `will-change: width` and the extra `contain` on `sidebar-inset` do nothing for width. | `features/layout/SyncResize.ts`, `index.css` | Reading code. Orca and DeepSeek keep one measure per frame. |
| 3 | Fade masks with a scroll-driven animation run on every tab strip and on the chat viewport during the drag. | `features/layout/dock-theme.css`, `chat-chrome.css`, `components/ui/message-scroller.tsx` | Reading code. |
| 4 | Nothing stops a webview, the terminal or a pane from taking the pointer during a drag. | `lib/useResizeDrag.ts` | Orca and DeepSeek put a clear full-screen shield over the page. |
| 5 | The board re-snaps its scroll on each frame (`snap-mandatory`). Near 1 212 px the horizontal scrollbar can appear and go, which changes the strip height by about 15 px and lays out every column again. Cards below the fold are laid out. | `features/board/BoardView.tsx`, `BoardStyle.ts` | Reading code. |
| 6 | There is no frame-time budget and the probe cannot show why frames are slow. | `lib/ResizeProbe.ts`, `docs/APP.md` ("Edge drags") | The probe counts dock layouts, IPC and frame times only. |

## Rules for every step

- The drag is a state machine: idle, dragging, settling (`lib/useResizeDrag.ts`). Do not add flags next to it.
- During `dragging`: no React render per pointer move, no CSS transition on width, no custom property written on a wrapper that holds the app. At the end of the drag: the width goes to state and storage once.
- The centre is not frozen and is not clipped. It reflows live.
- Chrome geometry tokens stay (`--chrome-height`, `--chrome-control-height`).
- Tests are short and table-driven. A test DOM cannot prove layout or speed: say so, and put the real-window checks in the final report.
- Scoped tests only, in the background, with a log and a 2-minute timeout.
- No change to `config/system_prompt.md`, agent prompts or tool descriptions (the evidence gate does not apply).

## Steps

### rz1: write the width on two boxes; add the shield

Files: `components/ui/sidebar.tsx`, `features/surfaces/RightSidebar.tsx`, `lib/useResizeDrag.ts`, `tests/app/ResizeDrag.test.tsx`, `tests/app/ResizeCss.test.ts`.

- During a drag, write an inline `width` on the narrow boxes only: for the left sidebar the gap box and the fixed sidebar box; for the right sidebar its frame and its aside. Do not write `--sidebar-width` or `--right-sidebar-width` on a wrapper while dragging. Write the variable once when the drag ends (the settling phase), then remove the inline widths.
- The shell rail keeps its rule (two widths, commit when the pointer crosses the middle).
- A clear full-screen shield (`position: fixed; inset: 0; z-index` above the panes, `cursor` set, `user-select: none`) exists only while the state is `dragging`. It is removed on release, cancel, lost capture and unmount. Use pointer capture on the handle as now.
- Acceptance: a table test that a pointer move writes no custom property on the wrapper and writes the inline width on the two boxes; a test that the shield exists only in the `dragging` state; nothing is left after release, Esc, cancel or lost capture (no inline width, no `data-resizing`, no shield).

### rz2: one measure per frame in the dock; remove the useless hints

Files: `features/layout/SyncResize.ts`, `features/layout/DockviewAdapter.ts` (only if needed), `index.css`, `tests/app/ResizeHold.test.ts` (or the file that pins `SyncResize`).

- The observer callback reads all sizes first, then writes once, then calls `api.layout()` at most once per frame. Check whether `updateAllPositions()` is still needed after `layout()`; keep it only if a test or the real-window probe needs it, and say why.
- Remove `will-change: width` and the `contain: layout paint` on `sidebar-inset` unless a measured gain is named in a comment (there is none yet).
- Acceptance: a test that two size changes in one frame give one `layout()` call; the existing probe counters keep their budget (`dock_layout` at most one per frame).

### rz3: pause the fade masks while resizing

Files: `features/layout/dock-theme.css`, `features/chat/chat-chrome.css` (or where the transcript mask lives), `components/ui/message-scroller.tsx` (only if a class is needed), `tests/app/ResizeCss.test.ts`.

- While the shell has `[data-resizing]` (set by `useResizeDrag` on its `mark` node; check which ancestor holds it): the scroll-driven feather animation and the mask on the tab strips and on the chat viewport are switched off (`animation: none; mask-image: none`) and come back at the end of the drag. Do not touch the aprons' variables (`--feather-top`, `--feather-bottom`) logic.
- Do not set `text-wrap` or `white-space` in any resizing rule (the guard test in `ResizeCss.test.ts` stays true).
- Acceptance: a source-level test that the rules exist for `[data-resizing]` and are removed at rest.

### rz4: the Tasks board

Files: `features/board/BoardView.tsx`, `BoardStyle.ts`, `BoardParts.tsx`, `tests/app/BoardStyle.test.tsx`.

- The columns strip has no scroll snapping while `[data-resizing]` (`snap-none`; there is already a `data-dragging:snap-none` for card drags: reuse the pattern). Reserve the scrollbar space (`scrollbar-gutter: stable` or an always-present gutter) so the strip height does not change when the scrollbar appears.
- Cards: `content-visibility: auto` with `contain-intrinsic-size` (a fixed estimate), and `contain: layout style` on the card box. Check that drag and drop, the ghost, the edge scroll and the "Move to" menu still work (the existing board tests must pass).
- Do not freeze the board width and do not virtualise the columns.
- Acceptance: tests that the classes are present; the existing `BoardDrag`, `BoardStyle`, board UI tests pass.

### rz5: a budget, counters, a guard and the docs (after rz1 to rz4)

Files: `lib/ResizeProbe.ts`, `tests/app/ResizeProbe.test.ts`, a guard test, `docs/APP.md` ("Edge drags", "Resize hold"), `CHANGELOG.md`.

- The probe report adds: the number of width writes per frame by the drag (must be at most 2 inline writes), the number of `api.layout()` per frame (at most 1), and a frame-time budget: p95 of the frame time at most 20 ms and dropped frames over 20 ms under 5 percent, for the real window (not asserted in the test DOM). Put the budget in `docs/APP.md` and as constants next to the probe.
- A guard test (short): the drag code never writes a `--*-width` custom property while `dragging` (a source scan of `sidebar.tsx`, `RightSidebar.tsx`, `useResizeDrag.ts`).
- Docs: `docs/APP.md` says how the width is written (two boxes, the variable at release), the shield, the paused masks, the board rules, and how to measure in a real window with `window.__resizeProbe.run({ target: "left" })` on a long chat and on the Tasks screen, and with the Chromium Performance panel (Recalculate Style "Elements affected", Layout events per frame, paint flashing). `CHANGELOG.md` gets one entry for the whole work. The other steps do not edit `docs/APP.md` or `CHANGELOG.md`: they put what they changed in their report and rz5 writes it.

## Real-window checks (the person does these; the swarm cannot)

1. Build the desktop app. Open a chat with many turns.
2. In the devtools console: `await __resizeProbe.run({ target: "left", distancePx: 200, steps: 60, stepDelayMs: 16 })`. Repeat for `"right"` and `"dock"`. Compare with the parent of `b5a501cd` and with this branch. Record p95, `droppedFramesOver20ms` and the long tasks.
3. Repeat on the Tasks screen with about 6 columns and 50 cards.
4. Drag by hand: the left sidebar, the shell rail, the right sidebar. Nothing clipped, the width at rest equals the width chosen, a native browser pane hides during the drag and is right at release, the terminal size changes once at release.

## Not in this work

- Phase 2: a four-column CSS grid for the shell (`rail | left | main | right`), one write per frame on one element. A bigger change in `sidebar.tsx`, `ShellFrame.tsx` and `RightSidebar.tsx`. Decide after the numbers of the real-window checks.
- Phase 3: a virtual chat list or a width-keyed cache of wrapped text, for very long chats.
- Freezing the centre or the board width (rejected: it brought back the clipping).
