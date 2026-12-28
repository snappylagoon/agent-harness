# A panel

Context: the person wants a block of data or a form, with no code.

A panel holds 1 to 10 blocks: `key_value` (rows of label and value), `table` (columns and rows), `markdown` (text), `form` (fields and a `submit` action).

```json
{ "id": "my-plugin.panel", "slot": "app.nav.item", "order": 900, "kind": "panel", "title": "Status",
  "blocks": [{ "kind": "table", "columns": ["Name", "State"], "rows": [["a", "ok"]] }] }
```

An action is `{ "type": "app", "id": "open_settings" }` or `{ "type": "command", "name": "..." }` (a command runs in a session, through the commands' own approval). Text may use only the bindings the slot offers (`${session.id}`); the validator names the others.
