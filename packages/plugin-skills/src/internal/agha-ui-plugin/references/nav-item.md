# A nav item

Context: the person wants a link or a screen in the side navigation.

Slot `app.nav.item` takes `link` and `panel`. A link needs a `route` (an app path such as `/settings`) or an `https` `url`, not both. A panel in this slot is a screen of its own.

```json
{ "id": "my-plugin.docs", "slot": "app.nav.item", "order": 910, "kind": "link", "label": "Docs", "icon": "book-open", "url": "https://example.com/docs" }
```

`order` sorts the list (0 to 100000); leave a gap. `icon` is one of the lucide names the validator lists when you name a wrong one.
