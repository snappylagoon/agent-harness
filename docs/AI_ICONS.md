# AI icons

The app shows the icon of a lab, a provider or a model wherever it names one (the places are listed under "Where it shows"). The icons are
downloaded once by a script and committed; the app never fetches an icon at run time (models.dev answers `Cache-Control: max-age=0`).

## Sources

| Source | What | URL |
|---|---|---|
| models.dev | one logo per provider id of `api.json` (about 330 providers, 320 with a real logo) | `https://models.dev/logos/<provider-id>.svg` |
| OpenRouter | the brand icon of a lab (the part of a model id before the slash) or a provider slug that models.dev lacks; a `<slug>-mono` variant is kept as `mono` | `https://openrouter.ai/images/icons/brands/<slug>.svg` |

A model has no icon of its own: it takes the icon of its lab (its maker), and a provider the icon of the provider. models.dev answers an unknown id with HTTP 200 and a default icon,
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

`aiIconFor({ provider, lab, modelId, family, scope })` (`features/models/AiIcons.ts`) answers a manifest entry or null; the caller draws its own fallback. Every id is lower case,
without a leading `~`, and goes through three steps: the manifest aliases (`x-ai` to `xai`), then `ID_RULES` in the same file (the ids this app and its hosts spell
differently: `bedrock`, `bedrock-eu`, `bedrock-us`, `bedrock-eu-north` to `amazon-bedrock`, `vertex` to `google-vertex`, `azure-openai` to `azure`, `moonshot` to `moonshotai`, `gemini` to `google`, ...).
The two tables of that file are the only place to add a spelling.

| Candidate | Where it comes from |
|---|---|
| provider | `provider`, and the provider of an address `<provider>:<model>` (a provider id has no dot and no slash, so the colon of `meta.llama3-70b-v1:0` is not a separator) |
| lab | `lab`, then a lab inside the model id, then `family`, then the family of the name |
| lab inside the model id | the part before the slash (`anthropic/claude-x`, `~openai/gpt-x`), or the dotted segments before the model's own name without a region prefix: `eu.anthropic.claude-*`, `us.meta.llama*`, `amazon.nova-*`, `mistral.*`, `deepseek.*`, `openai.gpt-oss*`, `zai.glm*`, `qwen.*`, `moonshot.*`, `global.xai.grok*` |
| family of the name | `FAMILY_RULES`: claude, gpt, o1/o3/o4, gemini, gemma, llama, mistral and kin, qwen, deepseek, glm, kimi, grok, nova, titan, command, phi, jamba, minimax, sonar, nemotron, granite, ernie, hunyuan, doubao, mimo, palmyra |

### Harnesses

A subscription harness (`claude_code`, `codex`, `grok`, `antigravity`; Settings > Harnesses, docs/HARNESSES.md) is looked up as a provider id. `ID_RULES` maps `claude_code` to `anthropic`, `codex` to `openai` and `grok` to `xai`, so these three show their vendor's icon from the manifest. `antigravity` has no models.dev or OpenRouter icon: `antigravity.svg` is a small icon drawn by hand and listed in `manifest.json` with source `hand-made` (valid by the same rules: under 64 KB, no script, no external reference). It was added by hand because the agents that built the page had no network. `bun scripts/SyncAiIcons.ts --check` accepts it. A full `icons:sync` rewrites the folder from the two sites and would remove it: add the file and the row again afterwards (or replace it with a downloaded icon).

### Provider or lab

`scope` says what the icon stands for. This is the rule, and every place below follows it.

| Row shows | scope | Icon |
|---|---|---|
| a provider (a provider list row, a provider group heading or filter chip, the Provider column) | `provider` | the provider only; never the lab |
| a model (a model row, a model name in a table, the model of a session or an agent) | `lab` | the maker only; never the provider |
| a provider model (a model as a provider serves it: `bedrock-eu:eu.anthropic.claude-haiku-5-5`, `openrouter:openai/gpt-x`) in a text row | `lab` | the maker's icon, the provider stays in the text |
| a provider model with a Provider column (the Provider models table) | both | the maker's icon on the id, the provider's icon in the Provider column |
| unscoped | none | the maker first, then the provider (the closed model button, which names a model) |

A provider mark on top of the maker's icon (a badge in its corner) was not used: at 12 to 16 px the second mark is not legible. When no id gives an icon, the mark keeps its tile and draws the first
letter of the name (`data-letter`, drawn by CSS, so it is not text of the page). The tile never changes size, so a list stays aligned.

## Where it shows

`AiMark` (a tile with the icon or the letter; `md` is 20 px, `sm` is 16 px), `AiLabelled` (a mark and a name in one nonwrapping line), `ModelText` (a model address as text) and `AiIcon` (the image
alone) are in `features/models/AiIcon.tsx`. A place reuses them; none copies the markup. A decorative mark is `aria-hidden`: the name is always written beside it. A black logo is inverted in the dark theme.

| Place | Shows | Icon |
|---|---|---|
| composer model button, session settings dialog | the chosen model | lab, `md` |
| model picker rows (composer popover, the model fields of Settings, executors, agents) | a model | lab, `md` |
| model picker group headings, and filter chips of the popover | a provider | provider, `sm` (a form's chip row has none: it sizes the panel; the overflow list of the chip row shows them in both) |
| Settings, Models: Models view (name, Lab column), card grid | model, lab | lab |
| Settings, Models: Providers view | provider | provider |
| Settings, Harnesses: each row | a harness | provider lookup of the harness id (vendor icon; `antigravity` hand-made) |
| Settings, Models: Provider models view | provider model, Provider column | lab on the id, provider in the column |
| Settings, Models: the detail dialog title | a row | provider row: provider; else lab |
| Settings, Agents: Model column and card | the agent's model | lab |
| Settings, Sessions, Operations: executor decision model select | a model | lab, in the list and in the closed button |
| Settings, Sessions, Archived: Model column | the session's model | lab |
| Sessions list, new-session screen, new-session dialog menu | the session's model | lab |
| sidebar session rows | the session's model | lab, `sm` |
| sub-agent rows | the model of the sub-agent | lab, bare icon |
| Models and usage: models table, usage report grouped by the `model` label | a model | lab |

No icon, by design: a sentence or a string made of several parts (the default chain sentence of an executor, the sub-agent detail line, the turn separator, the context meter tooltip, the
message details dialog, the archived details dialog), a free text field (the provider order of an executor), a form title, and the Voice and Files tabs, whose models are local speech and embedding
models and not a lab or a provider of this catalogue. A native select (the one in the operation options) cannot hold an image.

### Gaps

Ids with no icon on models.dev or OpenRouter (the mark keeps the letter): `litellm`, `llamacpp`, `vllm`, `replicate`, `01-ai`, and the `missing` list of the manifest (for example `sao10k`,
`thedrummer`, `aion-labs`, `cognitivecomputations`). Every provider and lab of the shipped `config/` has an icon.

## Licence

The icons are third-party trademarks. See `apps/agent-harness-app/src/assets/ai-icons/README.md`: models.dev is MIT, OpenRouter's terms for reusing
its icons were not verified. Review both before shipping.

## Files and bundling

The icon files are reached with `new URL("../../assets/ai-icons/<file>", import.meta.url)` in `AiIcon.tsx`: Vite bundles every matching file as a hashed asset, and under `bun test` it is a plain file URL.
`import.meta.glob` is Vite only and breaks every bun test that imports the component: do not use it there.
