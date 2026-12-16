# A code module (level 2)

Start with `ui_plugin_write { op: "scaffold", template: "module" }`. The folder holds `ui.plugin.json` (contract 5, one entry `<id>.panel` of kind `module`, `entry: "module.js"`, `requires.scope: []`), `package.json` and `src/index.tsx`; `templates/module/` here is the same example. Module entries need `requires.contract` 5 or higher (the host contract is now 6, add-only); a composer module that uses `api.composer` declares 6: `references/composer.md`.

## Which slot

Set the entry's `slot` to what the person asked for; the scaffold's default (`app.nav.item`, a screen) is only a start.

| The person wants | Slot |
|---|---|
| A thing that floats above every screen and that they can move (a timer, a note, a widget): "drag", "float", "always visible" | `app.floating` (the host owns the drag handle and the saved place; set `default_position` and `width`) |
| A column beside the chat (a file explorer, an outline, a list) | `app.sidebar.right` |
| Their own chat input in place of the app's (it must keep a text box and a Send button) | `chat.composer` |
| Something next to the chat messages | `chat.aside` |
| A whole screen from the navigation | `app.nav.item` |
| A tab in Settings | `settings.tab` |

In `app.floating` the host draws the frame and the `Move <title>` handle and keeps the place: render only the content, with no `position: fixed`, no own drag code and no `z-index` (a second handle of your own covers the host's and breaks the move).

### A composer (`chat.composer`)

It must really send: a toast that says "Sent" is not a send. Add `"turns:run"` to the entry's `requires.scope`, read the session id from the page address (`location.hash` is `#/sessions/<id>`), and call `api.client.turns.start({ sessionId, message: text })` (`api.client.turns.cancel({ turnId })` stops a turn). Keep a text box, a Send button and the draft the person typed.

### A file tree (`app.sidebar.right`)

List a folder with `api.client.files.tree({ sessionId })`: it needs no scope and answers `{ roots: [{ name, path }] }` (the folders the chat may see: its working folder and the folders given to it; in a project chat `projectId` instead of `sessionId` gives the project's repos). With `path` (an absolute path from an earlier answer) it answers `{ path, entries: [{ name, path, kind: "dir" | "file" | "link", size? }], truncated }`, folders first. It never reads file content and refuses a path outside the roots. The session id is in `location.hash` (`#/sessions/<id>`); the host mounts the module again when another chat opens, but a module that keeps its own state should also listen to `hashchange`. Build the tree with `role="tree"`, rows with `role="treeitem"` (`aria-expanded` on folders), one row tabbable and the arrow keys moving between rows; load a folder's children when it opens.

## The source

`src/index.tsx` has a default export: a factory `(api) => component or element`, written with `defineUiModule`.

```tsx
import { Button, defineUiModule } from "@agent-harness/ui-sdk";
import { useState } from "react";

export default defineUiModule((api) => function Hello() {
  const [count, setCount] = useState(0);
  return <Button onClick={() => { setCount(count + 1); api.toast("Hello"); }}>Hello ({count})</Button>;
});
```

- Components come from `@agent-harness/ui-sdk` (Button, Card, Input, Badge, ...); React and the JSX runtime are the app's own, not bundled.
- `api.client`: only the methods whose scope is in `requires.scope` (add the scope to the entry, for example `["history:read"]`). Any other method throws an error that names the scope. `public` and `*` methods need no declaring.
- `api.store` keeps small state of the plugin, `api.toast(text)` shows a message, `api.navigate(path)` moves the app.
- Style with the theme variables (`var(--background)`, Tailwind classes the app already uses), never literal colours. A `module.css` is plain CSS: Tailwind classes that the app does not use are not generated.

## Never import

`@agent-harness/client-sdk`, `@tauri-apps/*`, `react-dom`, `node:*`, and never read `window.__TAURI_INTERNALS__`. The build refuses them with a message that says what to use instead.

## Build and check

`ui_plugin_read { op: "validate", folder }` builds `module.js` (and `module.css`) into the folder in a child `bun` process (60 s) and typechecks `src/` against the SDK. Fix every problem sentence and call again. If it says Bun is missing, tell the person; do not install it silently.

## Limits

One `.js` file (and one `.css`) of at most 1 MB each, 200 files, 5 MB in all. A module is not sandboxed: it shares the page, and an infinite loop freezes the app. Three crashes turn it off. Install with status `preview` first, let the person look in the desktop app, then `active`.
