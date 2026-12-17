# A Settings tab

Context: the person wants a tab in Settings.

Slot `settings.tab` takes only `panel`. The tab shows the panel's `title` and blocks; it takes no `key` and no bindings.

```json
{ "id": "my-plugin.settings", "slot": "settings.tab", "order": 900, "kind": "panel", "title": "My plugin",
  "blocks": [{ "kind": "markdown", "text": "Notes for this plugin." }] }
```
