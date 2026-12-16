# Replacing the composer (slot `chat.composer`, contract 6)

Start with `ui_plugin_write { op: "scaffold", template: "composer" }`: it writes a working minimal composer (`templates/composer/` here is the same example). The entry is a `module` in the slot `chat.composer` with `priority: -10`, `replaces: "app/composer"` and `requires.contract: 6`, `requires.scope: []`.

## How the slot works

- `chat.composer` has cardinality `one` and is replaceable: the entry with the lowest `priority` wins (the built-in box is 0). If the module throws, renders nothing or is removed, the built-in box comes back.
- Protected and never replaced: `app/send`, `app/stop`, `app/approval`, `app/settings`. The approval card and the question form are drawn by the host above your box.

## `api.composer` (only in `chat.composer`, only on contract 6 or higher; otherwise `undefined`: check it)

| Member | Meaning |
|---|---|
| `sessionId`, `projectId` | The open chat and its project (`null` when there is none yet). |
| `send(text, { files? })` | Sends like the built-in box (same path; while a turn runs the message queues behind it). Returns a promise that rejects when the send fails. |
| `draft`, `setDraft(text)` | The text in the box. Plain reads; the host re-renders the module when it changes. |
| `busy` | A turn is running. |
| `stop()` | Stops the running turn. |
| `model` | `{ id, label }` of the model the session will use. Read only. |
| `attachments` | Files waiting: `{ name, size }[]`. |
| `addAttachments()` | Opens the host's file picker. |
| `removeAttachment(index)` | Drops one waiting file. |

## `api.chat` (any slot, contract 6 or higher; otherwise `undefined`)

`items` (the open conversation: `{ kind: "user" | "assistant" | "tool" | "error", id, text }`), `openSession(id)`, `back()`.

## Rules

- The draft lives in the host, keyed by session. It survives a plugin that is disabled or crashes, and the built-in box shows it. Do not keep the draft in your own state.
- Nothing in the API answers an approval or a question. Do not look for a way: the host does it.
- Do not guess member names. Anything not in the tables above does not exist; ask the parent instead of probing.

## Worked example

```tsx
import { Button, Textarea, defineUiModule } from "@agent-harness/ui-sdk";

export default defineUiModule((api) => function Composer() {
  const composer = api.composer;
  if (composer === undefined) return <div>Needs chat.composer on contract 6.</div>;
  return (
    <div className="flex gap-2 p-3">
      <Textarea value={composer.draft} onChange={(e: { target: { value: string } }) => composer.setDraft(e.target.value)} />
      {composer.busy ? <Button onClick={() => composer.stop()}>Stop</Button> : null}
      <Button disabled={composer.draft.trim() === ""} onClick={() => { const text = composer.draft; composer.setDraft(""); void composer.send(text); }}>Send</Button>
    </div>
  );
});
```

## Verify

1. `ui_plugin_read` op `validate` is `ok: true` (it builds and typechecks against the SDK).
2. `ui_plugin_write` op `install` with `status: "preview"` answers `application: "applied"`.
3. The app updates by itself; the person opens a chat: the new box is there; typing, Send and (while a turn runs) Stop work.
4. Disable the plugin (`ui_plugin_write` op `disable`): the built-in box returns with the same draft.
