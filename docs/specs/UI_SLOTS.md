# UI slots: letting plugins contribute to the app

Status: built in part (2026-12-10). Contract 7 adds the slot `app.pane` (a plugin pane of the dock): see "Contract 7". Contract 6 (the composer host API, `api.composer` and `api.chat`) is built: see "Contract 6". Contract 4 is built end to end for the three surfaces (P3): the app draws the right column, the floating layer and the replaceable composer (`apps/agent-harness-app/src/features/surfaces/`); the WebView2 proofs of the plan's section 8.0 that use them wait for P7. Phase 4 is built too (the built-ins in the registry: settings tabs, chat header, message actions, palette). Built and proven: phases 1 to 3 and 5 (the app registry; the manifest, the kernel `ui` registry, `ui.contributions.list`, the validator, `config/ui/` as the `ui-directory` plugin; the renderers; the tests, including the real app on a real host with a plugin reloaded under it). Partly built: phase 4 (the six committed slots have a site, but only `app.nav.item` holds its built-ins in the registry). Not built: phase 6 (code in the page, which needs its own spec and threat model), a push event for a changed set (the app refetches on focus and every 30 s), the candidate slots. Written against `main` at 250a92c.

Where the code departs from this text:
- Server side (built): the contract is in `packages/protocol/src/wire/Ui.ts` (`UiEntry`, the slot, kind, binding and icon tables); the kernel `ui` registry stores `<plugin row id>/<id>` and validates on `register`; `ui.contributions.list` is in the commands domain (102 methods); the revision is a hash of the served set, not a counter; the `config/ui/` folder is the `ui-directory` plugin (`@agent-harness/plugin-ui`), whose owner is its row id, not `config`; `after` banding was dropped (a plain `order`); a `command` action runs on the host side as a command of the session (approval and confirmation as typed), an `app` action from a short list. The kernel imports `protocol/wire` (a guard-allowed entry) for the validator.
- Proof: `tests/protocol/UiEntry.test.ts` (the validator, one row per rule), `tests/kernel/UiRegistry.test.ts` (registry and directory), `tests/api/Ui.test.ts` (a real server and the SDK: scopes, contract, reload, unmount), `tests/app/LiveUi.tsx` (the app on the real host, in process: entries appear, follow a reload, go on unmount; a refused plugin puts nothing in). The "BDD scenario" of phase 5 is these, not a Gherkin file: the same assertion once, at the level that proves it.
- The app imports neither the protocol nor core, so `UiSlot` lives in `apps/agent-harness-app/src/slots/Slots.ts` as the app's mirror. The contract's own table goes in `packages/protocol` with the server side (Phase 2), with a test that keeps the two equal (as `Wire.ts` does).
- The registry is one instance per mounted app (`SlotsProvider`), not a module singleton.
- `ErrorBoundary` was extended with a `fallback` and a `label` instead of adding a second boundary.
- The app filters only on `contract`; the host filters on `scope` (the app has no scope list to check).
- `after` banding is not built: it is a manifest field (Phase 2). `order` is a plain number for now.
- App side, built (see docs/APP.md, "Slots"): the six committed slots have a site in the UI, `UiSync` puts the host's entries into the registry by owner, the kinds are rendered (`link`, `button`, `badge`, `key_value`, `table`, `markdown`, `panel` and the `form` block), a panel is the screen `/panels/<owner>/<id>`, and the demo has the plugin `demo-ui`. The change of a set reaches the app by a refetch on mount, on window focus and every 30 s: there is no host event for it.
- Built-ins in the registry (Phase 4, built): the settings tabs (`app/<id>`, a table in `SettingsNav.ts` with the renders in `SettingsTabs.tsx`), the chat header's buttons (`chat.header.actions`), the actions under a message (`chat.turn.assistant.actions`, `chat.turn.user.actions`) and the palette's actions (`app.palette.item`, app-only), all owner `app`, source `builtin`. The sidebar's route buttons stay in the route table. Cardinality, scope and priority are in the slot tables and `ui.slots.list` serves them; a plugin tab is listed under Extensions until the manifest has a `group`.
- A command action's arguments are one text (the values in order): the composer's `useRunCommand` takes the text after the name. An `app` action runs on a lean environment, so `open_settings`, `open_files`, `open_skills`, `open_tools`, `open_plugins` and `show_help` (which need the composer's or the chat screen's menus) say "That is not available here.".
- Surfaces of contract 4 (P3, built): the right sidebar is one column (`features/surfaces/RightSidebar.tsx`) that exists only while an `app.sidebar.right` entry exists and a session or a project is open (the session from the route, the project the sidebar has selected); its open state, width (240 to 640 px, at most 60% of the window) and active tab are kept under the plugin state key `app` / `sidebar-right` (one column, so one record, not one per plugin); the resize handle is `role=separator` with `aria-valuenow`, `min`, `max`, drags by pointer and moves by the arrow keys. The floating layer (`FloatingLayer.tsx`) is mounted once in the shell, takes no pointer events itself, keeps each widget inside the window (on drag and on window resize) and stores its place per entry id (`floating.<id>`); an entry that goes away forgets its place. The composer is `ReplaceableComposer` (`ComposerSlot.tsx`): the built-in is the entry `app/composer` (`replaceable`), the winner is the registry's, and a throw or an empty render shows a placeholder naming the plugin (counted as a crash) with the built-in beside it; its context (`ComposerSlotContext`) carries `sessionId`, `running`, `send` and `stop`. A draft typed in the replacement is not carried over to the built-in (P7 asks for that with code plugins). A source that fails shows the host's message (for `files.tree`, the refused path).
- `${tool.output}` with no path is read by the app (an output that is not JSON is the text itself) but the host's validator only allows `tool.output.<path>`.

The desktop app has no plugin UI mechanism. The only contribution-like hook is `registerDelegatesMenu` (`features/chat/ClientActions.ts:83`), a late-bound setter for one built-in. This spec defines slots (named places in the UI that accept contributions), the contribution shape, how a plugin delivers one through the host, and the rules that keep it safe. It starts with data (manifests); code in the page comes last and needs its own threat model.

## What exists today

- **Routes are data.** `RouteDef` (`router/Router.tsx`) carries `nav` (label, order, a lucide icon, `Badge`), `parent` and `fullBleed`; `routes.tsx` is the table, read by `NavBar.tsx` and the palette's `placesOf`. This is the pattern to generalise.
- **Client actions are a second table.** `HANDLERS` (`ClientActions.ts:106`) is `Record<ClientActionId, Handler>`: 25 engine ids, checked for exhaustiveness by the compiler. An id the app does not know only produces a toast (`performClientAction`). Handlers receive an `ActionEnv` that the chat screen builds.
- **Everything else is hard-coded JSX:** header buttons, composer toolbar, turn actions, tool rendering, settings tabs.
- **The CSP is strict** (`src-tauri/tauri.conf.json:25`): `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ipc: http://ipc.localhost http://127.0.0.1:* ws://127.0.0.1:*`. There is no `frame-src`, so `default-src` applies. Consequences: no module or script from the sidecar, no iframe of a sidecar page, no remote image or icon URL.
- **"Operator" is derived, not a role.** `SettingsScreen.tsx` sets `operator = doctor.isSuccess`: a token that may read the host report. Gating therefore means a scope or capability, not a flag.
- **The server side is ready.** Plugin registries emit `registry/changed` (`{registry, kind, id}`) and entries are removed on plugin disposal (`docs/PLUGINS.md`). The protocol already has `plugins.list`, `skills.list`, `tools.list`; the app's cache keys for them are in `client/Query.ts`.

## Principles

1. **Manifest first.** A contribution is data the app interprets. No plugin code runs in the page until Phase 6.
2. **Built-ins use the registry for list slots; protected surfaces stay hard-coded.** The registry always holds the built-ins, so the UI works with zero plugins and the API is proved by its first user. Approvals, the send and stop buttons, and error and permission surfaces are not slots (see [Protected surfaces](#protected-surfaces)).
3. **Two contribution types, one resolved shape.** Built-ins may use functions; manifests may not (see [Contributions](#contributions)).
4. **Unknown means ignored.** An unknown slot, kind, binding, icon or contract version is skipped with one logged warning, as unknown client actions are today. It never blanks a screen.
5. **One bad contribution never blanks the chat.** Each is wrapped in the existing `lib/ErrorBoundary.tsx`.
6. **The host decides what to serve.** The host filters by scope and contract version; the app does not trust a manifest to restrict itself.

## Slots

Slot ids are wire strings: one home (`packages/protocol/src/wire/Ui.ts`, `UiSlotId`; the app mirrors it in `src/slots/Slots.ts`), imported everywhere, guarded by `tests/guards` against stray literals. Segments are snake_case, joined by dots. A slot that is keyed (a tool name) takes a separate `key` field; the key is never glued into the id with a colon.

### Committed: contract 1 (built in the first waves)

| Slot | Where today | Kind | Context (see [Context](#context)) | Declarative kinds |
|---|---|---|---|---|
| `app.nav.item` | `RouteDef.nav` → `NavBar` | list | none | `link`, `panel` |
| `chat.turn.assistant.actions` | `MessageActions.tsx` on an assistant turn | ordered list | `turn` | `button` |
| `chat.turn.user.actions` | `MessageActions.tsx` on a user turn | ordered list | `turn` | `button` |
| `chat.header.actions` | Attachments, Settings, New session in `ChatScreen.tsx` | ordered list | `session` | `button`, `badge` |
| `chat.turn.part.tool` (key: tool name) | `ToolTrace` Input and Output | renderer | `tool_call` | `key_value`, `table`, `markdown` |
| `settings.tab` | tabs of `SettingsScreen.tsx` | list | none | `panel` |

`chat.turn.part.tool` is the highest-value slot (a plugin that ships a tool ships how its result looks). It is also the hardest to make declarative, so it lands with the renderers in Phase 3, not before.

### Committed: contract 2, the chat's own places (add-only)

Every one of these puts content *around* the built-in, never over it: the message text, the approval card, the send and stop controls, errors and the archived alert are not replaceable (see [Protected surfaces](#protected-surfaces)). `UI_SLOT_SINCE` records the contract a slot first appeared in; the host serves an entry only if its slot's contract is one it serves.

| Slot | Site | Kinds | Context |
|---|---|---|---|
| `chat.thread.before`, `chat.thread.after` | above the first and below the last turn | `markdown`, `key_value`, `table`, `button`, `link` | `session` |
| `chat.thread.empty` | the empty chat, after the suggestions | as above | `session` |
| `chat.aside` | a second column beside the thread (only when an entry exists) | `panel` | `session` |
| `chat.turn.before`, `chat.turn.after` | around a whole turn card | `markdown`, `key_value`, `table`, `button` | `turn` |
| `chat.turn.user.message.before`, `.after` | around the user's message body | as above | `turn` |
| `chat.turn.assistant.message.before`, `.after` | around the assistant's message body | as above | `turn` |
| `chat.turn.panel` | a section of the turn's options popover | `key_value`, `table`, `markdown` | `turn` |
| `chat.turn.history` | the turn's versions and history area | as above | `turn` |
| `chat.turn.state.badge` | next to the turn's state badge | `badge` | `turn` |
| `chat.turn.part.reasoning` | after the reasoning trace (add-only, unlike `chat.turn.part.tool`, which has an owner) | `key_value`, `table`, `markdown` | `turn` |

Sites as built: `chat.turn.history` is a "History" section of the turn's options popover (the versions control is a two-arrow cycle with no room); `chat.aside` is an `<aside>` after the chat column, drawn only when an entry exists and hidden below `lg`; in the note slots a `button` is a small labelled button and a `link` is an app route or an `https` address that asks first. The app's contract is 2.

Contract 3 adds `chat.composer.context_menu` (kinds `markdown`, `key_value`, `table`, `button`; context `session`). Plugin entries are added after the built-in content. The approval and the question form are protected surfaces and live in it (see docs/APP.md, "The composer's context menu"); the tool's trace keeps their small versions.

Not built from the first inventory: `turn.item` (`chat.turn.before` and `chat.turn.after` are the item-level hooks) and `chat.thread.notice` (`chat.thread.before`).

### Contract 4: L2 contributions (built in `Ui.ts`, 2026-12; the app renders them since P3)

Add-only: a contract 3 manifest still validates. Source of truth: `packages/protocol/src/wire/Ui.ts`; the app's mirror is generated.

New slots (all `since` 4):

| Slot | Kinds | Cardinality | Notes |
|---|---|---|---|
| `app.sidebar.right` | `panel` | many | each panel is a tab of a right column; bindings `session.id`, `session.type`, `project.id` |
| `app.floating` | `panel` | many | a draggable surface above every screen; `default_position: { x, y }` (px from the top-left, optional, the host picks one when absent) and `width` (px, optional) |
| `app.pane` | `panel`, `module` | many | since 7; a pane tab in the dock, offered in "Open plugin pane" (`title` and `icon` name it) and only when the dock is on (`dock.enabled`); no session in its context (`when` tests `route` only); a module gets `api.pane` |
| `chat.composer` | `panel`, `module` | one | replaceable; the winner is the lowest `priority`, the built-in (`app/composer`) is the fallback; a module gets `api.composer` (contract 6) |
| `app.palette.item` | `command` | many | was app-only; now in the protocol table (key `PaletteItem`) |

`app.nav.item` also takes `screen` and `command`; `settings.tab` also takes `screen`.

New kinds and blocks:

- `screen`: `{ title, icon?, layout: "stack" | "columns" | "tabs", sections: [ { title?, blocks } ] }`, reached at `/x/<owner>/<id>`. With the `tabs` layout every section needs a `title` (the tab). A screen may hold a `command` action (it runs in the session the person has open).
- `command`: the one command record `{ title, icon?, action, shortcut?, when? }`, projected by the app into the palette and, in `app.nav.item`, into the nav. Deviation from the plan text (`{ id, title, icon, when, action, key? }`): the id is the entry's own id, and `shortcut` (for example `mod+k`) replaces `key`, which already means the tool name in `chat.turn.part.tool`.
- blocks `list` (`items: [ { title, detail?, route? } ]`), `stat` (`label`, `value`) and `tabs` (`tabs: [ { title, blocks } ]`, the blocks being leaf blocks: no tabs in tabs). A panel or a screen section holds any of them.
- `source` on `table`, `key_value`, `list` and `stat`: `{ method, params?, refresh? }` reads one method of `UI_DATA_METHODS` (`sessions.list`, `projects.list`, `plugins.list`, `skills.list`, `tools.list`, `commands.list`, `files.tree`) with the viewer's token; `params` are strings and may use the slot's bindings; `refresh` is `"on_change"` or a whole number of seconds from 5. A method outside the list is refused with a message that names the method and the allowlist. A block holds its static data or a `source`, never both, and a `source` comes with the fields that map the result's `items`:

| Block | With a `source` |
|---|---|
| `table` | `fields`: one dotted path per column |
| `key_value` | `label_field`, `value_field`: one row per item |
| `list` | `title_field`, and `detail_field?`, `route_field?` (a path whose value is an app route; the app applies the route rules to it) |
| `stat` | `field` (a path, the first item's) or `reduce: "count"`, one of them |

  The plan's `route?` on a list is `route_field` for a source (a template would need item bindings); a static item has `route`.

Actions: `{ type: "navigate", to }` (an app route or `/x/<owner>/<id>`; the same characters and no `..` as a link's `route`; allowed in every slot) and, on a command action, `params` (name to string, number or boolean, at most `UI_LIMITS.args`) next to the string `args`.

Entry fields (every entry): `priority` (whole number, lower wins, default 0, built-ins at 0), `hidden`, `place` (`start`, `end` or `options`, only in `app.nav.item`), `after` and `replaces` (a built-in id, `app/<name>`). Rules: `hidden` needs `replaces` and takes no `place` or `after` (it shows nothing, it hides the built-in); `replaces` is allowed only in a slot with `replaceable` true (`chat.composer`, `app.nav.item`, `settings.tab`, `app.palette.item`) and never for `UI_PROTECTED_BUILTINS` (`app/approval`, `app/send`, `app/stop`, `app/settings`); `default_position` and `width` only in `app.floating`.

Conflicts: in a slot of cardinality `one` the cell is the slot (and key) at one priority; the kernel refuses, when the entry registers, a second entry in the same cell at the same priority, naming both ids; a different priority shadows. `many` slots stack by `order` as before.

`when` is unchanged (`route`, `session_type`, `tool`). The plan's `platform` and `flag` leaves are not built: nothing in the app defines the platforms or flags to test, so they wait for a reader.

### Contract 6: the composer host API (built, 2026-12; P8 item 1 of UI_PLUGINS_PLAN.md)

Add-only (`UI_CONTRACT = 6`). A module gets two optional members on the object its factory receives. The types are `UiComposerApi` and `UiChatApi` in `packages/ui-sdk/src/index.ts`.

```ts
type UiComposerApi = {                      // only in slot chat.composer, contract 6+; else undefined
  readonly sessionId: string | null;  readonly projectId: string | null;
  send(text: string, options?: { files?: readonly File[] }): Promise<void>;  // the built-in send path; queues behind a running turn
  readonly draft: string;  setDraft(text: string): void;
  readonly busy: boolean;  stop(): void;
  readonly model: { id: string | null; label: string | null };               // read only
  readonly attachments: readonly { name: string; size: number }[];
  addAttachments(): Promise<void>;  removeAttachment(index: number): void;
};
type UiChatApi = {                          // any slot, contract 6+; else undefined
  readonly items: readonly { kind: "user" | "assistant" | "tool" | "error"; id: string; text: string }[];
  openSession(id: string): void;  back(): void;
};
```

- **Draft rule.** The draft, the busy flag and the attachments live in the host, keyed by session, never in the plugin. They survive a plugin that is disabled or crashes, and the built-in composer picks the draft up. The host re-renders the module when they change.
- **Protected surfaces.** The send path, stop and approvals cannot be bypassed: neither API has a member that answers an approval or a question (that stays with `app/approval`), and `app/send`, `app/stop`, `app/approval` and `app/settings` are never replaced.
- **Declaring it.** An entry using `api.composer` sets `requires.contract: 6`. Module entries stay valid at 5.
- The scaffold template `composer` writes a minimal working module; the author reference is `config/skills/agha-ui-plugin/references/composer.md`; the behaviour is in docs/UI_PLUGINS.md, "The composer API (contract 6)".

### Contract 7: the plugin pane (add-only, `UI_CONTRACT = 7`)

The slot `app.pane` (kinds `panel` and `module`, cardinality many, since 7). Each entry is a kind of pane the person can open in the dock; the entry's `title` and `icon` label it in the "Open plugin pane" choices. The layout keeps the entry id of an open pane (`pluginEntry`); when the plugin is disabled or uninstalled the pane shows a placeholder and the layout keeps it. With the dock off the slot draws nothing. A module in the slot gets `api.pane`: `id`, `state.get()` and `state.set(value)` (JSON, at most 64000 characters, a larger value is refused with a console warning and not saved), `setTitle(text)`, `close()`. Crashes count like any entry (3 turn the plugin off). Behaviour: docs/UI_PLUGINS.md, "Plugin panes (contract 7)".

### Contract 8: replaceable panes (add-only, `UI_CONTRACT = 8`)

`app.pane` becomes a replaceable slot: an entry may set `replaces` to a pane kind of `UI_REPLACEABLE_PANES` (`chat`, `terminal`, `browser`, `tasks`; the generated mirror carries the list as `REPLACEABLE_PANES`) and then declares `requires.contract: 8`; `hidden` is refused. In this slot `replaces` names a kind, not an `app/<name>` built-in. The dock draws the plugin for new and restored panes of that kind; the layout keeps the kind id and the pane state. One winner per kind: lowest `order`, then entry id; the others are ignored and named in Extensions. A crash falls back to the built-in, safe mode and a plugin that is off bring it back with the pane's state. `api.pane` adds `kind`, `sessionId`, `terminalId`, `url` and `setUrl`. Behaviour: docs/UI_PLUGINS.md, "Replacing a built-in pane (contract 8)".

### Naming: the area is the prefix

A slot id is `<area>.<region>[.<part>].<role>`. The **area** is the part of the app that owns the place, and matches the app's own folders (`screens/`, `features/`), so a slot is easy to find in the code:

| Area | Owns |
|---|---|
| `app` | the shell around every screen: the sidebar, the command palette, the narrow-screen bar |
| `chat` | the chat screen: header, thread, aside, turns, composer |
| `sessions` | the session list, the new-session landing, the session settings dialog |
| `settings` | the settings screen |
| `memory` | facts and labels |
| `search` | session and history search |
| `models` | models, cost and usage |
| `trace` | the trace viewer |
| `approvals` | the approvals queue |
| `files` | attachments and the file viewer |

The **role** (the last segment) says what the slot is: `.before` and `.after` add content around something; `.actions` is an ordered row of buttons; `.item` is one entry of a list; `.tab`, `.section` and `.panel` are containers; `.badge` is a status chip; `.part.<x>` renders a kind of content (the tool call, the reasoning). Inside `chat`, the region `turn` is one turn card and `composer` is the composer.

### The inventory (built = in contract 1 or 2; candidate = named, not built)

| Slot | Place | State |
|---|---|---|
| `app.nav.item` | sidebar icon bar | built |
| `app.sidebar.header` | the search box and new-session row | candidate |
| `app.sidebar.footer` | the sidebar footer, beside the theme menu | candidate |
| `app.sidebar.session.item` | a session row's context menu | candidate |
| `app.palette.item` | command palette entries | candidate |
| `app.mobile.header` | the narrow-screen top bar | candidate |
| `chat.header.actions` | header buttons and badges | built |
| `chat.thread.before`, `.after`, `.empty` | around the turns; the empty chat | built |
| `chat.aside` | a second column beside the thread | built |
| `chat.turn.before`, `.after` | around a whole turn card | built |
| `chat.turn.user.message.before`, `.after` | around the user's message | built |
| `chat.turn.user.actions` | the row under the user's message | built |
| `chat.turn.assistant.message.before`, `.after` | around the assistant's message | built |
| `chat.turn.assistant.actions` | the row under the assistant's message | built |
| `chat.turn.panel`, `chat.turn.history` | sections of the turn's options popover | built |
| `chat.turn.state.badge` | next to the turn's state | built |
| `chat.turn.part.tool` (key: tool name) | a tool call's Input and Output | built |
| `chat.turn.part.reasoning` | after the reasoning trace | built |
| `chat.turn.error.hint` | beside the step-limit hint | candidate |
| `chat.composer.context_menu` | above the box: a waiting approval or question, else the `/` and `# UI slots: letting plugins contribute to the app

Status: built in part (2026-12-10). Contract 4 is built end to end for the three surfaces (P3): the app draws the right column, the floating layer and the replaceable composer (`apps/agent-harness-app/src/features/surfaces/`); the WebView2 proofs of the plan's section 8.0 that use them wait for P7. Phase 4 is built too (the built-ins in the registry: settings tabs, chat header, message actions, palette). Built and proven: phases 1 to 3 and 5 (the app registry; the manifest, the kernel `ui` registry, `ui.contributions.list`, the validator, `config/ui/` as the `ui-directory` plugin; the renderers; the tests, including the real app on a real host with a plugin reloaded under it). Partly built: phase 4 (the six committed slots have a site, but only `app.nav.item` holds its built-ins in the registry). Not built: phase 6 (code in the page, which needs its own spec and threat model), a push event for a changed set (the app refetches on focus and every 30 s), the candidate slots. Written against `main` at 250a92c.

Where the code departs from this text:
- Server side (built): the contract is in `packages/protocol/src/wire/Ui.ts` (`UiEntry`, the slot, kind, binding and icon tables); the kernel `ui` registry stores `<plugin row id>/<id>` and validates on `register`; `ui.contributions.list` is in the commands domain (102 methods); the revision is a hash of the served set, not a counter; the `config/ui/` folder is the `ui-directory` plugin (`@agent-harness/plugin-ui`), whose owner is its row id, not `config`; `after` banding was dropped (a plain `order`); a `command` action runs on the host side as a command of the session (approval and confirmation as typed), an `app` action from a short list. The kernel imports `protocol/wire` (a guard-allowed entry) for the validator.
- Proof: `tests/protocol/UiEntry.test.ts` (the validator, one row per rule), `tests/kernel/UiRegistry.test.ts` (registry and directory), `tests/api/Ui.test.ts` (a real server and the SDK: scopes, contract, reload, unmount), `tests/app/LiveUi.tsx` (the app on the real host, in process: entries appear, follow a reload, go on unmount; a refused plugin puts nothing in). The "BDD scenario" of phase 5 is these, not a Gherkin file: the same assertion once, at the level that proves it.
- The app imports neither the protocol nor core, so `UiSlot` lives in `apps/agent-harness-app/src/slots/Slots.ts` as the app's mirror. The contract's own table goes in `packages/protocol` with the server side (Phase 2), with a test that keeps the two equal (as `Wire.ts` does).
- The registry is one instance per mounted app (`SlotsProvider`), not a module singleton.
- `ErrorBoundary` was extended with a `fallback` and a `label` instead of adding a second boundary.
- The app filters only on `contract`; the host filters on `scope` (the app has no scope list to check).
- `after` banding is not built: it is a manifest field (Phase 2). `order` is a plain number for now.
- App side, built (see docs/APP.md, "Slots"): the six committed slots have a site in the UI, `UiSync` puts the host's entries into the registry by owner, the kinds are rendered (`link`, `button`, `badge`, `key_value`, `table`, `markdown`, `panel` and the `form` block), a panel is the screen `/panels/<owner>/<id>`, and the demo has the plugin `demo-ui`. The change of a set reaches the app by a refetch on mount, on window focus and every 30 s: there is no host event for it.
- Built-ins in the registry (Phase 4, built): the settings tabs (`app/<id>`, a table in `SettingsNav.ts` with the renders in `SettingsTabs.tsx`), the chat header's buttons (`chat.header.actions`), the actions under a message (`chat.turn.assistant.actions`, `chat.turn.user.actions`) and the palette's actions (`app.palette.item`, app-only), all owner `app`, source `builtin`. The sidebar's route buttons stay in the route table. Cardinality, scope and priority are in the slot tables and `ui.slots.list` serves them; a plugin tab is listed under Extensions until the manifest has a `group`.
- A command action's arguments are one text (the values in order): the composer's `useRunCommand` takes the text after the name. An `app` action runs on a lean environment, so `open_settings`, `open_files`, `open_skills`, `open_tools`, `open_plugins` and `show_help` (which need the composer's or the chat screen's menus) say "That is not available here.".
- `${tool.output}` with no path is read by the app (an output that is not JSON is the text itself) but the host's validator only allows `tool.output.<path>`.

The desktop app has no plugin UI mechanism. The only contribution-like hook is `registerDelegatesMenu` (`features/chat/ClientActions.ts:83`), a late-bound setter for one built-in. This spec defines slots (named places in the UI that accept contributions), the contribution shape, how a plugin delivers one through the host, and the rules that keep it safe. It starts with data (manifests); code in the page comes last and needs its own threat model.

## What exists today

- **Routes are data.** `RouteDef` (`router/Router.tsx`) carries `nav` (label, order, a lucide icon, `Badge`), `parent` and `fullBleed`; `routes.tsx` is the table, read by `NavBar.tsx` and the palette's `placesOf`. This is the pattern to generalise.
- **Client actions are a second table.** `HANDLERS` (`ClientActions.ts:106`) is `Record<ClientActionId, Handler>`: 25 engine ids, checked for exhaustiveness by the compiler. An id the app does not know only produces a toast (`performClientAction`). Handlers receive an `ActionEnv` that the chat screen builds.
- **Everything else is hard-coded JSX:** header buttons, composer toolbar, turn actions, tool rendering, settings tabs.
- **The CSP is strict** (`src-tauri/tauri.conf.json:25`): `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ipc: http://ipc.localhost http://127.0.0.1:* ws://127.0.0.1:*`. There is no `frame-src`, so `default-src` applies. Consequences: no module or script from the sidecar, no iframe of a sidecar page, no remote image or icon URL.
- **"Operator" is derived, not a role.** `SettingsScreen.tsx` sets `operator = doctor.isSuccess`: a token that may read the host report. Gating therefore means a scope or capability, not a flag.
- **The server side is ready.** Plugin registries emit `registry/changed` (`{registry, kind, id}`) and entries are removed on plugin disposal (`docs/PLUGINS.md`). The protocol already has `plugins.list`, `skills.list`, `tools.list`; the app's cache keys for them are in `client/Query.ts`.

## Principles

1. **Manifest first.** A contribution is data the app interprets. No plugin code runs in the page until Phase 6.
2. **Built-ins use the registry for list slots; protected surfaces stay hard-coded.** The registry always holds the built-ins, so the UI works with zero plugins and the API is proved by its first user. Approvals, the send and stop buttons, and error and permission surfaces are not slots (see [Protected surfaces](#protected-surfaces)).
3. **Two contribution types, one resolved shape.** Built-ins may use functions; manifests may not (see [Contributions](#contributions)).
4. **Unknown means ignored.** An unknown slot, kind, binding, icon or contract version is skipped with one logged warning, as unknown client actions are today. It never blanks a screen.
5. **One bad contribution never blanks the chat.** Each is wrapped in the existing `lib/ErrorBoundary.tsx`.
6. **The host decides what to serve.** The host filters by scope and contract version; the app does not trust a manifest to restrict itself.

## Slots

Slot ids are wire strings: one home (`packages/protocol/src/wire/Ui.ts`, `UiSlotId`; the app mirrors it in `src/slots/Slots.ts`), imported everywhere, guarded by `tests/guards` against stray literals. Segments are snake_case, joined by dots. A slot that is keyed (a tool name) takes a separate `key` field; the key is never glued into the id with a colon.

### Committed: contract 1 (built in the first waves)

| Slot | Where today | Kind | Context (see [Context](#context)) | Declarative kinds |
|---|---|---|---|---|
| `app.nav.item` | `RouteDef.nav` → `NavBar` | list | none | `link`, `panel` |
| `chat.turn.assistant.actions` | `MessageActions.tsx` on an assistant turn | ordered list | `turn` | `button` |
| `chat.turn.user.actions` | `MessageActions.tsx` on a user turn | ordered list | `turn` | `button` |
| `chat.header.actions` | Attachments, Settings, New session in `ChatScreen.tsx` | ordered list | `session` | `button`, `badge` |
| `chat.turn.part.tool` (key: tool name) | `ToolTrace` Input and Output | renderer | `tool_call` | `key_value`, `table`, `markdown` |
| `settings.tab` | tabs of `SettingsScreen.tsx` | list | none | `panel` |

`chat.turn.part.tool` is the highest-value slot (a plugin that ships a tool ships how its result looks). It is also the hardest to make declarative, so it lands with the renderers in Phase 3, not before.

### Committed: contract 2, the chat's own places (add-only)

Every one of these puts content *around* the built-in, never over it: the message text, the approval card, the send and stop controls, errors and the archived alert are not replaceable (see [Protected surfaces](#protected-surfaces)). `UI_SLOT_SINCE` records the contract a slot first appeared in; the host serves an entry only if its slot's contract is one it serves.

| Slot | Site | Kinds | Context |
|---|---|---|---|
| `chat.thread.before`, `chat.thread.after` | above the first and below the last turn | `markdown`, `key_value`, `table`, `button`, `link` | `session` |
| `chat.thread.empty` | the empty chat, after the suggestions | as above | `session` |
| `chat.aside` | a second column beside the thread (only when an entry exists) | `panel` | `session` |
| `chat.turn.before`, `chat.turn.after` | around a whole turn card | `markdown`, `key_value`, `table`, `button` | `turn` |
| `chat.turn.user.message.before`, `.after` | around the user's message body | as above | `turn` |
| `chat.turn.assistant.message.before`, `.after` | around the assistant's message body | as above | `turn` |
| `chat.turn.panel` | a section of the turn's options popover | `key_value`, `table`, `markdown` | `turn` |
| `chat.turn.history` | the turn's versions and history area | as above | `turn` |
| `chat.turn.state.badge` | next to the turn's state badge | `badge` | `turn` |
| `chat.turn.part.reasoning` | after the reasoning trace (add-only, unlike `chat.turn.part.tool`, which has an owner) | `key_value`, `table`, `markdown` | `turn` |

Sites as built: `chat.turn.history` is a "History" section of the turn's options popover (the versions control is a two-arrow cycle with no room); `chat.aside` is an `<aside>` after the chat column, drawn only when an entry exists and hidden below `lg`; in the note slots a `button` is a small labelled button and a `link` is an app route or an `https` address that asks first. The app's contract is 2.

Not built from the first inventory: `turn.item` (`chat.turn.before` and `chat.turn.after` are the item-level hooks) and `chat.thread.notice` (`chat.thread.before`).

### Naming: the area is the prefix

A slot id is `<area>.<region>[.<part>].<role>`. The **area** is the part of the app that owns the place, and matches the app's own folders (`screens/`, `features/`), so a slot is easy to find in the code:

| Area | Owns |
|---|---|
| `app` | the shell around every screen: the sidebar, the command palette, the narrow-screen bar |
| `chat` | the chat screen: header, thread, aside, turns, composer |
| `sessions` | the session list, the new-session landing, the session settings dialog |
| `settings` | the settings screen |
| `memory` | facts and labels |
| `search` | session and history search |
| `models` | models, cost and usage |
| `trace` | the trace viewer |
| `approvals` | the approvals queue |
| `files` | attachments and the file viewer |

The **role** (the last segment) says what the slot is: `.before` and `.after` add content around something; `.actions` is an ordered row of buttons; `.item` is one entry of a list; `.tab`, `.section` and `.panel` are containers; `.badge` is a status chip; `.part.<x>` renders a kind of content (the tool call, the reasoning). Inside `chat`, the region `turn` is one turn card and `composer` is the composer.

### The inventory (built = in contract 1 or 2; candidate = named, not built)

| Slot | Place | State |
|---|---|---|
| `app.nav.item` | sidebar icon bar | built |
| `app.sidebar.header` | the search box and new-session row | candidate |
| `app.sidebar.footer` | the sidebar footer, beside the theme menu | candidate |
| `app.sidebar.session.item` | a session row's context menu | candidate |
| `app.palette.item` | command palette entries | candidate |
| `app.mobile.header` | the narrow-screen top bar | candidate |
| `chat.header.actions` | header buttons and badges | built |
| `chat.thread.before`, `.after`, `.empty` | around the turns; the empty chat | built |
| `chat.aside` | a second column beside the thread | built |
| `chat.turn.before`, `.after` | around a whole turn card | built |
| `chat.turn.user.message.before`, `.after` | around the user's message | built |
| `chat.turn.user.actions` | the row under the user's message | built |
| `chat.turn.assistant.message.before`, `.after` | around the assistant's message | built |
| `chat.turn.assistant.actions` | the row under the assistant's message | built |
| `chat.turn.panel`, `chat.turn.history` | sections of the turn's options popover | built |
| `chat.turn.state.badge` | next to the turn's state | built |
| `chat.turn.part.tool` (key: tool name) | a tool call's Input and Output | built |
| `chat.turn.part.reasoning` | after the reasoning trace | built |
| `chat.turn.error.hint` | beside the step-limit hint | candidate |
 picker (contract 3) | built |
| `chat.composer.banner` | the alert above the box | candidate |
| `chat.composer.toolbar.start`, `.end` | the ends of the toolbar | candidate |
| `chat.composer.plus.section` | sections of the "+" menu | candidate |
| `chat.composer.picker.source` | sources of the `$` and `/` completions | candidate |
| `sessions.new.option` | the type and agent chooser of the landing | candidate |
| `sessions.dialog.tab` | tabs of the session settings dialog | candidate |
| `settings.tab` | tabs of the settings screen | built |
| `settings.section` | sections of the settings form | candidate |
| `memory.tab` | tabs of the memory screen | candidate |
| `search.mode` | extra search modes | candidate |
| `models.usage.chart` | cost and usage charts | candidate |
| `trace.event` | per-event rendering in the viewer | candidate |
| `approvals.item.actions` | buttons on an approval row | candidate |
| `files.item.actions` | buttons on a file row | candidate |

Adding a candidate stays cheap: an id in `UiSlotId`, a context type, its kinds and bindings, the same in the app's mirror, and a `<Slot>` at the site; the contract goes up by one. Do it when a plugin needs the place, not before.

### Not slots

- **Hosts** (`chat.overlay`, `composer.popup`): dialog and popover mounting points that slots may open into. They are app internals.
- **`app.theme`**: a token set, not a place. If wanted, it is its own manifest kind (CSS variables from an allowlist, `style-src 'unsafe-inline'` already permits it) and its own spec.
- **Per-event trace rendering** (`trace.event`) and charts: not contributions until a plugin needs one.

### Mobile and accessibility

A slot that sits in a desktop-only region says so (`app.mobile.header` is the `md:hidden` variant, not the same slot). Within a list, DOM order is the tab order and follows `order`. Each contribution has an accessible name (`label`), and an icon-only button needs one.

## Contributions

```ts
// the resolved shape both types produce; the <Slot> renders only this
type Resolved = {
  readonly slot: UiSlot;
  readonly key?: string;            // keyed slots only (a tool name)
  readonly id: string;              // "<owner>/<id>"; built-ins use "app/<id>"
  readonly owner: string;           // plugin name, "config" or "app"
  readonly order: number;
  readonly when?: When;
  readonly requires?: Requirement;
  readonly render: (ctx: SlotContext) => ReactNode; // built from a Kind for a manifest
};
```

- **`CodeContribution`** (built-ins only): `render` is a function, `when` may be a function. Registered in the app's `slots/` module.
- **`ManifestContribution`** (data only): `kind` plus its fields (see [Manifest](#manifest)); `when` is a predicate in data. The app maps `kind` to a built-in renderer.

`register(slot, contribution)` returns an unregister function. `<Slot id ctx />` and `useSlot(id)` read the sorted, filtered list. A built-in and a plugin list entry sort together by `order`, then `id`. Built-ins use orders in bands of 100 (`0, 100, 200…`); a manifest's `order` is clamped to `1..99` within the band after the built-in it names with `after`, or to the end of the list when `after` is absent. This keeps an unmoved built-in where it was.

### Ids and collisions

- Ids are namespaced `<owner>/<id>`; a plugin cannot register under another owner's prefix.
- A second registration of one id replaces nothing: it is refused and logged (the kernel's `DuplicateEntryError` rule).
- A reload that changes a plugin's entries is a replace of that owner's set, not a merge.

### `when`

A closed grammar, evaluated in the app against the slot context. Fields: `route` (a route id), `session_type` (a code), `tool` (a tool name), `operator` is not a field (use `requires`). Combinators: `all`, `any`, `not`. No expressions, no regex.

### `requires`

`requires: { scope?: string[]; contract: number }`. The host drops an entry whose `contract` it does not serve or whose caller lacks a `scope` (scopes as in `packages/protocol/src/Scopes.ts`). The app also hides an entry whose `contract` is above its own. This replaces a blanket "operator" flag: a contribution that needs the host report names that scope.

## Context

A slot's context type is the public API of the slot, versioned with the contract. A manifest can only use the bindings listed here; anything else is rejected by the validator.

| Context | Fields a manifest may bind | Source |
|---|---|---|
| `session` | `${session.id}`, `${session.type}` | `ChatScreen` |
| `turn` | `${turn.id}`, `${turn.state}`, `${session.id}`, `${session.type}` | `TurnCardProps.view`, `sessionId`, `sessionType` |
| `tool_call` | `${tool.name}`, `${tool.input.<path>}`, `${tool.output.<path>}`, `${turn.id}`, `${session.id}` | `ToolView` |

- A binding is a string substitution inside a field that allows it (an action argument, a link, a label). It is never evaluated.
- `tool.input.<path>` and `tool.output.<path>` read plain JSON by path; a missing path is an empty string. Their values are **model- or tool-produced and untrusted**: they may be shown (as text) and passed as an action argument, never used as a link target or a slot id.
- Adding a binding is a contract change (see [Versioning](#versioning)).

The code-side types (`SessionSlotContext`, `TurnSlotContext`, `ToolCallSlotContext`) live beside the `UiSlot` const and are what `CodeContribution.render` receives. They carry more than a manifest may bind (for example the turn's action callbacks), and that extra stays code-only.

## Manifest

Fields are snake_case (wire). One entry:

```json
{
  "slot": "chat.turn.assistant.actions",
  "id": "pin",
  "order": 10,
  "after": "app/copy",
  "when": { "session_type": "chat" },
  "requires": { "contract": 1 },
  "kind": "button",
  "label": "Pin answer",
  "icon": "pin",
  "action": { "id": "acme/pin_turn", "args": { "turn": "${turn.id}" } }
}
```

### Kinds (Phase 3 set)

| Kind | Fields | Notes |
|---|---|---|
| `link` | `label`, `icon?`, `route` or `url` | `route` is an app route id with params from bindings; `url` is `https` only and opens in the system browser |
| `button` | `label`, `icon?`, `action` | `action` is `{ id, args? }`; contract 4 adds `navigate` and typed `params` |
| `badge` | `label`, `source` | `source` is `{ method, params? }` from the read-only allowlist |
| `key_value` | `rows: [{ label, value }]` | `value` text only |
| `table` | `columns`, `rows` | text cells only; bounded size |
| `markdown` | `text` | through `Markdown` (no raw HTML, `react-markdown`) |
| `form` | JSON Schema subset, `submit: action` | later in Phase 3; the schema subset is fixed in this spec before it is built |
| `panel` | `title`, `blocks: [key_value, table, markdown, form, list, stat, tabs]` | what `app.nav.item` and `settings.tab` open; contract 4 adds `screen`, `command` and `source` (see Contract 4) |

`icon` is a name from a fixed set (the lucide icons the app already bundles, listed in `slots/Icons.ts`); anything else falls back to a default icon. There is no icon URL: `img-src` would block it, and `data:` URIs are refused too, to keep the surface small.

### Actions

An action id is `app/<engine id>` for a built-in from `HANDLERS` (only those marked allowed for plugins) or `<plugin>/<name>` for a plugin action. `performClientAction` keeps `HANDLERS` typed and exhaustive for engine ids, then falls through to a separate registry for namespaced ids. A plugin action runs on the host as a command (`commands.run`), through the normal approval path: **a manifest never auto-runs a command, never skips approval, and cannot target a protected command** (the same set as [Protected surfaces](#protected-surfaces)). `registerDelegatesMenu` is a built-in override of one `HANDLERS` id and stays as it is until the composer migrates.

The set of built-in actions a plugin may name is an explicit allowlist (`navigate`, `open_settings`, `open_search`, …), not all 25.

### Badge sources

`source.method` must be on a read-only allowlist of protocol methods (`plugins.list`, `skills.list`, `tools.list`, and others added one by one), called with the viewer's own token, so a badge can never read more than the viewer could. The reducer is fixed (`count` of the result list, or `present`). There is no expression language.

## Server

1. **A `ui` registry in the kernel** (beside `tools`, `commands`). A plugin calls `ctx.ui.register(id, entry, ctx)`; the entry is removed on reload by the kernel's disposal, as for the other registries. Confirm in `packages/kernel/src/Services.ts` that registry names are open for a new entry; if not, adding `ui` is part of Phase 2.
2. **`ui.contributions.list`**: returns the resolved manifest set for the caller (filtered by `requires`), with a `revision` and the contract version the host serves.
3. **Change delivery.** Reuse the way the app already invalidates `plugins.list` (`client/Query.ts`) and add a feed event only if that path cannot carry it. A `registry/changed` for `ui` bumps the revision; the app refetches and the slots re-render.
4. **Validator** (like the skills loader): a bad manifest is refused with a path and a reason, the last good set keeps serving, and the refusal shows in the plugin's status. It enforces: known slot, known kind, only allowed bindings, size and count limits (entries per owner, rows per table, text length), `https` links, an icon in the set, `order` and `after` rules, and `contract`.
5. **`config/ui/`**: a watched folder of hand-edited manifests, owner `config`, operator-trusted (see [Trust](#trust)). Same validator.
6. **Protocol checklist** for the new method (and event, if any): scope in `packages/protocol/src/Scopes.ts`, the schema, the generated `openapi.json`, `tests/conformance/Cases.ts`, `docs/PROTOCOL.md` and `PROTOCOL_CATALOGUE`, `Bindings.ts`, the `src/demo/` command, and a `CHANGELOG` entry.

## Trust

| Source | Trust | Notes |
|---|---|---|
| A plugin's `ctx.ui.register` | as trusted as the plugin (it already runs on the host) | still validated; limited to the allowed kinds, actions and sources |
| `config/ui/` | operator-trusted | same validator, same limits |
| Model, tool output, documents, attachments | **never a source** | they can fill a binding (as text) but can never create, change or order a contribution |

All text a manifest shows goes through the untrusted-text rules in `docs/APP.md` (React text or `Markdown`, never HTML). Links never take `javascript:`, `data:` or `file:`.

## Generated docs and refusals

The docs tool `ui_plugin_docs` and the scaffold's `CONTRACT.md` are generated from the tables above (`uiSlotCatalog()`, `UI_PROTECTED_BUILTINS`), so they cannot drift from the validator. A refusal for an unknown slot reads `plugin "x" names slot "y", which does not exist (nearby: ...; available: ...; did you mean "z"?)`; see docs/UI_PLUGINS.md, "Self-describing tools".

## Protected surfaces

Not slots, not replaceable, and no contribution may be placed so as to cover them: approval cards and their decision buttons (now in the composer's context menu), the composer's send and stop controls, error and permission surfaces, and the archived-session alert. A renderer for a tool's result (`chat.turn.part.tool`) replaces only the Input and Output body, never the approval card. Replacement is allowed for renderer slots only, and only by the plugin that owns the tool (so two plugins cannot claim one tool).

## Versioning

- `contract` is an integer for the manifest and bindings. The host serves the contract it implements; the app knows the highest it understands.
- An entry with `requires.contract` above what the app supports is skipped (the same stance as an unknown client action).
- Adding a slot, a kind, a binding or an allowed action is additive and bumps `contract` by one. Removing or changing one is a new `contract` with the old one served in parallel for one release.
- The app and the host may be different versions; both sides filter.

## Phases

0. **This spec**, reviewed. Add the `UiSlot` const and the guard.
1. **Registry core, app only.** `src/slots/`: `UiSlot`, `register`, `<Slot>`, `useSlot`, ordering, `when`, `requires`, namespaced ids, the error boundary per entry, the namespaced action registry beside `HANDLERS`. No plugins yet.
2. **Vertical slice through the server**, for two slots only: `app.nav.item` (from `RouteDef.nav`) and `chat.turn.assistant.actions`. The kernel `ui` registry, `ui.contributions.list`, change delivery, the validator, the demo backend, and the hot-reload BDD scenario. This proves the manifest path before more slots are moved.
3. **Declarative renderers**: `button`, `link`, `badge`, `key_value`, `table`, `markdown`, `panel`, then `form`; and `chat.turn.part.tool` with them.
4. **Migrate the remaining committed slots (built, 2026-12-10)** (`chat.turn.user.actions`, `chat.header.actions`, `settings.tab`), one at a time. Each is a behaviour-preserving refactor; the existing tests are the proof. Candidates are added on demand.
5. **Tests.** Registry unit tests (order and bands, `when`, `requires`, unregister, id collisions, error isolation); table-driven validator tests (one row per rule, as `AGENTS.md` asks); one BDD scenario that reloads a plugin and sees a slot change; a guard that every `UiSlot` in the committed table is used at a `<Slot>` and is documented.
6. **Later: code in the page.** A sandboxed iframe or a module with a relaxed CSP. It changes `tauri.conf.json` in two places: `script-src` for a module, and a new `frame-src` for an iframe (today `default-src 'self'` blocks both). It needs its own threat model and its own spec.

When a phase is built, the how-it-works text moves into `docs/APP.md` (the slots and renderers) and `docs/PLUGINS.md` (`ctx.ui`), and this spec's status says what was built.

## Decisions

Recommended answers; confirm or change before Phase 1.

1. **Manifest first, iframe later**: yes.
2. **Manifest sources**: the kernel `ui` registry fed by plugins, plus `config/ui/` for hand-edited files, each with its trust tier.
3. **Add or replace**: add for list slots; replace only for renderers, only by the owner of the tool. Protected surfaces never.
4. **Gating**: a per-entry `requires.scope`, not a blanket operator flag.
5. **First slots**: the committed six; `settings.tab` lands last.
6. **Open**: the allowlist of built-in actions a plugin may name, the allowlist of read-only badge methods, and the `form` schema subset. Each is a short list to decide with the first plugin that needs it.

## Risks

- **A manifest button is plugin-driven command execution.** Mitigated by the normal approval path and the protected set. Review this first.
- **Bindings leak untrusted text into actions.** Mitigated by the rule that tool-produced values are text and arguments only.
- **Contract drift between app and host.** Mitigated by `contract` on both sides and the skip-unknown rule.
- **Re-render and state loss on a hot refetch.** Stable keys (`<owner>/<id>`) and per-entry boundaries; check no entry holds state that a refetch should keep.
- **A registry shape that the manifest later outgrows.** Mitigated by Phase 2 proving two slots end to end before the other migrations.
