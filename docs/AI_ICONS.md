# AI icons

The app shows the icon of a lab, a provider or a model (today: the mark in the model picker and in the composer's model button). The icons are
downloaded once by a script and committed; the app never fetches an icon at run time (models.dev answers `Cache-Control: max-age=0`).

## Sources

| Source | What | URL |
|---|---|---|
| models.dev | one logo per provider id of `api.json` (about 330 providers, 320 with a real logo) | `https://models.dev/logos/<provider-id>.svg` |
| OpenRouter | the brand icon of a lab (the part of a model id before the slash) or a provider slug that models.dev lacks; a `<slug>-mono` variant is kept as `mono` | `https://openrouter.ai/images/icons/brands/<slug>.svg` |

A model has no icon of its own: it takes the icon of its provider or its lab. models.dev answers an unknown id with HTTP 200 and a default icon,
so the sync compares the content hash with the answer for a nonexistent id and drops the default. An OpenRouter path is not a documented API: a 404,
an HTML page or any other content type than `image/svg+xml` is a miss.

## Sync

```
bun run icons:sync            # download, validate, write apps/agent-harness-app/src/assets/ai-icons/
bun scripts/SyncAiIcons.ts --check   # no download: the manifest against the files on disk; exit 1 on drift
```

The script prints a line per step and every 25 items with the elapsed seconds, and `STALE: <step>` (exit 1) when nothing moved for 2 minutes or the
run took over 8 minutes. A request times out after 20 s and is retried twice. A file is kept only if it is an SVG under 64 KB with no `script`,
`foreignObject`, event attribute, external `href` or `url()`; otherwise it is rejected (never edited) and listed on the output. The logic is in
`scripts/ai-icons/Lib.ts` (no network, tested offline), the hand-written alias table in `scripts/ai-icons/Aliases.ts`.

## Manifest

`manifest.json` (sorted keys, no timestamps) holds:

- `icons`: canonical key (the models.dev provider id, or the OpenRouter slug) to `{ file, source, sourceId, monochrome?, mono? }`. `monochrome` is set when every colour of the file is black or near black: the app inverts such an icon in the dark theme.
- `aliases`: an OpenRouter slug or provider id to a key (`x-ai` to `xai`, `meta-llama` to `meta`, `mistralai` to `mistral`, `bedrock-eu` to `amazon-bedrock`). A row of the table is kept only if its target has an icon.
- `missing`: ids that are known and have no icon on either site.

## Lookup

`aiIconFor({ provider, lab, modelId, family })` (`features/models/AiIcons.ts`) answers the first hit of: the provider, the lab, the provider of the
address `<provider>:<model>`, a lab inside the model part (`anthropic/...`, or `eu.anthropic....` without the region prefix), the family. Each id is lower
case, without a leading `~`, with the alias applied. No hit answers null and the caller draws its own fallback. `AiIcon` draws the image
(decorative unless it has a `label`); `Mark` in the model picker uses it and keeps the letter when there is no icon.

## Licence

The icons are third-party trademarks. See `apps/agent-harness-app/src/assets/ai-icons/README.md`: models.dev is MIT, OpenRouter's terms for reusing
its icons were not verified. Review both before shipping.
