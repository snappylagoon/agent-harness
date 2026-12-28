# A pane of the dock (slot `app.pane`, contract 7), and replacing a built-in pane (contract 8)

Context: the person wants their own pane in the dock, or a replacement for the chat, terminal, browser or tasks pane.

Start with `ui_plugin_write { op: "scaffold", template: "module" }`. Then edit `ui.plugin.json`. The entry is a `module` in slot `app.pane` with `requires.scope: []` and `requires.contract` 7 (a pane of its own) or 8 (a pane with `replaces`). A person opens a pane of its own from the command palette ("Open plugin pane: <title>").

## Replacing a built-in pane kind (`replaces`, contract 8)

`"replaces"` is `"chat"`, `"terminal"`, `"browser"` or `"tasks"`. Nothing else is accepted.

The app then draws YOUR component for every new pane of that kind. It also does so for panes restored from a saved layout. The layout keeps the kind, so nothing is lost. The pane is not listed as a pane to open.

- Several plugins can replace one kind. The first by `order` (then by id) is used. The others are ignored, and the Extensions screen says so.
- The built-in pane comes back, with its own state (session, terminal id, address), when the plugin is turned off, in safe mode, or after it crashes. After one crash the built-in is drawn at once. Three crashes turn the plugin off.
- Do not use `hidden` or `priority` on a pane entry.

## `api.pane` (only in `app.pane`)

| Member | Meaning |
|---|---|
| `id`, `kind` | This pane in the layout, and its kind (`browser`, ...). |
| `sessionId` | The session of a `chat` or `tasks` pane. Its feed stays open while you draw. |
| `terminalId` | The terminal of a `terminal` pane. |
| `url`, `setUrl(url)` | The address of a `browser` pane. The built-in shows it when the plugin goes away. |
| `state.get()`, `state.set(value)` | JSON kept per entry. At most 64000 characters. |
| `setTitle(text)`, `close()` | The tab title (60 characters), and close this pane. |

Check `api.pane` before you use it. Do not guess other members.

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

1. `ui_plugin_read` op `validate` is `ok: true`.
2. `ui_plugin_write` op `install` with `status: "preview"` answers `application: "applied"`.
3. The person sees the plugin in a pane of that kind.
4. `ui_plugin_write` op `disable` brings the built-in back with the same address.
