# WebView2 tests: the UI plugin proofs

## Which build, which route

There are two ways to drive the real desktop app. Only one of them works on a normal build of this tree.

- **CDP attach (blocked).** The harness in `tests/e2e/support/Desktop.ts` starts the exe with `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<port>` and attaches Playwright. The shell refuses this in every normal start: release, debug and `tauri dev` alike (`src-tauri/src/lib.rs` exits with code 2 and "Managed desktop browser environment refused"; `browser/automation_profile.rs` lists the `WEBVIEW2_*` names and the Edge WebView2 policy keys it refuses). This is by design and no bypass may be added. So the CDP specs (Composer, Pomodoro, Explorer, PanesReplace, Changes, SubAgentRow, Loop, Dock*, Browser, Terminal*) **cannot attach to any normal build of this tree: they are written but blocked**. `startDesktop` now fails fast: when the app exits before the CDP endpoint answers, it throws an error that says so. The only CDP-capable shell is the reviewed native fixture of the managed-desktop acceptance harness (`native_fixture.rs`, debug builds on Windows only, started with a private install record). It is not a test rig and nothing here uses it. The G51 check (`scripts/golden/DesktopCheck.ts`) also sets the variable, and the shell refuses it for the same reason.
- **UI Automation (supported).** Build the managed app with `bun run app:desktop:aws:build` (it sets `AGENT_HARNESS_MODEL_PROFILE=pc-aws-sso` and `AGENT_HARNESS_DEV_AWS_PROFILE=root-dev`, the same as `agha:build:windows:local` with those two variables; without them the Claude models are missing and the runner stops with a message) (a debug `--no-bundle` build; the exe is `apps/agent-harness-app/src-tauri/target/debug/agent-harness-app.exe`, found by `managedDesktopExe()`). Then run `bun scripts/RunWebview2.ts PluginData` or `bun run test:webview2 PluginData`. The person logs in to AWS (`root-dev`) beforehand: the run never logs in. The spec types and clicks through UI Automation (`scripts/browser-live/Drive.ps1`, as `scripts/BrowserLive.ts` does) and reads its results from the app's SQLite file, opened read only. The managed app keeps its engine address and token private, so the spec has no REST, SDK or CDP access. `scripts/RunWebview2.ts` lists these specs in `UIA_SPECS` and gates each one on the managed build only; every other spec keeps the `desktopExe()` gate.

### One-command owned composer flow (implementation pending execution)

From the parent workspace W, after a reviewed source-stamped isolated build:

```bash
bun --no-install --no-env-file scripts/LaunchHarnessWindows.ts --composer --live --model='<provider>:<offering>' --effort=Low --active-data='<absolute active desktop data path>'
```

This explicit live mode validates the successful W/H receipt and runtime closure,
creates fresh roaming/local/temp/data directories and launches the verified normal
provider-enabled outer. Only its standard provider resolution is enabled; the
runner never reads, prints or copies credential values. Existing normal/offline
modes retain their original environment and behavior. Missing provider/model
configuration fails; no alternate provider, model substitution or settings edit
is attempted. No manual clicks, screenshots, pixels, AI control choice or CDP.

The existing gated kill-on-close job owns the app, engine, WebView2, composer spec
and observer. Native app/browser birth and HWND attestations are checked against
retained handles and job membership. The observer starts when those identities
are available and continuously probes only that HWND at 100ms intervals while
startup, UI actions and database waits run. An owned native-ready receipt gates
all navigation and composer actions; observer startup alone never permits Send. It fails on named application/conversation/
send errors and conservatively on any visible Sonner notification. Driver target
checks repeat the same probe before actions. No raw UI tree or error text enters
the owner's categorical log. Every strict driver target check requests a fresh
observation over this run's named pipe, binding its nonce and app/browser/HWND
identity to the retained observer PID and birth. The final Send grant is checked
again immediately at invocation and expires after one second including all final
UI reads. Missing/denied/stale/mismatched replies refuse the action. The parent
watchdog stops only its own observer on failure or three seconds without a pulse,
revoking pending driver authorization even while a driver call is awaited.

The flow selects a new unpersisted draft, exact model and effort, enters a nonce
prompt and sends once. It requires both persisted assistant evidence and the exact
visible reply. Finally it requests Application menu / Quit Agent Harness and
requires zero exit status plus an empty owned job. Forced cleanup, stale identity,
error observations, missing/reordered stages or source/receipt drift fail. Native
startup is bounded at 45s, the flow at nine minutes and the outer owner at ten
minutes, with progress every ten seconds. Logs/profile are retained. The parent workspace
`W/scripts/CheckHarnessWindowsComposer.md` describes the ownership and receipt
contract. Astra owns builds and execution. Focused inert regression sources in
`tests/e2e/support/ComposerSafety.test.ts` and `ComposerAuthorityRegression.ps1`
cover cleanup ownership, failed Quit, observer failure during pending work, stale
grants, replayed nonce and mismatched run/target/PID/birth. They have not been run.

### Native composer on a distinct compiled test app (unrun)

`ComposerNative.webview2.ts` extends the existing UIA route. AWS checks apply only
to PluginData. Keep the normal provider-enabled launch, harnesses and catalogue;
the test changes only ordinary UI composer choices and requests scoped graceful
Quit in its finally path only for a verified owned launch. A raw owned-flow flag
is insufficient: the named launch job must contain this automation process, app
and browser, and the launcher PID/birth must still match. The Quit driver repeats
that proof before touching the menu. Attached apps, including busy apps refused
before selection, remain open; only this run's observer stops. It never launches
or force-stops an app, handles credentials, changes permissions/configuration, or uses CDP/APIs.

The launch owner must retain these nonsecret inputs from the **new compiled test
app**, not discover the currently focused desktop:

- `AGH_UIA_EXE` and `AGH_UIA_EXE_SHA256`: actual app executable path and SHA-256
  from the successful build inventory.
- `AGH_UIA_PID` and `AGH_UIA_STARTED_AT`: actual app PID and UTC FILETIME birth
  retained by the existing normal launch owner, not a short-lived outer PID.
- `AGH_UIA_DATA`: the distinct data root explicitly supplied to that normal
  launch as `AGENT_HARNESS_DATA_DIR`, and `AGH_UIA_ACTIVE_DATA`: the existing
  active desktop's data root for exclusion. The roots may not overlap.
- `AGH_UIA_LAUNCH_LOG`: bounded retained native startup log containing exactly
  one normal `MANAGED_MAIN_PROFILE` attestation. This normal compiled-app record
  binds the expected app PID/birth, HWND, browser PID/birth and `data/webview`.
  Windows extended-length path prefixes (`\?\`) are normalized for comparison.

The owned single-command launcher additionally supplies `AGH_UIA_OWNED_FLOW=1`,
`AGH_UIA_OWNED_JOB`, `AGH_UIA_LAUNCH_OWNER` and `AGH_UIA_LAUNCH_OWNER_BIRTH`.
These are evidence pointers, not sufficient authorization by themselves. Actual
named-job membership and process births are verified before ownership is accepted
and again before Quit. Attach operators leave these fields unset; no automatic
Quit is performed for an attached app.

No Isolated desktop profile / NORMAL_DESKTOP_STARTED / offline-only marker or
cache/build-directory layout is required. The executable digest is checked
against the independently supplied build inventory; live PID/path/birth, browser
birth and HWND are checked for every UI operation. Active/default data roots,
redirected/shared database files and unrelated main-view profiles are refused.
The existing launch owner must capture stderr containing the attestation; if
that record is missing, report that missing evidence rather than fabricate it.
Only normal configured credential references remain with the app; no secret
values belong in these inputs or the test's output.

With those retained inputs set, this PowerShell invocation requests the exact
ordinary OpenRouter offering and Low effort (the implementation is generic):

```powershell
$env:AGH_E2E_MODEL = 'openrouter:deepseek/deepseek-v4.1-flash'
$env:AGH_UIA_EFFORT = 'Low'
$env:AGH_UIA_COMPOSER_LIVE = '1'
bun scripts/RunWebview2.ts ComposerNative --require-build
```

Attach runs start on a test-window surface with no Message editor; any existing
composer, even an empty chat or draft, is refused. The owned fresh-profile command
may leave its untouched, positively identified landing draft through the Home
link before opening New session; it first requires zero persisted sessions and
turns. It never leaves an existing persisted chat or a nonempty draft. **New session** must be a unique,
enabled Button or Hyperlink. InvokePattern performs RailNewSession's ordinary
primary Link action. When only ExpandCollapsePattern is exposed, the helper
accepts either its directly opened, verified fresh New session composer (as in the
retained native observation) or a scoped menu with a unique enabled **Assistant**
MenuItem. It never waits for a menu when the new composer is already present.
Nested Groups named New session are resolved through the unique visible editor's
nearest matching named ancestor; sibling/duplicate editors remain a refusal.
This name comes from `agentDisplayName(DEFAULT_PROJECT_AGENT)` (`assistant`),
matching `Host.createSession`'s normal default and AgentSessionMenuItems' label.
The source distinguishes the unpersisted `NewSessionScreen` draft (which creates
its session ID on first Send) from `useOpenSession` (which creates a persisted
chat before typing). Strict mode accepts only the former: the unique editor's
nearest New session group plus its enabled Chat mode button pressed On positively
identify the unpersisted single-agent draft. Its surface and editor runtime IDs
are retained in one `COMPOSER_DRAFT` receipt and supplied to the Send process.
Both must still match before typing and before Send. A persisted Chat panel is
refused even if empty or created during this run: UIA exposes no session ID to
bind it to SQLite. An absent, disabled or duplicate Assistant menu item also fails
closed; Council and other agents are never substituted. A menu-created persisted
chat therefore stops before typing. The later turn must belong to a new session
and use the internal agha harness, chat type and no parent.
Choose model uses Expand/Collapse where exposed, with its search surface verified
after each transition. Harness/provider chips use TogglePattern when exposed and
confirm the pressed state. Send remains a single InvokePattern operation. The test refuses an existing nonempty editor,
active turn, Council mode or Files to attach group before navigating. It verifies
one exclusive fresh composer surface with no transcript, selects **agha** then **All** (including their
pressed states), searches the exact qualified address, and reopens the picker
to prove that its exact qualified option is selected. The option must expose the
complete address through its Name inside the Models group, plus InvokePattern
and TogglePattern.On from the button's public aria-pressed state. A ScrollItem ListItem wrapper
or an unrelated Token limits/favorites child button is not the model action.
No speculative mapping from ItemStatus or LabeledBy to aria-current/describedby
is used. Substring
search results, a friendly model name, and the empty trigger HelpText are never
selection proof. Reasoning uses the slider's supported ValuePattern label together
with RangeValue's integer index and bounds; Low is confirmed as text, not assumed
from index 1. Picker/harness readiness and pressed states have bounded 20-second
waits; selection must match on two consecutive readings. Missing or ambiguous
identity/selection properties cause refusal before Send.
Normal configured models/providers stay available; a missing offering requires
ordinary Settings setup by its owner, not a provider-specific test path.

Before Send's first editor write, the spec checks that selection started no turn
and left the persisted session ID set unchanged. An unrelated newly created
session is never a substitute for the retained UI draft identity. The driver
then revalidates the same draft before setting the exact prompt. Send readiness
is bounded; every wait is followed by fresh checks. Immediately before its single
InvokePattern operation, the driver re-reads target/window identity, the same
surface/editor IDs, unpersisted Chat mode, hazards, exact intended text, qualified
selected model and displayed effort. Send must be the one visible enabled button
inside that surface and keep the same runtime ID across the final checks. There
is no window-wide Send lookup or wait after the final verification. The picker
stays expanded through the final supported-property reads; if that prevents safe
access to the bound Send, the driver refuses. A fresh persisted session/turn must complete as
FinalAnswer with the exact model, reasoning labels and effective snapshot effort,
no tool calls, the correlated user prompt and exact assistant response. The
expected response is a concatenation not present in the prompt. The exact prompt
is independently verified in SQLite; it may be offscreen or split across UIA text
nodes without causing failure. Only the exact nonce answer must appear uniquely
inside the verified Chat panel after that persisted assistant proof. A bounded
20-second wait requires two consecutive readings in the same panel. SQLite is read-only, following
BrowserLive's proof pattern. "No messages yet. Say something below." is never
accepted as pre-send freshness proof. Missing draft identity, a recreated editor,
a replaced surface or a persisted Chat panel fails before typing or Send.

The installed managed UIA client exposes no AriaRole, AriaProperties, DescribedBy
or FullDescription property; AutomationProperty.LookupById for 30101, 30102, 30105
and 30159 also returns null. This does not establish that the OS native UIA API
lacks these properties; no native COM adapter has been implemented or verified. The driver therefore uses supported ControlType/Name and scoped
transcript correlation, without guessing an article property or using private UIA
APIs. Native evidence confirms Message Value, picker ExpandCollapse and slider
RangeValue/Value (`1`, `Low`); it also confirms empty trigger HelpText. The exact
qualified action now names the exact address and exposes aria-pressed. Its
InvokePattern and TogglePattern exposure still need native validation of the new
build. If absent, the strict driver refuses before Send; no weaker
search-only or friendly-name substitution is used. The UI has no separately
labelled assistant region: the new-session/panel scope, independently verified
prompt, answer absent from that prompt, and persisted assistant-role proof jointly
identify new assistant output. Strict mode has no foreground, mouse or SendKeys
fallback. Launches older than ten minutes are refused. Timeouts fail without a
retry. The spec requests scoped Quit after failure only for the verified owned
launch; an attached or unverified app is never automatically closed. The owned supervisor
contains only its descendants; forced cleanup fails the run. No runtime acceptance
is claimed by this source change.

Operator prerequisites: the normal compiled profile must expose an enabled default
**Assistant** catalogue entry (with its required `agha` skill/tools available),
the exact requested provider-qualified offering, and the requested effort. Use
ordinary Settings to configure any missing provider/reference or offering before
running; this test never provisions them or changes permissions. Retain the fresh
launch identity and native JSON attestation as described above; older/exited
process evidence cannot authorize a UI operation.

A project is not inherently required: `useCreateSession` may omit project and
`Host.createSession` refreshes its global chat bindings in that case. If the chosen
profile/workflow needs a project, prepare one manually through **Projects > New
project > Name > Create project**. **First repo (optional)** may link a separately
authorized folder, or **Add existing folder > Project folder > Add as a project**
may link one directly. Leave it empty for this simple response proof when possible;
no repo is required by NewProjectForm. If New project is disabled with "This engine
keeps no projects", the launch owner must provide its normal project store first.
Return to the global **Chats** rail before this test (project-scoped "New
orchestrator session" is deliberately not selected). No project setup is automated.

### `bun run app:desktop:build` fails with a missing resource file

Resource lists live in the platform configs because Tauri merges resource maps rather than replacing them. `tauri.linux.conf.json` and `tauri.macos.conf.json` list `resources/{plugins.yaml,model_labs.yaml,model_providers.yaml,system_prompt.md}` and the speech-engine directory in `bundle.resources`. The four files are gitignored copies of `config/`, written by `apps/agent-harness-app/scripts/PrepareSidecar.ts` (`bun run app:sidecar`). On Windows that script delegates to `PrepareManagedDesktop.ts` and exits before the copy step. `tauri.windows.conf.json` lists only `resources/managed/active/`, copied to `managed/` in the output; the shared config has no resource map to merge into it. Run `bun run agha:prepare:windows:local` (or `agha:build:windows:local`, which builds the managed app) first; a plain `tauri build` on Windows without it has nothing to bundle.

The proofs of [specs/UI_PLUGINS_PLAN.md](specs/UI_PLUGINS_PLAN.md) section 8.0 were written for the CDP route and are blocked today (see above). They run against the real desktop app (Tauri shell, WebView2 on Windows). The three changes of 8.0 are **agentic**: a real model is asked in plain language, the orchestrator delegates to the builder, the builder scaffolds, authors, validates and installs, a person (the test) approves the install through the approval card, and then the test validates the **results**, never the agent's own words.

| Spec | Needs | What it proves |
|---|---|---|
| `tests/e2e/Composer.webview2.ts` | a live model | The agent replaces the chat composer; the plugin composer shows in place of the built-in one (its permission selector is gone, the label shows); a typed message starts a turn; turning the plugin off brings the built-in composer back with the draft kept; safe mode shows the built-in one although the plugin is active. |
| `tests/e2e/ComposerPills.webview2.ts` | a live model | The composer pills and skill loading (plan `specs/2026-12-16-composer-pills-and-skill-loading-plan.md` 12.2): a skill fixture `.agents/skills/e2e-pill/SKILL.md` in a home folder of the run (and in the project); typing `$e2e` and Enter puts a skill pill in the composer and sends nothing; Send shows a skill chip in the transcript and the host records the typed `skill` reference (`sessions.transcript`); the answer holds a word only the skill body asks for. **PENDING gate**: written by the swarm, not run (it needs `aws sso login --profile root-dev` by a person, `aws sts get-caller-identity --profile root-dev` working, `AWS_PROFILE=root-dev`, `LIVE=1` and `AGH_E2E_MODEL=<provider>:<offering>`); to be run from the main session after the swarm. Registered automatically by `scripts/RunWebview2.ts`. The transcript chip selector is provisional until plan step pl6 is merged. |
| `tests/e2e/Pomodoro.webview2.ts` | a live model | A floating pomodoro on the chat, Tasks and settings screens; start changes the display, pause freezes it, reset restores it (real seconds, a few of them: the display must take two new values over at least 1.5 s within 20 s, stay put for 2.5 s after a pause, and come back to the first reading within 10 s of a reset; a failure prints every reading with its time, so a flake says what the widget showed); a pointer drag moves it and the place survives a reload; a drag beyond the edge is clamped inside the window; turning the plugin off removes it. |
| `tests/e2e/Explorer.webview2.ts` | a live model | A file explorer in the right sidebar: the project's two repos as a tree; shown on Tasks too; the width kept across a route change and a reload; a plain chat (no project folder) re-roots the tree and the project chat brings the project folder back, the repos being granted to every chat; arrow keys and the pointer expand and collapse; nothing outside the granted folders is shown or served (refusals asked of the host); no file content over the wire; a thousand entries are not all in the DOM; turning the plugin off removes the column. |
| `tests/e2e/PanesReplace.webview2.ts` | a live model | The agent builds and installs a plugin pane that replaces the built-in browser pane (contract 8, visible label "e2e-browser"); the browser pane that was open at an address now shows the plugin in the same pane; safe mode shows the built-in browser; turning the plugin off restores the built-in browser with the address kept. |
| `tests/e2e/Changes.webview2.ts` | a live model | A project chat creates and edits a file: the `turn-changes-chip` shows, the Changes pane opens on it with the diff, Undo asks first (naming the file) and restores it, and an undo after a manual edit shows `changes-conflict` and leaves the file (written, **UNRUN**: the swarm does not run live specs; the orchestrator runs it on Haiku). |
| `tests/e2e/SubAgentRow.webview2.ts` | a live model | A project chat that delegates exactly one sub-agent shows one `subagent-row` and no `Started 1 subagent` folder (read from the `subagent-row` and `subagent-group` slots, not the agent's words; it fails, saying so, if the lead started more than one sub-agent). |
| `scripts/BrowserLive.ts` (`bun run test:browser-live`) | a live model (Haiku or local Ollama) | The browser-requests skill in the managed desktop app's native pane, driven through UI Automation, asserted from the app's SQLite file; not a `*.webview2.ts` spec because the managed app offers no CDP route. See [BROWSER.md](BROWSER.md#live-run-in-the-native-pane). |
| `tests/e2e/PluginData.webview2.ts` | AWS login of root-dev (Haiku) | the plugin data routes through the managed app, UI Automation, read-only SQLite; see [PLUGIN_DATA.md](PLUGIN_DATA.md#live-proof) |
| `scripts/PluginDataLive.ts` (`bun run test:plugin-data-live`) | AWS login of `root-dev` for the live mode; none for `--fake` | The plugin data API (REST, SSE, WebSocket, a woken agent) against a standalone host on a temp folder, with a screenshot per step in Edge. It uses Edge through Playwright and a host of its own, not the managed app and not a `*.webview2.ts` spec. See [PLUGIN_DATA.md](PLUGIN_DATA.md#live-proof). |
| `tests/e2e/Harnesses.webview2.ts` (written, not run: CDP route blocked) | no model; the CLIs found on the machine decide the states | The subscription harnesses (plan `specs/2026-12-17-subscription-harnesses-plan.md`): `harnesses.status` answers the four harnesses (`claude_code`, `codex`, `grok`, `antigravity`) from the probe on this machine, Settings > Harnesses shows one row per harness with the state the host answered, only a `signed_out` row offers Sign in, and the composer's harness selector disables every harness that is not `ready` (two screenshots in the run folder) |
| `tests/e2e/Loop.webview2.ts` | no model | The deterministic refusals, through the app's own API: a broken plugin is refused with a sentence, an incompatible version is refused naming its range, version 2 differs visibly, a rollback restores version 1, and turning the plugin off returns the first screen's digest (axe rule ids, surfaces and navigation links). |
| `tests/e2e/Dock.webview2.ts` | no model (one check live) | The dock of chat panes (the dock is on by default, so the spec does not touch the Settings switch): the split command makes two panes with one focus, a second session opens beside and the address follows focus, a sidebar row dragged with real pointer events onto a pane edge opens its session there, and a restart on the same data and window profile restores the same panes and sessions (the app opens on the chat it was left on, with each group on the tab it was on), the "+" menu of the header opened by keyboard (Enter, Esc, then Browser), the Tasks tab that closes with its chat, and a project chat that reopens in the layout of its own project after a restart. A last check closes the app the way the tray's Quit does (the page's `quit-requested` event: it flushes the layout, stops the sidecar and calls `quit`) right after a split, and relaunches on the same profile with no settle wait. The check that two panes stream a turn each at the same time needs a model: it runs on `AGH_E2E_MODEL` (Haiku) and is skipped with a printed note when the variable is not set (never a scripted model). Registered automatically by `scripts/RunWebview2.ts`; written, not run, by the subtasks that wrote it (the final e2e stage runs it). |
| `tests/e2e/DockPresets.webview2.ts` | no model | The layout presets, pane moves and saved layouts of the dock (D13): four chat panes (sessions made through the app's client, opened side by side with real pointer drags of sidebar rows) and, for each palette command, the geometry read from the bounding boxes of the `[data-pane-id]` panes and the group count from the library's `.dv-groupview`: even horizontal (four equal columns), even vertical (equal rows), main vertical and main horizontal (the focused pane about 60 %, the rest stacked or in a row), tiled (2x2), the chord for next preset (back to even horizontal), rotate and the swap chord (the order changes, the focus follows), flip split, join (3 groups) and break out (4 groups), with every pane still on its session after each one. A saved layout ("Layout: save as ...", then apply) is checked after a change of arrangement, after a restart killed after the settle wait, and its twin after a graceful quit (the page's `quit-requested` event) with no wait. Registered automatically by `scripts/RunWebview2.ts`; run on Haiku, 13 of 13 checks pass. |
| `tests/e2e/DockFit.webview2.ts` | no model | Every pane of the dock fits its group (the layout that showed a second pane wider than the window and a composer toolbar cut at the pane's edge). The left sidebar is at its widest (480 px, set in `localStorage`), three chats each have a turn with a 240-character unbroken word (the reply is the host's default model's: scripted without `AGH_E2E_MODEL`, so none is needed), and the window is set to 1365 px (`page.setViewportSize`) with 2 and then 3 panes opened by real pointer drags, then the sidebar closed and opened, then 720 px (the window's minimum) with 3 panes and with 2. After each step, in the page: every visible descendant of each pane lies inside its group's box and inside each clipping ancestor (text, buttons, composer toolbar, scrollbar, scroll-down button; a tab strip, a `pre` and a table are scrollers of their own), the pane, the thread and the composer have no sideways scroll, the groups lie inside the window and clear of the sidebar, and the page has no sideways scroll. A failure prints the first misfits by pane id, element and pixel range. Registered automatically by `scripts/RunWebview2.ts`. |
| `tests/e2e/Browser.webview2.ts` | no model | The browser pane of the dock: the palette command `Open browser pane` opens a pane with an address box; a loopback page (served by a tiny `Bun.serve` on `127.0.0.1` that the spec starts and closes) typed in the address loads in the frame and shows its text; `https://example.com` is refused with an alert and never becomes the frame `src`; a loopback page that sends `X-Frame-Options: DENY` shows the blocked notice within 15 s; the notice button `Open externally` is present and enabled (never clicked). The spec is registered automatically by `scripts/RunWebview2.ts` (it runs every `tests/e2e/*.webview2.ts`) and was written, not run, by the subtasks that wrote it; the run is left to the final e2e stage. |
| `tests/e2e/Computer.webview2.ts` | no model | The computer controls of the app: Settings > Computer shows the availability status region (`data-view`), the switch "Send screenshots to the model" is off by default, the "Allowed applications" section is present, and the stop control (`[data-surface="computer-stop"]`, group "Computer control") is absent while no window is granted. The granted-window states of the stop control need a real native controller and are proved by the manual Windows proof in [COMPUTER.md](COMPUTER.md). Registered automatically by `scripts/RunWebview2.ts`; written, not run (the CDP route is blocked in normal builds). |
| `scripts/ComputerLive.ts` (`bun run test:computer-live -- --fake`) | no model | The computer loop on the fake native engine: computer_apps, attach, snapshot, click, type, key, screenshot, close, one line per step with seconds, then PASS or FAIL. Without `--fake` it refuses: the live proof on a real Windows desktop is pending for a person. Checked by `tests/e2e/ComputerSkill.test.ts`. |
| `tests/e2e/TerminalGhost.webview2.ts` | no model | Ghost glyphs and stray borders in the terminal pane: the shell prints wrapped lines while the window narrows and widens and the host sets the size five times (`terminals.resize`, intent claim); the pane screen's grid (`aghSize` hook) must equal the pty's size, the grid must fill the screen area, the canvas is captured, redrawn from scratch (`aghRepaint`) and captured again and may differ only by a blinking cursor cell, the screen has not scrolled sideways, starts at the area's corner and has its scrollbar on the grid's right edge over its full height, no near-black bar runs along the top or bottom edge (screenshots of the pane are saved in the run folder), and the focus indicator is one thin themed overlay inside the pane box with no outline or shadow on the frame, header or xterm, shown only while the terminal has the focus. Registered automatically by `scripts/RunWebview2.ts`. |
| `tests/e2e/Terminal.webview2.ts` | no model | The terminal pane of the dock: "New terminal here" opens a shell beside the chat (the host started it for that chat, in an absolute folder), a command whose typed text differs from its output prints a marker (proved twice: in the host's buffer through `terminals.attach`, which shows the keys reached the shell, and on the pane's screen through its `aghText` hook, the screen is a canvas), a chat split beside it leaves the terminal and its screen alone, Ctrl+C ends a running program and the prompt returns (a program the shell starts: Windows PowerShell's own `Start-Sleep` is not ended by Ctrl+C), arrow up recalls the last command, a size set with `terminals.resize` is the size the shell reports (`$Host.UI.RawUI.WindowSize` or `stty size`; the host half also runs as unit tests on a real pty in `tests/host/TerminalsPty.test.ts`), a multi-line paste runs every line, `exit` shows the "process ended" banner and keeps the last screen, a restart on the same data shows the banner again and Respawn gives a live shell, and closing the pane (and stopping the app) leaves no shell process by pid. Registered automatically by `scripts/RunWebview2.ts`; written, not run by the subtask that wrote it (the final e2e stage runs it). The dock is on by default, so the spec does not switch it on. |

Each spec is a standalone `bun` script, not a `*.test.ts`: `bun test` (root `tests`) never starts a desktop app. It prints `ok <n> <name> (<seconds>s)` per check, `PENDING` and exit 0 when the app is not built, off Windows, or (live specs) when the model variable is not set, and exits 1 on a failed check. The live specs keep going after a failed check, so one weak answer of a model does not hide the other findings, and fail at the end naming every failed check. The harness is in `tests/e2e/support`, the shared steps (launch, UI moves) in `tests/e2e/Steps.ts`, the live steps (chat on the model, approvals, the agent's tool-call records) in `tests/e2e/Live.ts`, and the app's own client (address and token read from the page's first authorised call) in `tests/e2e/Client.ts`.

## Prerequisites

Windows with the WebView2 runtime, Rust (for the shell), Bun, `git` on the path, and the managed desktop app:

```
bun install
bun run agha:build:windows:local  # a debug --no-bundle build of apps/agent-harness-app/src-tauri (the UI Automation route)
```

The UI Automation specs use `src-tauri/target/debug/agent-harness-app.exe`. The CDP specs would use `target/release` (the debug exe only when there is no release build, because the debug exe that `bun run app:desktop` leaves loads `http://localhost:1420`), but no normal build can be attached (see "Which build, which route"). The app starts the sidecar that sits next to it, so after a change of the engine or SDK sources (`packages/*`, `apps/*`, `sdks/*`, `tooling/*`) build again; a change of the shipped agents (`config/agents`) needs nothing, the run copies them.

## Running the live specs

The commands below describe the CDP specs; they are blocked today (see "Which build, which route"). The PluginData spec is run with `bun run test:webview2 PluginData` after `aws sso login` and the managed build.

The app is launched with `AGENT_HARNESS_UI_SDK_DIR` set to the checkout's UI SDK package resolved by its `@agent-harness/ui-sdk` manifest (`sdks/agent-harness-ui-sdk`), so the compiled sidecar can scaffold and build module plugins (docs/UI_PLUGINS.md).

The model comes from `AGH_E2E_MODEL`, a `<provider>:<offering>` address of `config/model_providers.yaml`. The credentials are the ambient environment of the terminal (for Bedrock: be logged in, and `AWS_PROFILE` / `AWS_*` are passed to the app as they are; nothing is written or printed). Without the variable a live spec prints `PENDING` and exits 0: it never falls back to a scripted model.

`AGH_E2E_MODEL` is also the host's default model: the launcher passes it to the app as `AGENT_HARNESS_AGENT_MODEL`, which the shell hands to the sidecar (`launch_overrides`, `native/AgentModel.ts`; a launcher value wins over the build's `VITE_AGENT_MODEL`, which wins over `fake:scripted`). So a new session, a subagent or a turn that names no model runs on the model under test, and the chat never shows "Model changed: ... to fake:scripted". A value on the scripted provider (`fake:`) counts as not set (the spec is PENDING), and every live spec ends with a check that no turn of any session carries a model-change separator.

```
aws sso login --profile <your profile>
$env:AWS_PROFILE = "<your profile>"
$env:AGH_E2E_MODEL = "bedrock-eu:eu.anthropic.claude-haiku-5-5"
bun run test:webview2 Pomodoro          # one spec, the cheapest
bun run test:webview2                   # every spec, one after the other
bun run test:webview2 --require-build   # exit 1 instead of PENDING when the app is not built
```

Cost control: each spec has 10 minutes (the spec prints `STALE: spec <name> ran over 10 minutes` and the runner `STALE: <file>`), every wait prints `STALE: <what>` and the tool calls the agent made before it throws, and the model used is logged at the start (`live[<spec>]: model ...`). A wait that goes stale also writes every session's records to `<run folder>/records.json`.

## How a live spec runs

- **The chat.** The spec makes a project (one or two git repos), opens a chat in it on the live model (a project chat, the real flow: the orchestrator files an issue and delegates to the builder; the subagent runs on the lead's model, see docs/AGENTS.md) and sets Full access, so only the install gate asks.
- **The request** is sent in the composer, in plain words. Composer: "Replace the chat composer with your own composer plugin (it must keep a text box and a Send button that sends the message to the chat like the normal one, and show a small visible label "e2e-composer")." Pomodoro: "Give me a pomodoro timer I can drag." Explorer: "Add a file explorer on the right. Make it a real tree (role tree, rows with role treeitem) that I can walk with the arrow keys." The hooks given to the model are the minimum a test cannot do without: the visible label of the composer (to tell it from the built-in one) and the tree roles of the explorer (arrow keys cannot be tested on a list). Nothing else is named: the pomodoro is found by what the host owns (the floating layer and its `Move ...` handle) and by roles and text.
- **The person.** The spec approves every approval card as a person would, and prints a line every 30 seconds with the agent's tool calls. A subagent's approval card shows in the subagent's own chat, not in an idle lead chat, so when a subagent's tool call has waited 15 seconds with no card the spec opens the subagent's chat (as a person would from the sub-agent chip) and answers there. When a plugin is installed as a preview and nothing happens for 45 seconds, the person says "Yes, keep it: make it active." (at most twice).
- **The results** are read from places the agent does not write: the live DOM; `ui.plugins.list` through the app's own client; the plugin's `ui.plugin.json` on disk; and the tool-call records of the sessions (the loop must show a `ui_plugin_write` call and a `ui_plugin_read` call, and an approval card for `ui_plugin_write` must have been answered, in Full access). Because the agent writes its own plugin, the DOM checks use roles, accessible names, positions and tolerant text matchers, and the pomodoro is checked by behaviour: after start the display changes within a few seconds, pause freezes it, reset restores it.
- **Deliberately deterministic** (no model, through the app's own API or the host's own methods): the refusals of the Loop spec; turning a plugin off (`ui.plugins.set_status`, the call of the Extensions tab); safe mode (the app restarts with `AGENT_HARNESS_SAFE_MODE=1`); the `files.tree` refusals (a path outside the granted folders, a link out, which the host answers by name). That the install asks a person even in Full access is asserted in the live specs, where the real agent raises the card.

Each CDP launch (when a CDP route exists) gets a clean data folder under the temp folder (`agh-e2e-<scenario>-xxxx`), never the person's own app data. The harness sets `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<free port>` and Playwright (`playwright-core`, no browser download) would attach over CDP; the normal shell refuses that and exits with code 2, and `startDesktop` throws saying so. The UI Automation specs use the managed app's own data folder rules and read its SQLite file read only. The environment the harness gives the app: `AGENT_HARNESS_DATA_DIR`, `AGENT_HARNESS_PLUGINS` (a per-run copy of `apps/agent-harness-api/resources/plugins.desktop.yaml` with the file tools `file_write` and `file_read` on the `builtin` row), `AGENT_HARNESS_UI_DIR`, `AGENT_HARNESS_UI_PLUGINS_DIR`, `AGENT_HARNESS_WORKSPACES_DIR`, and for the safe-mode check `AGENT_HARNESS_SAFE_MODE=1`. The run puts the shipped agents in the app's agents folder, the builder with the same file tools (the shipped builder names only `bash` and the issue and `ui_plugin_*` tools), and the folders of the scenario in `workspace-folders.json`.

## Cleanup and STALE rules

Every started process is named, logged to `<run folder>/<name>.log` and registered; the specs stop the app, its WebView2 children and its sidecar in a `finally`, and only those (never a process another run or the person started). Every wait has a timeout and prints `STALE: <what>` before it throws. A spec whose log has not grown for 2 minutes is stale: stop it, report it, change approach (AGENTS.md).

## Reading a clock the agent wrote

The pomodoro widget is built by the model on every run, so its tick is not under the spec's control. The check never waits for one change: it reads the display every 250 ms, needs two new values (two ticks) spread over real seconds, and a failure names the readings (`0ms=25:00 1012ms=25:00 ...`) with `STALE: <what>`. The settle after a pause (1.2 s, a tick in flight) is the only wait that is not a poll; what follows it is a 2.5 s window that must not move.

## Fallback and what is not here

CDP attach does not work on any normal build of this tree (the shell refuses it by design). A fallback is `tauri-driver` with `msedgedriver` (WebDriver). It is not implemented: it cannot run init scripts or the Playwright locators, so the specs would need a thin adapter.

The three-crash rule of a crashing plugin is not asserted live (a plugin the agent wrote cannot be made to crash on demand); it is covered by the unit tests of the kernel. The live specs are an owner-gated check: never run by CI or by an agent swarm, and each run costs model calls.
