# Replacing the composer (slot `chat.composer`, contract 6)

Context: the person wants their own chat input box. Your module replaces the built-in one. If it fails, the built-in box comes back.

Start with `ui_plugin_write { op: "scaffold", template: "composer" }`. It writes a working minimal composer. `templates/composer/` here is the same example. The entry is a `module` in slot `chat.composer` with `priority: -10`, `replaces: "app/composer"`, `requires.contract: 6` and `requires.scope: []`.

## How the slot works

- `chat.composer` has cardinality `one` and is replaceable. The entry with the lowest `priority` wins (the built-in box is 0).
- If the module throws, renders nothing or is removed, the built-in box comes back.
- These are protected and never replaced: `app/send`, `app/stop`, `app/approval`, `app/settings`. The host draws the approval card and the question form above your box.

## `api.composer`

It exists only in `chat.composer` and only on contract 6 or higher. Otherwise it is `undefined`: check it.

| Member | Meaning |
|---|---|
| `sessionId`, `projectId` | The open chat and its project (`null` when there is none yet). |
| `send(text, { files? })` | Sends like the built-in box. While a turn runs, the message queues behind it. Returns a promise. It rejects when the send fails. |
| `draft`, `setDraft(text)` | The text in the box. The host draws the module again when it changes. |
| `busy` | A turn is running. |
| `stop()` | Stops the running turn. |
| `model` | `{ id, label }` of the model the session will use. Read only. |
| `attachments` | Files that wait: `{ name, size }[]`. |
| `addAttachments()` | Opens the host's file picker. |
| `removeAttachment(index)` | Drops one waiting file. |

## `api.chat`

It exists in any slot, on contract 6 or higher. Otherwise it is `undefined`. Members: `items` (the open conversation: `{ kind: "user" | "assistant" | "tool" | "error", id, text }`), `openSession(id)`, `back()`.

## Rules

- The host keeps the draft, per session. It survives a disabled or crashed plugin, and the built-in box shows it. Do not keep the draft in your own state.
- Nothing in the API answers an approval or a question. The host does it. Do not look for a way.
- Do not guess member names. Anything not in the tables does not exist. Ask the parent instead of probing.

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

1. `ui_plugin_read` op `validate` is `ok: true`. It builds and typechecks against the SDK.
2. `ui_plugin_write` op `install` with `status: "preview"` answers `application: "applied"`.
3. The app updates by itself. The person opens a chat and sees the new box. Typing, Send and (while a turn runs) Stop work.
4. `ui_plugin_write` op `disable`: the built-in box returns with the same draft.
