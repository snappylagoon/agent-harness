# A pane of the dock (slot `app.pane`, contract 7), and replacing a built-in pane (contract 8)

Start with `ui_plugin_write { op: "scaffold", template: "module" }`, then edit `ui.plugin.json`: the entry is a `module` in the slot `app.pane`, `requires.contract: 7` (a pane of its own) or `8` (a pane with `replaces`), `requires.scope: []`. A person opens a pane of its own from the command palette ("Open plugin pane: <title>").

## Replacing a built-in pane kind (`replaces`, contract 8)

`"replaces": "chat" | "terminal" | "browser" | "tasks"` (nothing else is accepted). The app then draws YOUR component for every new pane of that kind and for panes restored from a saved layout; the layout keeps the kind, so nothing is lost. It is not listed as a pane to open. Rules:

- Several plugins replacing one kind: the first by `order` (then by id) is used, the others are ignored and the Extensions screen says so.
- The built-in is back, with the pane's own state (session, terminal id, address), when the plugin is turned off, in safe mode, or after it crashes (it crashes once: the built-in is drawn at once; three crashes turn the plugin off).
- Do not use `hidden` or `priority` on a pane entry.

## `api.pane` (only in `app.pane`)

| Member | Meaning |
|---|---|
| `id`, `kind` | This pane in the layout, and its kind (`browser`, ...). |
| `sessionId` | The session of a `chat` or `tasks` pane (its feed stays open while you draw). |
| `terminalId` | The terminal of a `terminal` pane. |
| `url`, `setUrl(url)` | The address of a `browser` pane (the built-in shows it when the plugin goes away). |
| `state.get()`, `state.set(value)` | JSON kept per entry, at most 64000 characters. |
| `setTitle(text)`, `close()` | The tab title (60 characters), and close this pane. |

Check `api.pane` before use. Do not guess other members.

## Worked example (a browser pane with a visible label)

```json
{ "slot": "app.pane", "order": 1, "kind": "module", "title": "My browser", "entry": "module.js", "replaces": "browser", "requires": { "contract": 8, "scope": [] } }
```

```tsx
import { defineUiModule } from "@agent-harness/ui-sdk";

export default defineUiModule((api) => function Pane() {
  return <div data-my-browser="">My browser pane: {api.pane?.url ?? "no address"}</div>;
});
```

## Verify

`ui_plugin_read` op `validate` is `ok: true`; `ui_plugin_write` op `install` with `status: "preview"` answers `application: "applied"`; the person sees the plugin in a pane of that kind; `ui_plugin_write` op `disable` brings the built-in back with the same address.
