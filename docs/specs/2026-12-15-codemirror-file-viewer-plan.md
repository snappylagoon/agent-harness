# CodeMirror 6 read-only file viewer: plan

Status: Built (steps cm0 to cm3). The how-it-works text now lives in [FILES.md](../FILES.md) (the `files.view` method and the viewer's limits) and [APP.md](../APP.md) (the right sidebar Files tab and the viewer). The host method actually built is `files.view`, not `files.read` (which stays the attachment download). Placement: the file opens in a tab of the main-area dock (`PaneKind.File`, one tab per project and path, params `projectId` and `path`, read again on restore); the first build put the viewer inside the right sidebar with a Back control, and that placement was removed. Editing, Office files, PDFs and images are later slices.

## Why CodeMirror 6

The spike (branch `worktree-agent-a8a9712f002717952`, commit `3f96833`, `spikes/codemirror/`, measured in headless Edge 159, the WebView2 engine) found: core chunk about 130 KB gzip, each language 5 to 35 KB gzip, cold import 46 ms, a 50 MB file opens in about 224 ms, typing 15 to 27 ms, no workers, no `unsafe-eval`, and our production CSP (`style-src 'unsafe-inline'`) needs no change. One weak spot: soft wrap on a very long single line (about 900 ms per keystroke at 1 MB). Monaco was rejected for size and the worker/CSP cost. Read the spike code with `git show 3f96833:spikes/codemirror/src/Editor.ts`.

## Scope

In: `files.read` (read-only content of a granted file), a viewer registry keyed by extension, a viewer lifecycle state machine, a lazy CodeMirror 6 read-only viewer with languages on demand, opening a file from the file explorer, tests, docs.

Out (later): editing and saving, conflict handling, file watching, rich markdown, images, PDF, DOCX/XLSX/PPTX, diff view, minimap.

## Behaviour

States of one open viewer (one named discriminated union, one owning pure reducer; flags are derived):

| State | Event | Next | Notes |
|---|---|---|---|
| Idle | Open(path) | Loading | request id recorded |
| Loading | Loaded(id, file) | Ready | stale ids ignored |
| Loading | Failed(id, code) | Error | `path_not_granted`, `file_too_large`, `not_found`, `binary` kept as the reason |
| Loading | Close / Open(other) | Idle / Loading | the old request is stale |
| Ready | Open(other) | Loading | |
| Error | Retry | Loading | |
| any | Close | Idle | |

Viewer resolution: lower-cased extension (and a few names such as `Dockerfile`, `Makefile`) to a language id; unknown text opens as plain text; binary or too large shows a clear message with no content. Only the Text/code viewer exists in this plan, but resolution goes through a registry (`ViewerKind`, an `as const` object) so Markdown, Image and Pdf can be added later without touching callers.

Built as `files.view` (host `filesView`, `GET /api/v1/harness/files/view`): `files.read` is already the attachment byte download, so every `files.read` below means `files.view`. The wire spells the result `mtime_ms` and `line_ending`.

`files.read`: input like `files.tree` (session or project, plus `path`); the path must resolve (links followed) inside a granted root, else `path_not_granted`; returns `{ path, content, size, mtimeMs, truncated, encoding }`; binary (a NUL byte in the first 8 KB) returns an error code `binary_file`, not content; a hard byte cap (1 MB inline by default, 2 MB maximum, constants in one home) returns `file_too_large` with the size. UTF-8 with a BOM is decoded and the BOM flagged; line endings are reported (`lf`, `crlf`, `mixed`) but not changed.

CodeMirror viewer: read-only (`EditorState.readOnly` and `EditorView.editable` false), line numbers, folding, bracket matching, search panel, no wrap by default; theme built from the app's CSS tokens in light and dark; languages loaded on demand by extension (js/ts/jsx/tsx, json, css, html, markdown, python, rust, yaml); long-line guard: if any line is longer than 100 000 characters, turn off wrapping and skip the language; the whole editor chunk is a dynamic import so it stays out of the main bundle; destroy the view on unmount.

Opening: a file row in the file explorer opens the file. Preferred place: a tab in the main area dock workspace (check how `DockviewView` and pane kinds work); if that is not feasible without large changes, a viewer panel in the right sidebar with a Back control to the tree. The step reports which it chose and why. Single click selects, Enter or double click opens, as the tree's keyboard model allows; keep the explorer's no-hover-background rule.

## Steps

| Step | Title | Depends on |
|---|---|---|
| cm0 | `files.read` host method, protocol method, REST route, client query, error codes, scope table, tests | none |
| cm1 | Viewer foundation in the app: `ViewerKind`, extension to language resolution, lifecycle reducer, tests | none |
| cm2 | Lazy read-only CodeMirror 6 component with theme, languages on demand, long-line guard; dependency added to the app | cm1 |
| cm3 | Wire it: explorer opens a file into the viewer (via the client query), states rendered, tests, `docs/FILES.md` and `docs/APP.md` updates, specs index | cm0, cm2 |

## Acceptance

- A file clicked in the explorer shows its content read-only with syntax highlighting for the listed languages.
- `files.read` refuses a path outside the granted roots (including `..` and links out), refuses binary and over-cap files with their own codes, and never returns content for them.
- The editor chunk is not in the entry bundle (a build or import-graph check) and no CSP change is made.
- A 10 MB file opens without freezing; a file with a line over 100 000 characters opens unwrapped and without a language.
- The viewer state transitions are covered by a table-driven test including a stale response and retry.
- Wire strings and error codes live in their shared homes (`ErrorCodes.ts`, the kinds and methods tables); guards pass; docs pages updated and `bun run docs:check` passes.
- No hover background on tree rows, chrome geometry tokens unchanged.
