# Dock workspace: a docking main area with chats, terminals and a browser

<<<<<<< HEAD
Status: Approved for implementation by the owner on 2026-12-11 (phases D0 to D8 and D12; D9 to D11 stay on demand); tmux-like panes with a different session per pane and live streaming per pane are required (5.7). Built: d1 to d8 (d8.3: replaceable panes, `UI_CONTRACT` 8) and d12 (the dock is the default shell: option `dockEnabled`, Settings, Experimental, "Dock workspace", on by default, off returns to the single chat page; the chat-tab strip of a regular chat and `OpenChats.ts` are deleted). Fixed after the first desktop run (2026-12-12, branch fix/dock-shadcn): one tab strip (the orchestrator strip is gone from the dock path: Tasks and the opened agents are panes), the dock follows the shadcn theme (own theme class, tokens only) and shares one tab look with the sidebars; the flag path keeps `ChatWorkspace` until the flag is retired. Fixed after the second desktop run (2026-12-12, branch fix/gaps-dock): a delegate's Tasks view with the scope switch (This agent / Whole chat, read-only) was claimed here but was not in the code until the su-tasks step (2026-12-14: the Tasks pane of the project layout shows it when the chat in front is a sub-agent; the tab still lives in the project layout, a delegate has no layout of its own); closing a chat pane closes the Tasks tab of its chat (`closePane` and `fromDockview`); the header has a "+" menu (`DockPlusMenu`); a restart opens on the chat it was left on, in its project's own layout (the empty-dock shortcut that opened a project chat into the global layout is gone); the WebView2 spec Dock checks the three, not run yet. Not built: D9 to D11 (on demand), D7.4, and a separate `docs/` page (APP.md was enough). Not run by the swarm subtasks, left to the final stage: the Dock, Terminal and Browser WebView2 specs, the G24 golden, the Focus Assist check on Windows, the real-window spikes, the guards, the docs check and a full test run. Detail per phase, as written when each landed: d8 (plugin panes: slot `app.pane`, `UI_CONTRACT` 7 and the mirror from d8-proto; in the app `pluginEntry` in the layout doc, `openPluginPane`, the pane drawn in its own crash boundary, a placeholder with Close for a missing plugin that keeps the layout entry, the palette command "Open plugin pane: <title>", `api.pane` with state capped at `PANE_STATE_MAX_CHARS` 64000; three `SplitUi` cases and the fixture `pane-module.js`; left to the final stage: the full test run and the real-window check, there is no `Plugin.webview2.ts`), d7 (agent tools `terminal_open`, `terminal_list`, `terminal_read` with a line cursor and a rendered screen read, `terminal_send` under the command rules, `terminal_wait`; ownership with the `shared` flag and `terminals.update`; the feed card of `terminal_open` with a Show terminal link, the Agent badge and the share switch in the pane header; the G24 golden written and not run; D7.4 not built), d4 app side (the terminal pane on xterm 6: stream hook with offset reattach and acks, key capture with a documented escape set, banner and respawn, capability hiding, demo shell, `Terminal.webview2.ts` written and not run; D4.5, D4.6 and the app part of D4.7 and D4.9), d6 (Browser pane: `features/browser/` with the address rule, own history, port quick links and the sandboxed iframe, the dock command "Open browser pane", the shared allowlist and CSP `frame-src`; `BrowserAddress.test.ts` and one `SplitUi` mount case; `Browser.webview2.ts` written, the run is left to the final e2e stage), d5 (attention and keyboard model: state dots, Needs you, jump to next blocked, title count and badge, `mark_seen` with window focus, silent coalesced ask notice, rebindable dock shortcuts and the `resolveKey` collision matrix; left to the final stage: the Focus Assist check on Windows, the terminal-focused rule awaiting D4 (a context flag only), and no `Attention.webview2.ts` because an ask needs a model), d1 (pane/tab tree model, safe shell re-layout), d3 (chat splits, first behind the flag `dockEnabled`, on by default since d12: `PaneHost`, per-pane sessions streaming live over a ref-counted shared feed, focus-aware keys, palette commands, drag a sidebar row to a pane edge, read-only second pane, cap of 8, `SplitUi`, axe case and `Dock.webview2.ts`; the e2e spec and the real-window behaviour are left to the final e2e stage) and d2 (dockview 8.11.1 kept: MIT core, React 19 in its peer range, lazy-loaded adapter `DockTree <-> dockview JSON` with a table test, mounted by d3; the real-window spike items are left to the final e2e stage), and the D4a ConPTY spike (`scripts/spikes/PtySpike.ts`, result under D4a: `Bun.spawn({terminal})` works on Windows interpreted and compiled for PowerShell, cmd and Git Bash; Ctrl-C is the one defect; no driver change needed). Written 2026-12-11 against main (1b88ba4d) from six read-only investigations (peers, layout libraries, terminals, browser, wire and host, agents and panes) and a critic pass. Nothing was compiled or run: every claim marked "unverified" needs the spike named in its phase. Related: [APP_STATE_PLAN.md](APP_STATE_PLAN.md) (storage seam), [PROJECT_WORKSPACE_PLAN.md](PROJECT_WORKSPACE_PLAN.md) (agent states), [SELF_EDIT_CORE_PLAN.md](SELF_EDIT_CORE_PLAN.md) (swap and protected paths), [UI_SLOTS.md](UI_SLOTS.md) and [UI_PLUGINS_PLAN.md](UI_PLUGINS_PLAN.md) (slots). D13 (tree presets and pane operations) is approved on 2026-12-12 and added below.
=======
Status: Approved for implementation by the owner on 2026-12-11 (phases D0 to D8 and D12; D9 to D11 stay on demand); tmux-like panes with a different session per pane and live streaming per pane are required (5.7). Built: d1 to d8 (d8.3: replaceable panes, `UI_CONTRACT` 8) and d12 (the dock is the default shell: option `dockEnabled`, Settings, Experimental, "Dock workspace", on by default, off returns to the single chat page; the chat-tab strip of a regular chat and `OpenChats.ts` are deleted). Fixed after the first desktop run (2026-12-12, branch fix/dock-shadcn): one tab strip (the orchestrator strip is gone from the dock path: Tasks and the opened agents are panes), the dock follows the shadcn theme (own theme class, tokens only) and shares one tab look with the sidebars; the flag path keeps `ChatWorkspace` until the flag is retired. Fixed after the second desktop run (2026-12-12, branch fix/gaps-dock): a delegate on its own route has its Tasks tab again (with the scope switch); closing a chat pane closes the Tasks tab of its chat (`closePane` and `fromDockview`); the header has a "+" menu (`DockPlusMenu`); a restart opens on the chat it was left on, in its project's own layout (the empty-dock shortcut that opened a project chat into the global layout is gone); the WebView2 spec Dock checks the three, not run yet. Built later (docs reconcile, 2026-12-14): D7.4 (OSC 633 marks and `terminal_run`, see D7.4) and the terminal docs (D4.9); the plan checkboxes D0.1, D1.1, D4.1 to D4.4, D4.7, D4.9 and D12.1 now match the code. Not built: D9 to D11 (on demand); no separate `docs/` page (APP.md, PLUGINS.md and the other pages are enough). Pending gates, not run by the swarm subtasks, left to the final stage: the PR text of D0.2, the D4.8 real-window run, the Dock, Terminal and Browser WebView2 specs, a live golden for `terminal_run`, the G24 golden, the Focus Assist check on Windows, the real-window spikes, the guards, the docs check and a full test run. Detail per phase, as written when each landed: d8 (plugin panes: slot `app.pane`, `UI_CONTRACT` 7 and the mirror from d8-proto; in the app `pluginEntry` in the layout doc, `openPluginPane`, the pane drawn in its own crash boundary, a placeholder with Close for a missing plugin that keeps the layout entry, the palette command "Open plugin pane: <title>", `api.pane` with state capped at `PANE_STATE_MAX_CHARS` 64000; three `SplitUi` cases and the fixture `pane-module.js`; left to the final stage: the full test run and the real-window check, there is no `Plugin.webview2.ts`), d7 (agent tools `terminal_open`, `terminal_list`, `terminal_read` with a line cursor and a rendered screen read, `terminal_send` under the command rules, `terminal_wait`; ownership with the `shared` flag and `terminals.update`; the feed card of `terminal_open` with a Show terminal link, the Agent badge and the share switch in the pane header; the G24 golden written and not run; D7.4 (OSC 633 marks, `terminal_run`) built later), d4 app side (the terminal pane on xterm 6: stream hook with offset reattach and acks, key capture with a documented escape set, banner and respawn, capability hiding, demo shell, `Terminal.webview2.ts` written and not run; D4.5, D4.6 and the app part of D4.7 and D4.9), d6 (Browser pane: `features/browser/` with the address rule, own history, port quick links and the sandboxed iframe, the dock command "Open browser pane", the shared allowlist and CSP `frame-src`; `BrowserAddress.test.ts` and one `SplitUi` mount case; `Browser.webview2.ts` written, the run is left to the final e2e stage), d5 (attention and keyboard model: state dots, Needs you, jump to next blocked, title count and badge, `mark_seen` with window focus, silent coalesced ask notice, rebindable dock shortcuts and the `resolveKey` collision matrix; left to the final stage: the Focus Assist check on Windows, the terminal-focused rule awaiting D4 (a context flag only), and no `Attention.webview2.ts` because an ask needs a model), d1 (pane/tab tree model, safe shell re-layout), d3 (chat splits, first behind the flag `dockEnabled`, on by default since d12: `PaneHost`, per-pane sessions streaming live over a ref-counted shared feed, focus-aware keys, palette commands, drag a sidebar row to a pane edge, read-only second pane, cap of 8, `SplitUi`, axe case and `Dock.webview2.ts`; the e2e spec and the real-window behaviour are left to the final e2e stage) and d2 (dockview 8.11.1 kept: MIT core, React 19 in its peer range, lazy-loaded adapter `DockTree <-> dockview JSON` with a table test, mounted by d3; the real-window spike items are left to the final e2e stage), and the D4a ConPTY spike (`scripts/spikes/PtySpike.ts`, result under D4a: `Bun.spawn({terminal})` works on Windows interpreted and compiled for PowerShell, cmd and Git Bash; Ctrl-C is the one defect; no driver change needed). Written 2026-12-11 against main (1b88ba4d) from six read-only investigations (peers, layout libraries, terminals, browser, wire and host, agents and panes) and a critic pass. Nothing was compiled or run: every claim marked "unverified" needs the spike named in its phase. Related: [APP_STATE_PLAN.md](APP_STATE_PLAN.md) (storage seam), [PROJECT_WORKSPACE_PLAN.md](PROJECT_WORKSPACE_PLAN.md) (agent states), [SELF_EDIT_CORE_PLAN.md](SELF_EDIT_CORE_PLAN.md) (swap and protected paths), [UI_SLOTS.md](UI_SLOTS.md) and [UI_PLUGINS_PLAN.md](UI_PLUGINS_PLAN.md) (slots). D13 (tree presets and pane operations) is approved on 2026-12-12 and added below.
>>>>>>> step/dk

## 1. Goal

The desktop app becomes `left sidebar | docking main area | right sidebar`. The main area is a tree of splits and tab groups, like tmux or Orca, and any pane can hold any kind of content. Four capabilities:

1. **Docking layout**: split right or down, drag a tab to a pane edge, resize, close, maximise, keyboard focus between panes; layout restored per project.
2. **Several chats side by side**, each a live session, with drafts and approvals that stay correct when a pane is hidden.
3. **Terminals** as panes, starting in the chat's folder, else the project folder, else the app target root; agent-visible.
4. **A browser pane** for our own things (dev servers, previews, docs), later for any site, later still agent-driven.

Non-goals for v1: popout windows, remote terminals, plugin-contributed pane kinds (phase D8), a pty that survives an engine swap.

## 2. How others do it

| Product | What it does | Copy | Avoid |
|---|---|---|---|
| Orca ([stablyai/orca](https://github.com/stablyai/orca), MIT, Electron; docs: [tabs-panes-splits](https://orca.dev/docs/model/tabs-panes-splits), [browser](https://orca.dev/docs/browser/overview)) | Layout per worktree; tab groups in a nested split tree; drag to the right or bottom edge to split; any tab kind beside any other; xterm.js with ptys in a separate daemon; Chromium `<webview>` per worktree, driven by an `orca` CLI with snapshot refs | Layout keyed by workspace root; stable pane ids agents can address; pty owner outside the UI; CLI parity for the agent (`terminal list/read/send/wait`); snapshot with element refs | Electron-only parts (`<webview>`, debugger attach); its several pty layers; refs that go stale after navigation. Source not read, schema unverified |
| Wave Terminal ([wavetermdev/waveterm](https://github.com/wavetermdev/waveterm), Apache-2.0) | n-ary layout tree of blocks (terminal, web, preview, chat); view-type registry; docs warn past about 25 blocks per tab | A view-type registry; collapse single-child nodes on delete; layout as data | Its own tiling engine when a library covers it |
| Zed ([docs](https://zed.dev/docs/terminal), `pane_group.rs`) | Three docks plus a split centre; `PaneGroup` is a pane or an axis with flex weights; `terminal.working_directory` policy | Fixed edge docks, free centre; load defensively (bad flexes fall back to equal) | Nothing; no embedded browser |
| VS Code ([ptyHost](https://github.com/microsoft/vscode/blob/main/src/vs/platform/terminal/common/terminal.ts), [integrated browser](https://code.visualstudio.com/docs/debugtest/integrated-browser), `grid.ts`) | Outer workbench grid plus inner editor grid; pty host process; flow control by character acks (high 100000, low 5000); browser as an editor tab with agent tools and per-site prompts | Two levels (fixed shell, dockable inside); ack-based flow control; user control over agent browser tools | Treating Simple Browser (an iframe) as the model for a real browser |
| Cursor 3.1 and Claude Code desktop ([Cursor](https://cursor.com/changelog/3-1), [Claude](https://claude.com/blog/claude-code-desktop-redesign)) | Tiled agents, drag a sidebar row into a tile, expand to focus, persisted layout; a side chat that reads the parent and never writes back | Drag a row to a tile; expand-to-focus; persisted layout | Tile limits and keys are unverified |
| cmux, agent-deck, claude-squad, Conductor, Superset | Attention ring on a pane, jump to the latest unread, status from hooks; mostly macOS or WSL only | Ring plus a global "needs you" count; dev-server port detection for the browser pane | Screen scraping for state (we own the engine); `autoyes`; none is a Windows reference |
| Zed agent panel, Codex app | Queue by default with steer; OS notification when done or blocked; Codex grants leak across threads (third party) | Queue plus steer; notify once per ask | Approval grants shared across sessions |
| dockview ([mathuo/dockview](https://github.com/mathuo/dockview), `dockview-react` 8.11.1) | Zero-dep React docking: groups, drag to edge, floating, serialize, renderer `always` | Chosen for the centre area (5.1) | Keyboard docking and F6 are marked Enterprise: write our own shortcuts. Licence page not read |
| flexlayout-react ([caplin/FlexLayout](https://github.com/caplin/FlexLayout), MIT) | JSON model with named actions, borders, maximise | Fallback behind the same model; its action-per-change pattern for our reducer | Tab renderers created by a factory: same lifetime caveat as dockview |
| react-resizable-panels ([bvaughn](https://github.com/bvaughn/react-resizable-panels)), react-mosaic, rc-dock, golden-layout, Lumino | Splits only (RRP), or heavy, Ant-styled or imperative DOM owners | RRP only if the hand-written shell handle is ever replaced | The rest: wrong fit for React 19 and shadcn |
| xterm.js 6 ([flow control](https://xtermjs.org/docs/guides/flowcontrol/)), [Bun.Terminal](https://bun.com/docs/runtime/child-process), node-pty, portable-pty, Warp ([blog](https://www.warp.dev/blog/building-warp-on-windows)) | Renderer and pty stack; ConPTY swallows unknown DCS | OSC (7, 633) for shell marks, never DCS; the `windowsPty` option; DOM renderer fallback | node-pty inside a compiled binary (unverified); `tauri-plugin-pty` as a foundation (immature) |
| Tauri child webviews ([docs](https://v2.tauri.app/reference/javascript/api/namespacewebview), [issue 11452](https://github.com/tauri-apps/tauri/issues/11452)) | Native webview over a DOM rect, behind the `unstable` feature | Isolate behind one Rust module and one TS wrapper | Layering under the DOM (impossible); sync commands on Windows (deadlock warning) |

## 3. Target shell layout

```mermaid
flowchart LR
    subgraph Shell["Shell (fixed, shadcn)"]
        L["Left sidebar<br/>Chats, Agents, Projects<br/>state dots, Needs you"]
        subgraph Main["Dock (dockview, ours: LayoutDoc)"]
            direction TB
            G1["Group A: tabs<br/>chat, chat, tasks"]
            G2["Group B: tabs<br/>chat"]
            G3["Group C: tabs<br/>terminal, terminal"]
            G4["Group D: tabs<br/>browser"]
        end
        R["Right sidebar<br/>plugin slot app.sidebar.right"]
    end
    L --- Main --- R
    Store[("LayoutDoc store<br/>per project root + global<br/>versioned, normalised on load")] --> Main
    Main -->|"focused pane = route"| Router["#/sessions/:id"]
    Router --> L
    Main -->|"terminals.* (WS)"| Eng["Engine sidecar<br/>PtyDriver, ring buffer"]
    Main -->|"iframe, later child webview"| Web["Browser surface<br/>allowlist: loopback"]
```

Fixed outside, dockable inside (VS Code, Zed). The right sidebar stays an app-level column; it is not a dock edge.

## 4. Model

Our own versioned document; dockview is a view of it, never the wire format.

```ts
type LayoutDoc = {
  v: 1
  scope: { kind: 'project' | 'global'; id: string }
  dock: DockTree            // neutral tree: split(direction, sizes, children) | group(tabs, active)
  panes: Record<PaneId, PaneRef>
  active: PaneId | null
}
type PaneRef = { kind: PaneKind; title?: string; sessionId?: string; terminalId?: string; cwd?: string; url?: string; profile?: string }
```

- `PaneKind` is one shared table: `chat`, `tasks`, `terminal`, `browser`, `plugin` (wire strings snake_case, one home, guarded).
- Pure TypeScript, headless-testable like `Tabs.ts`: `normalize` (drop panes whose session is gone, drop empty groups, collapse single-child splits, reset invalid sizes to equal), `defaultLayout`, and named actions `openPane`, `closePane`, `moveToGroup`, `splitActive`, `focusDirection`, `toggleMaximize`.
- Pane params are JSON only: ids, folder, url. Never drafts, scrollback or session data.
- `dock` converts to and from dockview JSON in one adapter file; lock-in is that file.

## 5. Decisions

### 5.1 Layout engine

| Option | For | Against |
|---|---|---|
| A. dockview for the centre (recommended) | Splits, drag to edge, floating, serialise, renderer `always` keeps terminals and iframes mounted, React 19 peer range, active releases | Keyboard docking is Enterprise; theming to shadcn tokens; popout under WebView2 unverified; large package |
| B. flexlayout-react | Action model, MIT, borders | Smaller community; same lifetime caveats |
| C. Own tree (Orca, Wave) | Full control, testable reducers | Drag-to-dock and tab strips are weeks of work and the main bug source |
| D. react-resizable-panels plus own tabs | Tiny, accessible separators | Still our drop zones and persistence |
| E. Lumino, golden-layout, rc-dock | Mature docking | Fight React or drag in an Ant stack |

Recommendation: A behind the neutral model, after a one-day spike (D2). Fallback B, or a small C (split, close, resize, no drag docking), behind the same `LayoutDoc`; only the adapter changes. Own shortcuts for directional focus, split, zoom, close.
Why: the model and rules are ours either way; the library only supplies the drag and resize UI.

### 5.2 Pane kinds registry

Built-in kinds in a code registry first: `{ kind, component, defaultTitle, resourceKind?, singleton?, keepMounted }`. Plugins get a slot `app.pane` (add-only `UI_CONTRACT` bump, mirror regenerated) only in D8, and a plugin pane is `{ kind: plugin, plugin_entry }` so the closed set of kinds stays validated. An uninstalled plugin's pane becomes a placeholder. Why late: the registry shape is easy to get wrong before three real kinds exist.

### 5.3 Where the pty lives and the stream protocol

| Option | For | Against |
|---|---|---|
| A. Engine sidecar, protocol domain `terminals`, `PtyDriver` seam over `Bun.spawn({terminal})` (recommended v1) | One auth, one WS, scopes, agent tools in-process, fake driver for tests | Ptys die on every swap, crash and app quit; JSON frames, base64 overhead |
| B. Rust shell (portable-pty) | Survives an engine swap | Dies with the app; invisible to agent, CLI and tests; unverified Rust side |
| C. Separate long-lived pty host (Bun, second mode of the sidecar; Orca daemon, VS Code ptyHost) | Survives swaps; headless xterm snapshots | Second process to supervise and secure; Windows may kill it with the app and lock its exe (unverified); heavy for v1 |
| D. Separate Rust pty host | Best ConPTY control | New binary and signing path |

Recommendation: A for v1, designed so C is a move, not a rewrite: the `PtyDriver` interface and the `terminals.*` wire are the product; the process that runs them can change. A restored terminal pane whose pty is gone shows "process ended, last screen kept" and offers a respawn in the last cwd; we do not fake survival. C is its own spec if users need survival, decided after the D4a spike and a period of real use.
Why: the critic found three unproven Windows facts under C (Bun ConPTY in a compiled binary, Tauri killing sidecar children on exit, the exe lock during a swap). A ships value without them.

Stream protocol (v1, on the existing WebSocket, JSON only):
- Output events `{kind: output, data_b64, offset}`; the cursor is the byte offset; replay from `after` out of a ring buffer (about 1 MB); `WatchGap` when `after` is older; `restore: tail` snapshot after a gap.
- Flow control: the client acks from the xterm `write` callback every about 5000 chars; the engine pauses reads above 100000 unacked and resumes below 5000 (VS Code constants); a stall timer; coalesce about 16 ms; a lagging socket gets `closed.reason: lagged` and re-attaches from its last offset.
- One size owner per terminal (`resize` with `intent: claim`); other clients letterbox.
- Binary frames or a dedicated socket are a later optimisation if the feed or approvals starve (measured in D4a); an addition, not a rewrite.

### 5.4 Browser pane

| Option | For | Against |
|---|---|---|
| A. iframe (recommended v1) | No Rust, layout is plain DOM, drag and split work, testable | CSP `frame-src` must be added; sites with X-Frame-Options or frame-ancestors refuse; no history or devtools API; agent cannot drive it |
| B. Tauri child webview (`unstable`) | Real browser, own cookies, nav hooks, shows as a CDP target | Draws above the DOM (overlays, drag, menus), rect sync, unstable API, Windows deadlock and focus history, WebView2 e2e only |
| C. Separate window | Stable API | Not docked |
| D. Electron webview | What Orca does | Means replacing the shell |
| E. Headless Chromium screencast | Same view as the agent | Poor human UX; needs an installed Edge or Chrome |

Recommendation: A for v1 on loopback only; external URLs open in the system browser through the existing opener. B (D10) only when owners need arbitrary sites; agent control (D11) only after B, behind a setting, CDP port off by default.
Why: our own pages are the stated need; B and the CDP port carry the highest security and UX cost.
- One allowlist function shared with `candidate_view` (`LOCAL_HOSTS`): http on `127.0.0.1` or `localhost`, plus explicit user-added hosts. No token in any URL; the pane never gets the API token. The sidecar is addressed as `127.0.0.1` so cookies of a dev server on `localhost` cannot reach it.
- `sandbox="allow-scripts allow-forms allow-same-origin allow-popups"`, `referrerpolicy=no-referrer`; never serve guest content from the app origin.
- A blocked frame has no error event: detect by timeout and show "this page does not allow embedding" with Open externally.

### 5.5 Layout persistence

| Option | For | Against |
|---|---|---|
| A. Local through the `usePluginState` seam (`app`, `dock.<scope>`), moving to the AppState service when it exists (recommended v1) | No protocol work; one seam to migrate | Per webview origin (dev and Tauri differ); invisible to the CLI and a second window |
| B. Server `layouts` domain, revisioned, `layouts.watch` | One truth for all clients | New table, methods, catalogue rows, conflict handling; large before panes exist |
| C. Raw `localStorage` keys | Fastest | Against the direction of APP_STATE_PLAN |

Recommendation: A now, B only when a second client needs the layout (D9). Scope: one `LayoutDoc` per project root plus one `global` for chats outside any project (Orca: per worktree). Debounce writes (about 500 ms); size cap; a corrupt or unknown version falls back to `defaultLayout`, never throws. Local-only UI state (sidebar widths, maximised, window geometry) stays outside the doc. Persist the `LayoutDoc` envelope, never raw dockview JSON.

### 5.6 Route and layout

The layout is the source of truth; the URL `#/sessions/:id` is the focused chat pane's session, so sidebar highlight, `sessionOfPath`, back memory and plugin context keep working. Navigating to a session focuses an existing pane for it, else opens or replaces in the focused group. The `key={id}` remount in `chatRoute` must go before the dock mounts, or every navigation rebuilds terminals.

### 5.7 Panes with different sessions, and streaming per pane (owner decision, 2026-12-11)

Panes work like tmux panes: each chat pane holds its **own session** and is fully live, not only the focused one.

- Every chat pane has its own **stream context**: its subscription to the session feed, its live turn (tokens, tool rows, sub-agent rows), its scroll place, its composer and draft, its pending approvals. Two panes show two turns streaming at once.
- Focus decides only where keyboard input goes, which pane `mark_seen` follows, and what the hash `#/sessions/:id` names; it never pauses another pane.
- A hidden pane (another tab of its group is shown, or the window is hidden) keeps its stream context mounted (`always`) but may drop to a cheap state: no rendering work, the subscription stays so no event is lost.
- Streaming per pane is cheap to share: one subscription per session id, ref-counted across the panes that show it. The same session in two panes is allowed: they share that one store, the pane with focus has the enabled composer, the other is read-only.
- An approval or question raised in any pane marks that pane (attention ring) and the global "Needs you" count, even when the pane is not focused.
- Limits: default 8 open chat panes; past the cap the oldest hidden pane suspends its rendering (never its subscription).

### 5.8 Terminal cwd (one engine function, table-tested)

Order: the chat's task folder or working folder (`sessionWorkspace`); else the project folder (`getSessionProject`); else the app target root. "Target root" does not exist in code today: define it as the first workspace folder, else the workspaces base (`Documents/Agent Harness`), in that one function. Create the folder if missing, resolve in the engine, pass an absolute path; the page may only name a session, a project or a granted workspace folder, never a free path.

## 6. Protocol additions

Rows in `PROTOCOL_CATALOGUE.md` first, then the scope table, then `bun run protocol:generate`. Names snake_case; constants (`PaneKind`, `TerminalStatus`, `TerminalEventKind`, `TerminalCwdSource`, error codes) are exported from one home each, never literals.

| Method or event | Transport | Scope | Notes |
|---|---|---|---|
| `terminals.create` | rest, ws | `terminals:run` | `{cwd?, session_id?, project_id?, shell?, cols, rows, title?, idempotency_key}`; result `Terminal {id, title, cwd, cwd_source, shell, pid, status, exit_code, cols, rows, head}` |
| `terminals.list`, `terminals.get` | rest | `terminals:read` | filter by session, project, status |
| `terminals.close` | rest | `terminals:run` | kills the child tree first, then closes the pty |
| `terminals.resize` | rest, ws | `terminals:run` | `intent: claim or update` |
| `terminals.input` | ws | `terminals:run` | `{id, data_b64}`; size and rate limit |
| `terminals.attach` | ws sub | `terminals:run` | `{id, after?, restore?}`; events `output`, `resized`, `exit`; gap and lagged as in `sessions.watch` |
| `terminals.ack` | ws | `terminals:run` | consumed chars, for flow control |
| `terminals.watch` | ws sub | `terminals:read` | created, updated, closed |
| `terminals.shells` | rest | `terminals:read` | detected shells for a picker |
| `layouts.*` | later (D9) | `sessions:read`, `sessions:write` | `get`, `put` with `expected_revision`, `watch`; neutral tree, never dockview JSON |
| `app.pane` slot | UI contract | add-only bump | D8 |

New error codes, added to `AiErrorCode` and the error table together: `terminal_not_found` (404), `terminal_cwd_invalid` (422), `terminal_shell_not_found` (422), `terminal_limit_reached` (429), `terminal_input_too_large` (413), `terminals_not_configured` (503).

Agent tools (modelled on `orca terminal`): `terminal_open`, `terminal_list`, `terminal_read` (stream cursor with ANSI stripped, or the rendered screen), `terminal_send` (text, enter, interrupt), `terminal_wait` (idle, text, exit). `process_start` stays for headless background jobs. Later: OSC 633 marks so a `terminal_run` can return the exit code and the output slice.

## 7. Security and approvals

- A terminal is a shell. New scope `terminals:run`, enforced by the host (scopes are carried but not enforced today and `*` grants all: enforcement for this scope is part of D4, not assumed), plus a host setting `terminals.enabled` that is on only for the loopback desktop sidecar.
- A terminal the person types into in their own UI needs no per-use approval; a non-operator token is refused. An agent-opened terminal is a tool in the same access class as `process_start` (asked each call). `terminal_send` goes through the command rules (`deny_commands`, `classifyCommand`) on the typed text. The agent cannot write into a user-opened terminal unless the user marks it shared. Approvals stay scoped to their session.
- Agent-opened terminals get `scrubbedEnvironment()`; user terminals inherit the user's environment minus the engine token and provider keys.
- Plugin panes can call `terminals.*` only with `requires.scope` declared; the install gate names it; agent session tokens never get `terminals:run` without a human approval.
- WebSocket upgrade: exact Origin check for the app origins (`http://tauri.localhost` in a Windows build, `http://localhost:1420` in dev; `https://tauri.localhost` only if `useHttpsScheme` is ever set; read from the code in D4a, not observed in a running build; the server has no Origin check on the upgrade today), loopback bind only.
- Persisted scrollback can hold secrets: v1 keeps the ring in memory and saves only title, cwd, size and a short tail on close (no tail for agent-opened terminals), cleared when the pane is closed; never in the layout document.
- Browser: the allowlist above; block `file:`, `chrome:`, `edge:`, `tauri:`, `agh-ui:`, `ipc:`; popups and downloads denied by default; page text is untrusted data for any agent. CSP `frame-src` widens the policy for every plugin module: loopback only; `tests/app/Csp.test.ts` pins it. The CDP port (D11) exposes every webview including Tauri IPC and has no authentication: off by default, random port, loopback, target-filtered, verified before shipping.
- Self-edit: the pty and terminal code, the `terminals:run` scope, the allowlist and the CSP join the protected paths of SELF_EDIT_CORE_PLAN. `host.drain` ends terminals with a visible notice.

## 8. Windows specifics

- Shells, detected in the engine and returned by `terminals.shells`: `pwsh.exe`, `powershell.exe`, Git Bash (resolved from the Git install dir; reject `System32\bash.exe`, the WSL launcher and MSYS2 bash on PATH), `cmd.exe`, WSL distros as `wsl.exe -d <name> --cd <path>` with path translation. Extend `ShellKind` (five kinds today) and reuse `chooseShell`; spawn interactive (no `-NonInteractive`).
- ConPTY through `Bun.spawn({terminal})` (verified by the D4a spike on Windows 11 build 10.0.26300, Bun 1.4.5, interpreted and in a `bun build --compile` binary): re-rendered output (about 80-byte chunks), no termios (`inputFlags` and `localFlags` read 0), resize works, UTF-8 round trips (cmd needs `chcp 65001`). `terminal.close()` ended the shell and its grandchild on this build; on builds before Windows 11 24H2 it may not, so always kill the tree first (`taskkill /T /F`, as `killTree`), then close. `proc.kill()` alone leaves the grandchild alive. Ctrl-C (`\x03`) does not interrupt a running command in PowerShell or cmd (it works in Git Bash): D4 needs an `interrupt` fallback (see the D4a result). Fallbacks if it ever regresses: node-pty (works interpreted, fails as is in a compiled binary: the addon is not embedded) or portable-pty in a small Rust exe, behind the same `PtyDriver`.
- xterm: `windowsPty: {backend: 'conpty', buildNumber}`, `TERM=xterm-256color`, UTF-8 (`chcp` caveats), DOM renderer fallback and a cap of about 6 live WebGL contexts.
- Shell integration with OSC 7 and OSC 633 only; ConPTY swallows DCS.
- Paths: backslashes, drive letters, UNC and long paths in cwd; the working folder may not exist yet (create it).
- Key capture: a focused terminal gets keys first (Ctrl+B, Ctrl+K, Ctrl+W and Alt+Left are all used by the app); a small documented escape set and a pane chord prefix; no tmux `Ctrl+B` prefix.
- WebView2: DPI (physical against logical pixels for a child webview, xterm fit after maximise or restore) and IME. A second executable (a later pty host) means signing and SmartScreen work; Defender may prompt on a new child process in a signed build (release checklist).

## 9. Phases

Rules for every phase: it merges only with a green gate; main is never left broken; a flag (`dock.enabled`, off by default until D3 passes) hides new behaviour until the phase says otherwise; tests per AGENTS.md (short, table-driven, one behaviour; delete tests of removed features; `bun run test:guards`, `bun run docs:check`, and `bun run protocol:generate` when the wire changes); long runs in the background with a log; one full `bun test` at a time.

```mermaid
flowchart TD
    D0[D0 Green baseline<br/>fix 5 tab tests] --> D1[D1 Safe shell re-layout<br/>plus pane and tab tree model]
    D1 --> D2[D2 Dock library spike and adapter]
    D2 --> D3[D3 Chat splits behind a flag]
    D0 --> D4a[D4a ConPTY spike<br/>independent of layout]
    D4a --> D4[D4 Terminal domain and pane]
    D3 --> D4
    D3 --> D5[D5 Attention and shortcuts]
    D3 --> D6[D6 Iframe browser pane]
    D4 --> D7[D7 Agent terminal tools]
    D4 --> D9[D9 Server layouts, optional]
    D6 --> D8[D8 app.pane plugin slot]
    D7 --> D8
    D6 --> D10[D10 Child webview, optional]
    D10 --> D11[D11 Agent drives the browser, optional]
    D5 --> D12[D12 Retire old strips, docs, flip flag]
    D8 --> D12
```

### D0 Green baseline (gate for everything)

- [x] D0.1 Fix or replace the 5 failing chat-tab Ui tests (commit 9c076fc7); delete tests of behaviour that was dropped. Built: moot, the chat-tab strip and its Ui tests are deleted (D12.1); no ChatStrip test remains in `tests/app`.
- [ ] D0.2 Record the axe baseline (`AxeUi.tsx`) and the current `bun test tests/app` result in the PR text. Pending gate: PR text, left to the final stage (the axe baseline and the `tests/app` result are recorded when it runs).
- [ ] D0.3 Note the G20 lead stall as a known open item; do not start D3 while it blocks `bun test`. Not done here: a note on an open item, no code; D3 landed regardless, the final full run decides.
- Tests: `bun test tests/app` and `bun run test:guards` green. Gate: zero failing tests in `tests/app`. Kill: if the tab tests need a redesign, fold D0 into D1.

### D1 Safe shell re-layout and the pane/tab tree model

No new dependency, no visible behaviour change.

- [x] D1.1 Extract `MainArea` from `Shell.tsx` and wrap left, main and right in a `ShellFrame`; keep every `data-surface` attribute and aria-label (the Explorer e2e and `SurfacesUi.tsx` rely on them). Built: `apps/agent-harness-app/src/layout/{MainArea,ShellFrame,Shell}.tsx`.
- [x] D1.2 `features/layout/Layout.ts`: `LayoutDoc`, `PaneRef`, `DockTree`, `normalize`, `defaultLayout`, the named actions; pure, no React.
- [x] D1.3 Map the existing chat tabs onto it as a read model: an orchestrator chat is one group with `tasks`, `chat` (the Orchestrator) and the opened agent panes; a regular chat is one group of the open chats. `Tabs.ts`, `OpenChats.ts` and `useChatTabs.ts` become thin adapters over the model; the strips keep rendering exactly as today.
- [x] D1.4 Layout store with `useSyncExternalStore`, persisted per scope through `usePluginState('app', 'dock.<scope>')`; corrupt JSON or an unknown `v` falls back to the default; no new raw `localStorage` key; constants for key and kinds in one home.
- [x] D1.5 `Layout.test.ts` as tables: each action, each `normalize` rule (missing session, empty group, single child, bad sizes), restore round trip, corrupt input, and the chat-tab mapping equals the old tab order (Tasks before Orchestrator, non-closable ones stay).
- [x] D1.6 A ratchet check that layout code does not touch `localStorage`.
- Gate: all existing UI tests pass unchanged (`ChatTabsUi`, `SurfacesUi`, `AxeUi`, `SidebarUi`); `Layout.test.ts` green; a manual run shows no visual change. Rollback: revert the commit; nothing depends on it.

### D2 Dock library spike and adapter

- [~] D2.1 One-day spike on a scratch branch: dockview in the real Tauri window on Windows: renderer `always` keeps a chat draft, scroll and an iframe alive; drag to edge; `toJSON` and `fromJSON` round trip through the adapter; bundle size delta; React 19; theming to shadcn tokens; axe on the tab strip; keyboard behaviour with the free core only; popout (expect to leave it off). Exercised in the d2 stage: the `DockTree <-> dockview JSON` round trip (table test `tests/app/DockAdapter.test.ts`), the React 19 peer range, the theme CSS (`dock-theme.css`). NOT yet verified here, covered by the final e2e stage in the real Tauri window: renderer `always` keeping a draft, scroll and an iframe alive; drag to edge; axe on the tab strip; keyboard behaviour with the free core; popout; bundle numbers.
- [x] D2.2 Read the dockview licence page; list MIT against Enterprise features; record the outcome in this spec (Status line). See "D2 spike result".
- [x] D2.3 If it passes: add the dependency (update `tests/guards/dependencies-recorded.json`; the `NoNewDependency` guard), lazy-load it, write the adapter `DockTree <-> dockview JSON` with a table test (round trip; invalid input resets to the default and never throws).
- [ ] D2.4 If it fails: the same spike with flexlayout-react, else a small own tree limited to split, close and resize. Not needed: dockview was kept.

#### D2 spike result

- Library: `dockview-react` 8.11.1 (MIT), pinned in `apps/agent-harness-app/package.json` and recorded in `tests/guards/dependencies-recorded.json`.
- React 19: the peer range of 8.11.1 (`npm view dockview-react@8.11.1 peerDependencies`) is `react` and `react-dom` `^16.8.0 || ^17.0.0 || ^18.0.0 || ^19.0.0`, so React 19 is inside it. Not exercised in the real window yet.
- Licence page (https://dockview.dev/docs/overview/licence, read with a web fetch on 2026-12-11): it names two offerings, Dockview (MIT, open source) and Dockview Enterprise (commercial licence, free 30-day trial). The page does not label packages; its comparison table shows a feature without a check in the Dockview column as Enterprise only, and every other listed feature in both columns. The front page states no feature split and no prices.

| Feature (as listed on the licence page) | Dockview (MIT) | Enterprise |
|---|---|---|
| Advanced tab overflow (search, recent-first) | no | yes |
| Multi-row tabs | no | yes |
| Pinned tabs | no | yes |
| DnD compass | no | yes |
| Smart guides | no | yes |
| Auto-hide edge groups | no | yes |
| Dock to edge groups | no | yes |
| Layout history | no | yes |
| Spatial keyboard navigation | no | yes |
| Keyboard docking | no | yes |
| Everything else in the table (React and TypeScript support included) | yes | yes |

  The plan uses none of the Enterprise rows: directional focus, split, zoom and close stay our own shortcuts (section 5.5), and the adapter calls no Enterprise API. Whether the MIT package gates any of them in code, and any feature the page does not list, is unverified.
- Bundle size: not measured in this stage (the adapter subtask reported no raw or gzip numbers). The library is loaded through `React.lazy` (`DockHost.tsx`), so it is a separate chunk outside the start bundle; the numbers are to be taken from a vite build in the final stage (unverified).
- Popout: left off (no pop-out windows). Floating groups: off (`disableFloatingGroups: true`). Renderer: `defaultRenderer: "always"` (`DOCKVIEW_OPTIONS` in `DockviewAdapter.ts`).
- Loading: dockview is lazy-loaded and the dock host is not mounted anywhere until d3, behind `dock.enabled`.
- Gate: a written spike result with numbers; adapter tests green; bundle size increase recorded and accepted by the owner. Kill: two failed libraries means option C without drag docking.

### D3 Chat splits behind a flag

- [x] D3.1 `PaneHost` renders the `LayoutDoc` with the library; `dock.enabled` flag in `features/settings/Flags.ts`, default off; with it off, today's `ChatWorkspace` renders. (Built as the app option `dockEnabled`, Settings > Experimental.)
- [x] D3.2 Stop remounting on session change: drop `key={id}` for the workspace when the flag is on; the hash follows the focused chat pane (5.6); `sessionOfPath` and `matchRoute` consumers read the focused pane.
- [x] D3.3 Per-pane stream context (5.7): each chat pane owns its session, live turn, scroll, composer and approvals and keeps streaming while another pane has focus; a shared ref-counted per-session store (one subscription per session id); only a second pane on the same session is read-only. A table test and a `SplitUi` case prove two panes of two sessions stream at the same time (the demo backend streams two turns, each pane shows its own tokens, focus change does not pause the other).
- [x] D3.4 Focused-pane context: `BackButton` (Alt+Left), `focusComposer` (query inside the focused pane, `data-pane-id`) and the other window listeners act only for the focused pane; one central keymap module for dock commands.
- [x] D3.5 Palette commands: split right, split down, close pane, focus left, right, up, down, next, maximise (Esc restores); drag a sidebar row to a pane edge; open a sub-agent beside the lead from the "Started N subagents" row.
- [x] D3.6 Keep hidden chat panes mounted (`always`) so drafts and scroll survive; cap open panes (default 8) and suspend inactive chat subscriptions.
- [x] D3.7 Demo backend and web build: the dock works with chats only; terminal and browser kinds are hidden when no host support is advertised.
- [x] D3.8 Add the "split chat" case to `AxeUi.tsx`; new `SplitUi.tsx`: split creates two ChatViews with independent focus; the second pane on one session is read-only; the hash follows focus; close restores. Pure reducers carry the rest (happy-dom has no layout).
- [~] D3.9 WebView2 e2e `Dock.webview2.ts` (PENDING when no build; registered in `scripts/RunWebview2.ts` and `docs/WEBVIEW2_TESTS.md`): split, drag a tab to an edge, restart, layout restored. Written, not run: the spec runs in the final e2e stage (the live streaming check needs `AGH_E2E_MODEL`).
- Gate: flag off: full tests green and no change; flag on: new tests green and the e2e run once on the owner's machine. Rollback: flag off.

### D4a ConPTY spike (independent of layout; can start after D0)

- [x] D4a.1 In the compiled sidecar on this Windows build run `Bun.spawn({terminal})` with `pwsh`, `powershell`, `cmd` and Git Bash: echo round trip, resize, Ctrl-C, a `yes` flood, unicode, kill the tree, exit code, 50 open and close cycles without leaked processes.
- [x] D4a.2 Measure output throughput over the JSON WebSocket with base64 and acks while a feed subscription is live (is the feed starved?).
- [x] D4a.3 Check the real WebSocket Origin the app sends (Tauri build and dev). Read from the code, not observed (the desktop build is not run in the spike); a live check stays for the D4 e2e.
- [x] D4a.4 Check that a child spawned by the sidecar is gone when the app quits and when a swap stops the old engine (informs the later host decision). Run with a stand-in parent; the Tauri quit and the swap paths were read, not run.
- [x] D4a.5 If it fails, try node-pty in a compiled binary, then portable-pty in a Rust exe; write the result here.
- Gate: a written result per shell; the driver choice recorded. Kill: if no driver works on Windows, terminals stop here and D4 to D7 are dropped; D3 and D6 stand alone.

**Result (2026-12-11).** Script: `bun scripts/spikes/PtySpike.ts [--shell powershell|cmd|gitbash|pwsh|all] [--cycles 50] [--mode matrix|ws|lifetime]`. Machine: Windows 11 build 10.0.26300.10187 (past 24H2), Bun 1.4.5, interpreted (50 cycles) and compiled with `bun build --compile` (10 cycles). `pwsh` is not installed on this machine: not tested, not faked (the Windows PowerShell 5.1 row stands for the PowerShell family; re-run on a machine with pwsh 7). Nothing went stale in the final runs. All other processes of the spike were killed and checked with `tasklist`.

| Test | powershell 5.1 | cmd | Git Bash | Notes |
|---|---|---|---|---|
| echo round trip | pass | pass | pass | 20 to 560 ms, same compiled and interpreted |
| resize 120x30 to 90x25 | pass | pass | pass | seen by the shell (`$Host.UI.RawUI`, `mode con`, `stty size`) |
| Ctrl-C (`\x03`) on a running `Start-Sleep 30`, `ping -n 30`, `sleep 30` | FAIL | FAIL | pass (0.4 s) | not interrupted in PowerShell and cmd; the shell survives but the command keeps running; also fails as a win32-input Ctrl+Break record. node-pty interrupts both with `\x03` (0.35 s) |
| interrupt by killing the shell's children (`ping`), compiled run only | pass | pass | fail | the shell survives and prints a prompt; in Git Bash the child is a subshell, use `\x03` there |
| flood (about 10 MB, 200000 lines; Git Bash 19 MB) | pass 0.2 to 0.3 MB/s | pass 1.0 to 1.5 MB/s | pass 0.32 to 0.37 MB/s | PowerShell and bash are limited by the shell; cmd `type` shows the pty ceiling: about 80-byte chunks, 125k callbacks; max gap between callbacks 40 to 90 ms (bash 1 s), event-loop lag 2 to 64 ms |
| unicode (accents, CJK, emoji) | pass | pass after `chcp 65001` | pass | |
| kill tree (`taskkill /PID /T /F`) | pass | pass | pass | shell and grandchild gone; this is the rule |
| `terminal.close()` alone | shell and grandchild ended | same | same | on this build only; not proven for Windows 10 and 11 23H2 |
| `proc.kill()` alone | shell gone, grandchild survives | same | same | `proc.exited` did not resolve within 4 s |
| exit code (`exit 7`) | pass (7) | pass (7) | pass (7) | |
| open and close cycles with a grandchild each | 50 pass (105 s), compiled 10 pass | 50 pass (73 s), 10 pass | 50 pass (111 s), 10 pass | no leaked shell and no leaked grandchild (by pid and by a unique ping argument) |

Interpreted and compiled runs gave the same results. A `bun build --compile` binary runs `Bun.Terminal` (no extra files).

- **Throughput over the JSON WebSocket (D4a.2):** local Bun server and client, JSON text frames with base64, 48 KB frames, coalescing every 16 ms, a 256 KB ack window, and a second subscription sending a ping every 100 ms. From a real pty (cmd `type`, 9.9 MB): 1.2 to 1.3 MB/s delivered, the same as the pty alone; feed delay p95 1.4 ms and max 29 to 36 ms against idle p95 1.6 ms. From a synthetic source (149 MB in 8 s, back-pressured at 8 MB): 17.6 MB/s delivered, feed delay p95 6 ms and max 30 to 36 ms against idle p95 1.6 ms, backlog capped at 8.4 MB. The feed is not starved, and the pty, not the transport, is the bottleneck. Caveat: client and server share one process here (worst case for the event loop, but no WebView, no xterm.js rendering cost).
- **Origin (D4a.3), read from the code, not observed:** the client uses the page's own `WebSocket` (the SDK takes the global one, `apps/agent-harness-client-sdk/src/Rest.ts:28`), so the Origin is the page origin. `tauri.conf.json` sets no `useHttpsScheme`, so on Windows a build sends `http://tauri.localhost` (the app itself names it, `apps/agent-harness-app/src/native/Tauri.ts:95-96`, and `src-tauri/src/lib.rs:35` lists `http://tauri.localhost`, `tauri://localhost`, `http://localhost:1420`); dev (`devUrl`, `tauri.conf.json:8`) sends `http://localhost:1420`. The server has no Origin check on the upgrade today (`apps/agent-harness-api/src/Server.ts:105` upgrades any request; CORS is REST only, `Rest.ts:221`). D4 adds the check with exactly these origins (`tauri://localhost` is the macOS and Linux form, harmless to list) and reads the allowed list from the same `AGENT_HARNESS_CORS_ORIGINS` the shell already sets. A live check of the sent header stays for the D4 e2e.
- **Child lifetime (D4a.4), run with a stand-in parent (interpreted and compiled), Tauri side read:** a Bun parent spawned a cmd pty with a `ping` grandchild. Parent hard-killed (`taskkill /F`, no `/T`), parent exiting after its stdin closed, and parent killing the tree first: in all three the shell and the grandchild were gone 2.5 s later. On this build ConPTY ends the attached console processes when its owner dies, so pty children do not outlive the engine; the pane's "process ended" notice is the right model, not survival. Not covered: a grandchild that leaves the console (a GUI program, `start`), and builds before 24H2. A Windows Job Object with kill-on-close around the engine (or around each pty tree) is needed to make that guaranteed; the Tauri spawner already asks for one (`processGroup: true`, `src/sidecar/TauriSpawner.ts:32`, unverified: Tauri was not run), and the sidecar stops on stdin close (`apps/agent-harness-api/src/Serve.ts:226-230`) and on a graceful quit (`lib.rs` `quit-requested`, `Manager.ts` stop then kill) with no pty cleanup of its own. A swap stops the old engine through the same `Manager` path (read, not run).
- **Driver choice:** `Bun.Terminal` behind `PtyDriver`. The kill criterion (no driver works) is not met. node-pty (installed in a scratch folder outside the repo) works interpreted under Node and Bun and interrupts correctly, but fails inside a compiled binary as is (`Failed to load native module conpty.node`: the addon is not embedded; it would have to ship beside the exe with its loader patched), so it stays the second driver. portable-pty in a Rust exe was not built: `cargo` 1.100.1 exists here; it would need a helper in `externalBin`, a framed stdin/stdout protocol with resize and signals, signing and a SmartScreen pass, and is only worth it if the Ctrl-C gap or the ptys-die-with-the-engine behaviour matters to users.
- **What changes in D4:** (1) kill-tree-first rule: closing a terminal is `killTree(pid)` then `terminal.close()`, never `close` or `proc.kill()` alone. (2) `PtyDriver.interrupt()`: write `\x03`, and for PowerShell and cmd also kill the shell's child processes (not the shell) when the interrupt is not seen within about 1 s; an in-process cmdlet such as `Start-Sleep` has no child and cannot be interrupted until Bun fixes `\x03` (cause not found; a hypothesis is that Bun starts the shell with Ctrl-C ignored, unverified); say so in the pane help and re-test on each Bun upgrade. (3) JSON text frames with base64, coalescing, acks and `lagged` are enough: no binary frames or second socket for v1. (4) Engine stop closes every pty tree explicitly and the engine runs inside a kill-on-close Job Object (guarantee for grandchildren outside the console and for older builds). (5) Do not rely on the shells' prompt text: tests and the e2e use the marker technique of the spike (a command whose typed echo differs from its output). (7) App side built (d4): the pane sends Ctrl-C as `\x03` and leaves the interrupt fallback to the engine. (6) Re-run the spike once on Windows 10 and on Windows 11 23H2, and with pwsh 7 installed.


### D4 Terminal domain and pane

- [x] D4.1 Catalogue rows, `terminals:run` and `terminals:read` scopes (enforced for these), error codes and constants; `bun run protocol:generate`; update the registry counts and docs in the same commit. Built: `packages/protocol/src/methods/Terminals.ts`, `Scopes.ts` (`terminals:run`, `terminals:read`), `packages/core/src/ErrorCodes.ts`, `packages/core/src/Terminals.ts`; `tests/protocol/Terminals.test.ts`.
- [x] D4.2 `PtyDriver` interface, `BunPtyDriver`, a scripted `FakePtyDriver`; `TerminalRegistry` in the host (limits: 8 per session, 16 total; ring buffer; offsets; kill tree then close). Built: `packages/host/src/terminals/{PtyDriver,BunPtyDriver,FakePtyDriver,Registry,Ring}.ts`; `tests/host/TerminalRegistry.test.ts`.
- [x] D4.3 `resolveTerminalCwd` and the "target root" definition (5.8); shell detection and `terminals.shells`. Built: `packages/host/src/terminals/{Cwd,Shells}.ts`; `tests/host/TerminalsCwd.test.ts`.
- [x] D4.4 Methods `create`, `list`, `get`, `close`, `resize`, `input`, `attach`, `ack`, `watch`; host config gate `terminals.enabled`; the Origin check. Built: `packages/host/src/methods/Terminals.ts` and the API `Terminals.ts` with the Origin check; `tests/api/Terminals.test.ts`.
- [x] D4.5 App: `xterm` 6 with fit, webgl (DOM fallback) and search; the terminal pane kind with renderer `always`; refit on layout change, maximise and restore; reattach from the last offset; the "process ended, last screen kept" banner and respawn; kind hidden when the host does not advertise terminals. Built in `apps/agent-harness-app/src/features/terminal/`: lazy `Xterm.ts` (fit, search, WebGL capped at 6 live contexts with DOM fallback, `windowsPty` conpty on Windows), `TerminalStream.ts` (JSON+base64, offset reattach, ack every 5000 chars, a gap clears the screen, `terminal_not_found` means gone), the pane saves only `{terminalId, cwd, title}`, a pane removed from the layout calls `terminals.close`, palette commands "New terminal" and "New terminal here" (no sidebar button yet), kind hidden unless `meta.info` `features.terminals`.
- [x] D4.6 Terminal key capture rules, the escape set and the focus ring. Built: `TerminalKeys.ts` (pure `routeKey`, table-tested): the terminal gets every key; the escape set is the Ctrl+Alt chords of `DOCK_KEYMAP` and Escape twice within 500 ms; search is Ctrl+Shift+F (Ctrl+F is readline's).
- [x] D4.7 Tests: cwd table (explicit, session, project, default, outside granted roots refused); ring buffer replay and gap; flow control with the fake driver (pause, resume, stall timer); limits; scope and config gate (`forbidden_scope`, `terminals_not_configured`); shell resolution as a pure table for win32 and posix; one real-pty smoke (`skipIf` only where the OS has no pty, never commented out); conformance cases; one Ui test (the pane attaches with the chat's session id, close calls `terminals.close`). Built: `tests/host/{TerminalRegistry,TerminalsCwd,TerminalsPty}.test.ts` (the pty smoke uses `skipIf`), `tests/api/Terminals.test.ts` (`forbidden_scope`, `terminals_not_configured`), `tests/conformance/Cases.ts`, `tests/app/TerminalPane.test.tsx`.
- [~] D4.8 `Terminal.webview2.ts`: open, type a command, see output, cwd is the chat folder, split a chat beside it, restart, respawn banner. Written, not run (the e2e stage runs it): the screen is read through the pane's `aghText` hook because it is a canvas; ptys end with the engine, so after the restart the check is the banner and Respawn, not a kept screen (the last screen is kept only while the app stays open).
- [x] D4.9 Docs: `docs/PROTOCOL.md`, `API_SERVER.md`, `APP.md`, `PLUGINS.md` (terminal access), CHANGELOG; protected paths in the self-edit policy. Built: terminals are described in `docs/PROTOCOL.md`, `API_SERVER.md`, `APP.md`, `PLUGINS.md`, `HOST.md` and `CHANGELOG.md`; the protected paths are in `docs/SELF_EDIT.md` (`packages/host/src/terminals/`, `methods/Terminals.ts`, the API `Terminals.ts`, `Origin.ts`, `Scopes.ts`).
- Gate: all tests green on Windows; no orphan shell processes after close and after sidecar stop; the D4a result honoured. Rollback: `terminals.enabled` false hides the kind.

### D5 Attention and keyboard model

- [x] D5.1 State dot on every sidebar row and pane header; global blocked count in the window title and taskbar; a "Needs you" list; "jump to next blocked".
- [x] D5.2 OS notification once per new ask with a click that focuses the pane (no duplicate); coalesced ("N agents need you"); only when the window is unfocused or the session is not the focused pane; sound off by default.
- [x] D5.3 `mark_seen` only on pane focus plus window focus.
- [x] D5.4 Rebindable shortcuts for dock commands; a collision matrix test (Ctrl+B, Ctrl+K, Alt+Left, Ctrl+W, terminal focused).
- Tests: table tests on the attention rules; the keymap collision table. Gate: tests green; the notification-denied path (Focus Assist) is checked on Windows.

### D6 Browser pane (iframe)

- [x] D6.1 Shared allowlist module used by the pane and `candidate_view` (`LOCAL_HOSTS`), table-tested.
- [x] D6.2 `frame-src http://127.0.0.1:* http://localhost:*` in `csp` and `devCsp`; update `tests/app/Csp.test.ts`.
- [x] D6.3 `BrowserPane`: address bar (normalisation), reload, own history stack (labelled limited), Open externally via the opener, blocked-frame notice by timeout, sandbox attributes; `{kind: browser, url}` in the layout; renderer `always`.
- [x] D6.4 Offer detected local dev-server ports and the candidate preview URL as quick links.
- [x] D6.5 Test rows: allowlist table (accepted, rejected schemes and hosts), address normalisation, one Ui mount test, `Browser.webview2.ts` (own preview loads; an external URL shows the notice).
- Gate: tests green; the CSP diff reviewed by the owner (protected path). Rollback: remove `frame-src`.

### D7 Agent terminal tools

- [x] D7.1 `terminal_open`, `terminal_list`, `terminal_read`, `terminal_send`, `terminal_wait` in the tool registry; access class like `process_start`; `terminal_send` through the command rules; ownership and the `shared` flag.
- [x] D7.2 The headless screen read (rendered screen) for TUIs; the stream read with a line cursor.
- [x] D7.3 A chat feed event with a link that focuses the pane. Built as the result card of `terminal_open` (JSON `{id, title, cwd, status, shell}`) with a "Show terminal" link; it is not a new `AiAgentEventKind`.
- [x] D7.4 Optional: OSC 633 marks and `terminal_run`. Built (branch step/dk, commit "Add OSC 633 command marks and the terminal_run tool"): `packages/host/src/terminals/Marks.ts` (scanner and command tracker), opt-in shell integration in `Shells.ts` (bash and Git Bash; PowerShell 7 and Windows PowerShell; cmd, fish, sh, zsh and WSL answer `marks: false`), `Registry.runCommand`, the agent tool `terminal_run(id, command, timeout_seconds)` answering `{reason, exit_code, output, truncated, marks, status, waited_ms}` (docs/PLUGINS.md). Tests: `tests/host/TerminalMarks.test.ts`, `tests/agent/TerminalTools.test.ts`. Not run: a live golden for `terminal_run` (pending gate); the tool description is not a row of `tests/guards/evidence-gate.json`, so the evidence gate does not apply.
- Tests: ownership table, command rules applied to typed text, read cursor, one golden on Haiku (the agent opens a terminal, runs a command, reads the result). Gate: tests green; the golden is the owner's live gate.

### D8 Plugin panes

- [x] D8.1 `app.pane` slot, `UI_CONTRACT` 7 (add-only), mirror regenerated, `UiMirror` test; `api.pane` for modules; size-capped state; the crash counter covers pane entries; a placeholder for an uninstalled plugin.
- [x] D8.2 Docs `UI_PLUGINS.md`, `UI_SLOTS.md`.
- [x] D8.3 Replaceable panes (owner request, 2026-12-12; branch feature/replaceable-panes): an `app.pane` entry may declare `replaces` (`chat`, `terminal`, `browser`, `tasks`; a closed list `UI_REPLACEABLE_PANES`), `UI_CONTRACT` 8 (add-only). The pane registry draws the plugin for new panes and for panes restored from a saved layout (the layout keeps the kind id and the pane state, so turning the plugin off, safe mode or three crashes bring the built-in back with the same session, terminal id and address); a crash falls back to the built-in at once; several plugins for one kind: the first by `order` then id wins, the others are listed as ignored in Extensions; the plugin gets the pane's context through `api.pane` (`kind`, `sessionId`, `terminalId`, `url`, `setUrl`) and a replaced chat pane keeps its feed open. Tests: `tests/app/PaneReplacements.test.ts`, the "replaces a built-in pane" cases of `tests/app/SplitUi.tsx`, the `replaces` rows of `tests/protocol/UiEntry.test.ts`; the WebView2 spec `tests/e2e/PanesReplace.webview2.ts`. Docs: docs/UI_PLUGINS.md, docs/specs/UI_SLOTS.md, docs/APP.md.
- Gate: protocol and mirror tests green; one fixture plugin pane in a Ui test.

### D9 Server layouts (only if a second client needs it)

- [ ] D9.1 `layouts.get/put/list/delete/watch`, table `ui_layouts`, `expected_revision`, validation (kind, depth 8, 64 panes, duplicate ids, state size).
- [ ] D9.2 Migrate the local store behind the same interface; local fallback when offline.
- Gate: conformance and conflict tests green; the migration keeps an existing local layout.

### D10 and D11 Child webview and agent-driven browser (optional, separate specs)

- [ ] D10.1 Spike: a Tauri `unstable` child webview in `browser.rs`, rect sync, hidden during drags and menus, per-profile `data_directory`, `on_navigation` allowlist, `on_new_window` and `on_download` denied; async commands only.
- [ ] D11.1 Spike: `--remote-debugging-port` with child webviews and separate data directories; target filtering; agent tools (`browser_pane_snapshot`, `browser_pane_navigate`) with the expected-URL check; port off by default.
- Gate: its own spec and the owner's approval of the security note in section 7.

### D12 Retire the old strips, docs, flip the flag

- [x] D12.1 Make `dock.enabled` default on after one release of use; delete `ChatStrip`, the `OrchestratorWorkspace` strip, their adapters and their tests (never skipped or commented out). Built: the default is on (the owner decided to flip it with the swarm, not after a release of use) and `ChatStrip`, `ChatTabButton`, `OpenChats.ts` and their tests are deleted. Built: the orchestrator strip is gone from the dock path (Tasks and the opened agents are panes); no `ChatStrip`, `OrchestratorWorkspace` or strip reference remains in `apps/agent-harness-app/src` or `tests/app`. With the option off the single chat page keeps `ChatWorkspace`.
- [x] D12.2 Move the how-it-works text into `docs/APP.md` and `docs/WEBVIEW2_TESTS.md`; set this spec's Status to what was built.
- [x] D12.3 Add a `docs/` page if the user guide outgrows `APP.md`; update `docs/README.md`. None was needed: the dock text stays in `APP.md`, "Layout model", and the index is unchanged.
- Gate: `bun run docs:check`, `bun run test:guards` and one full `bun test` green (not run by the swarm subtasks; the final stage runs them).

### D13 Tree presets and pane operations (owner request, 2026-12-12)

The layout stays a tree of splits (`DockTree` in `Layout.ts`, as in tmux, Zellij and i3). D13 adds what those tools have on top of the tree: one-step arrangements and pane moves, all pure functions over the doc, with the dockview adapter unchanged (it already redraws any valid tree). No fixed grid, no second saved format: a preset only rebuilds the tree, so the saved layout is the same document as today.

Rules shared by every operation: the 8 chat pane cap, tabs and pane ids are kept (a preset arranges the groups, it never opens, closes or loses a pane or its state), the result goes through `normalize`, the focused pane stays focused, and an operation that would change nothing returns the same doc (no write). Terminals, browsers, Tasks and plugin panes are arranged like chat panes.

- [x] D13.1 **Presets** (built: `Presets.ts` pure and table-tested with `LayoutPreset`, `PRESET_ORDER`, `applyPreset`, `nextPreset`, `describePreset`, `MAIN_SHARE`; the palette commands, the "Layout" submenu of the "+" menu and the chord Ctrl+Alt+L for next preset, collision-checked in `Keymap.test.ts`, through the one table `LayoutCommands.ts`; the real-window geometry is `DockPresets.webview2.ts`, written, not run): `even-horizontal` (all groups side by side, equal), `even-vertical` (stacked, equal), `main-vertical` (the focused group big on the left, the rest stacked on the right; main share 60 %), `main-horizontal` (the focused group big on top, the rest in a row below), `tiled` (near-square grid built as a tree: rows of columns, sizes equal; N groups give ceil(sqrt N) columns). Each preset takes the groups in their current reading order (left to right, top to bottom) so repeating a preset is stable. Commands in the palette (`Layout: even horizontal` ...), a "Layout" submenu in the dock header "+" menu, a keymap chord for "next preset" (cycles; collision-checked in `Keymap.test.ts`).
- [x] D13.2 **Equalise and resize** (built: `equalize` with `EqualizeScope`, `resizeFocused` (a negative step shrinks), `MIN_SHARE`, `RESIZE_STEP`, pure; the palette commands `Layout: equalise panes` and `Pane: grow/shrink left/right/up/down`, chords Ctrl+Alt+E and Ctrl+Alt+Shift+H/J/K/L for equalise and grow): `equalize` (all sizes of the focused split, or the whole tree) and `resizeFocused(direction, step)` (keyboard resize, 5 % steps, minimum size kept); palette commands and chords.
- [x] D13.3 **Pane moves** (built: the pure functions in `features/layout/PaneMoves.ts` with `tests/app/PaneMoves.test.ts`, and the palette commands, the "+" submenu entries Rotate and Flip split, and the chords Ctrl+Alt+O (rotate) and Ctrl+Alt+Shift+Arrow (swap); break out, join and flip are palette-only by default): `swapPanes` (swap the focused group with the neighbour in a direction), `rotateGroups` (cycle the groups through the slots of the current tree, tmux `rotate-window`), `movePaneToNewGroup` (break a tab out into its own split, tmux `break-pane`), `joinPane` (join a pane into the neighbour group as a tab, tmux `join-pane`), `flipSplit` (toggle the direction of the focused split). Keyboard and palette; drag and drop stays the library's.
- [x] D13.4 (built: a layout command leaves maximise first, `commitLayout` in `useDockKeys.ts`; `SavedLayouts.ts`, `SavedLayoutsStore.ts`, `SaveLayoutDialog.tsx`, the palette commands `Layout: save as ...`, `apply <name>`, `delete <name>`, at most 12 names, tests in `SavedLayouts.test.ts` and `SplitUi.tsx`; the restart is in `DockPresets.webview2.ts`, written, not run) **Maximise and zoom** keep working with presets (maximised state is local UI state, a preset exits it); **named saved layouts**: "Save layout as ..." and "Apply layout" keep a tree of group shapes only (no pane contents) per project and global in `usePluginState`, so a person can recall "review: 2 chats + terminal". Applying maps the current panes onto the saved shape in reading order and keeps extra panes as tabs of the last group.
- [x] D13.5 **Agent and plugin reach** (built: `PanePlacement` in `packages/protocol/src/PanePlacement.ts` with the wire values `beside`, `below`, `tab`, `new_group` (snake_case, so `new_group`, not `new-group`); `placePane` and `placePluginPane` in `Placement.ts`; `terminal_open` takes `placement` and echoes it in its result, the Show terminal card places the pane with it, the host `terminals.create` is unchanged because the app opens panes; `api.pane.open({ entry, placement? })` for a plugin's own entries, add-only inside contract 8, no bump; `SlotLabels.ts`; no palette command or key uses placement yet): the agent tool `terminal_open` and the `app.pane` api accept an optional `placement` (`beside` | `below` | `tab` | `new_group`) instead of always the focused group; derived slot labels (`tl tc tr ml c mr bl bc br`) are computed from the group rectangles for plugins and keyboard neighbour choice and are never saved.
- Tests: `tests/app/Presets.test.ts` (table per preset and per group count 1 to 8: shape, sizes sum to 1, every pane kept, order stable, focus kept, idempotent), `tests/app/PaneMoves.test.ts` (table per operation incl. refusals), `DockAdapter.test.ts` round trip of every preset, `Keymap.test.ts` collisions, a Ui test per command surface (palette, "+" menu submenu, chord), an axe test of the Layout submenu.
- WebView2 proof (`tests/e2e/Dock.webview2.ts` plus a small `DockPresets.webview2.ts`): with 4 panes each preset gives the expected geometry (bounding boxes compared: equal columns, main share, tiled 2x2), rotate and swap change the order, break-out and join change the group count, a saved layout survives a restart and applies, and no pane lost its session or stream through any operation.
- Built for D13.1 to D13.4 (2026-12-12, branch feature/dock-presets): the Ui cases of `SplitUi.tsx` and the axe cases; the WebView2 spec was written and not run. D13.5 is not part of this branch.
- Docs: `docs/APP.md` ("Layout model": presets and moves), the keyboard table, `docs/WEBVIEW2_TESTS.md`; this spec's Status.

## 10. Risks

| Risk | Handling |
|---|---|
| Bun ConPTY in a compiled sidecar | Verified by D4a on Windows 11 build 26300 (all shells but Ctrl-C); driver stays behind `PtyDriver`; Ctrl-C needs the `interrupt` fallback; re-run the spike on Windows 10 and 11 23H2 before relying on close-kills-child |
| Ptys die with the sidecar | Stated in the pane; restore cwd and last screen; a separate host only if demanded |
| A terminal is remote code execution over the API | Enforced scope, config gate, loopback, exact Origin check, size, rate and count limits, an audit event |
| Base64 JSON on the shared socket starves feed and approvals | Measured in D4a: not starved (feed p95 6 ms, max 35 ms under a 17.6 MB/s flood); keep coalescing, acks and `lagged`; binary frames or a second socket stay a later option |
| dockview Enterprise gating, version churn, bundle size, popout under WebView2 | Spike D2, own shortcuts, neutral model, popout off |
| Hidden panels unmount and lose draft, scroll, xterm buffer | Renderer `always`; host-side ring; the existing "keep mounted" rule |
| Route and layout desync | 5.6; every `sessionOfPath` consumer reads the focused pane; tests |
| Duplicate subscriptions and drafts for one session | Shared store; read-only second pane (5.7) |
| Many mounted chats and terminals cost CPU and memory | Pane cap 8, WebGL cap about 6, suspend inactive subscriptions; measure |
| Iframe CSP widens the app policy; cookies shared across localhost ports | Loopback only; sidecar on `127.0.0.1`; protected path |
| The CDP port exposes the main webview | Off by default, D11 only, own review |
| Stale layout with deleted sessions, corrupt JSON | `normalize` and fallback; versioned envelope |
| The storage seam moves (APP_STATE_PLAN) | Only the `usePluginState` seam is used |
| happy-dom has no layout | Pure reducers carry the tests; few WebView2 e2e specs, run one at a time |
| Baseline red, G20 stall open | D0 gate |
| Self-edit swap and layout schema skew | `v` field; unknown versions fall back; terminal and layout paths are protected; `host.drain` notice |
| Persisted scrollback leaks secrets | Memory ring in v1; a short tail on close for user terminals only |
| Unverified peer facts (Orca schema, Wave browser, Superset licence, dockview licence) | Verify before copying; recorded as unverified here |

## 11. Open decisions for the owner

Each has the recommended default; the plan proceeds with the default unless the owner changes it.

1. **Terminal lifetime for v1.** Default: ptys live in the engine sidecar behind `PtyDriver` and end on swap or quit; the pane says "process ended" and respawns. Alternative: a separate pty host now (more work, unproven on Windows).
2. **Layout scope and store.** Default: one document per project root plus one global, local through `usePluginState`, our own versioned tree. Alternative: per chat, or the server `layouts` domain from the start.
3. **Dock library.** Default: dockview (MIT core only) after the D2 spike, with our own shortcuts. Fallback flexlayout-react, then a small own tree.
4. **Browser v1.** Default: iframe on loopback; external sites open in the system browser; child webview and CDP port deferred and off. Alternative: arbitrary sites in v1 (needs D10).
5. **Same session in two panes.** Default: allowed, shared store and draft, second composer disabled. Alternative: one pane per session, focus-jump.
6. **Terminal authority.** Default: enforced `terminals:run` plus `terminals.enabled` (desktop loopback only); the person's own terminal needs no approval; agent-opened terminals are asked each call; `terminal_send` under command rules; agents cannot write into a user terminal unless shared.
7. **"Target root".** Default: first workspace folder, else the workspaces base, in one function with a table test. Alternative: a new setting.
8. **Right sidebar.** Default: stays an app-level column. Alternative: a dock edge.
9. **Sub-agents opened from a row.** Default: a tab in the lead's group; a split with a modifier or "open beside".
10. **Plugin panes.** Default: after terminals and the browser (D8). Alternative: first.
11. **Sequencing.** Default: D0, D1, D2, D3, with D4a in parallel from D0; then D4, D5, D6, then D7, D8; D9 to D11 only on demand.
12. **Notifications.** Default: global settings, sound off, "Needs you" spans all projects.
