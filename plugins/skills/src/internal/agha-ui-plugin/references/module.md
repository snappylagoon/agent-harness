# A code module (level 2)

Context: you build a UI plugin that needs its own React code. The scaffold gives you a working example.

Start with `ui_plugin_write { op: "scaffold", template: "module" }`. The folder holds `ui.plugin.json`, `package.json` and `src/index.tsx`. `templates/module/` here is the same example.

The manifest has contract 5, one entry `<id>.panel` of kind `module`, `entry: "module.js"` and `requires.scope: []`. A module needs `requires.contract` 5 or higher. The host contract is now 6 (add-only). A composer that uses `api.composer` declares 6: see `references/composer.md`.

## Which slot

Set the entry's `slot` to what the person asked for. The scaffold default (`app.nav.item`, a screen) is only a start.

| The person wants | Slot |
|---|---|
| Something that floats above every screen and that they can move (timer, note, widget): "drag", "float", "always visible" | `app.floating` (set `default_position` and `width`) |
| A column beside the chat (file explorer, outline, list) | `app.sidebar.right` |
| Their own chat input instead of the app's (keep a text box and a Send button) | `chat.composer` |
| Something next to the chat messages | `chat.aside` |
| A whole screen from the navigation | `app.nav.item` |
| A tab in Settings | `settings.tab` |

In `app.floating` the host draws the frame and the `Move <title>` handle, and keeps the place. Render only the content. Do not use `position: fixed`, your own drag code or `z-index`. A second handle covers the host's and breaks the move.

### A composer (`chat.composer`)

It must really send. A toast that says "Sent" is not a send.

1. Add `"turns:run"` to the entry's `requires.scope`.
2. Read the session id from the page address (`location.hash` is `#/sessions/<id>`).
3. Call `api.client.turns.start({ sessionId, message: text })`. `api.client.turns.cancel({ turnId })` stops a turn.
4. Keep a text box, a Send button and the draft the person typed.

### A file tree (`app.sidebar.right`)

- `api.client.files.tree({ sessionId })` needs no scope. It answers `{ roots: [{ name, path }] }`: the folders the chat may see. In a project chat, use `projectId` instead of `sessionId` to get the project's repos.
- With `path` (an absolute path from an earlier answer) it answers `{ path, entries: [{ name, path, kind: "dir" | "file" | "link", size? }], truncated }`. Folders come first.
- It never reads file content. It refuses a path outside the roots.
- The session id is in `location.hash`. The host mounts the module again when another chat opens. A module with its own state should also listen to `hashchange`.
- Build the tree with `role="tree"` and rows with `role="treeitem"` (`aria-expanded` on folders). One row is tabbable. Arrow keys move between rows. Load a folder's children when it opens.

## The source

`src/index.tsx` has a default export: a factory `(api) => component or element`, made with `defineUiModule`.

```tsx
import { Button, defineUiModule } from "@agent-harness/ui-sdk";
import { useState } from "react";

export default defineUiModule((api) => function Hello() {
  const [count, setCount] = useState(0);
  return <Button onClick={() => { setCount(count + 1); api.toast("Hello"); }}>Hello ({count})</Button>;
});
```

- Components come from `@agent-harness/ui-sdk` (Button, Card, Input, Badge, ...). React and the JSX runtime are the app's own. They are not bundled.
- `api.client` has only the methods whose scope is in `requires.scope` (for example `["history:read"]`). Any other method throws an error that names the scope. `public` and `*` methods need no scope.
- `api.store` keeps small state of the plugin. `api.toast(text)` shows a message. `api.navigate(path)` moves the app.
- Style with the theme variables (`var(--background)`) and Tailwind classes the app already uses. Never use literal colours. A `module.css` is plain CSS: Tailwind classes the app does not use are not generated.

## Never import

`@agent-harness/client-sdk`, `@tauri-apps/*`, `react-dom`, `node:*`. Never read `window.__TAURI_INTERNALS__`. The build refuses them and says what to use instead.

## Build and check

`ui_plugin_read { op: "validate", folder }` builds `module.js` (and `module.css`) into the folder in a child `bun` process (60 s). It also typechecks `src/` against the SDK. Fix each problem and call again. If Bun is missing, tell the person. Do not install it silently.

## Limits

- One `.js` file and one `.css` file, at most 1 MB each. At most 200 files and 5 MB in all.
- A module is not sandboxed. It shares the page. An infinite loop freezes the app. Three crashes turn it off.
- Install with status `preview` first. Let the person look in the desktop app. Then install `active`.
