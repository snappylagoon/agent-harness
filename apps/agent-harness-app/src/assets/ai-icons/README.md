# AI icons

The SVG files in this folder and `manifest.json` are written by `bun run icons:sync` (`scripts/SyncAiIcons.ts`). Do not edit them by hand: run the sync again. One exception: `antigravity.svg` (source `hand-made` in `manifest.json`) was drawn by hand because the agents that built it had no network (docs/AI_ICONS.md, "Harnesses"); replace it with a downloaded icon when one exists.
How it works: [docs/AI_ICONS.md](../../../../../docs/AI_ICONS.md).

## Sources

| Source | What | URL |
|---|---|---|
| models.dev | the logo of every provider id of its `api.json` | `https://models.dev/logos/<provider-id>.svg` |
| OpenRouter | the brand icon of a lab or provider slug that has no models.dev icon; the optional `<slug>-mono` variant is stored as `<key>.mono.svg` | `https://openrouter.ai/images/icons/brands/<slug>.svg` |

## Licence and trademarks (REVIEW BEFORE SHIPPING)

- The icons are the logos of third parties. They are trademarks of their owners. Showing one says which lab or provider serves a model; it does not say that the owner endorses this app.
- models.dev: the repository (`github.com/sst/models.dev`, also reached as `github.com/anomalyco/models.dev`) has a `LICENSE` file, read from `raw.githubusercontent.com` on the `dev` branch: the MIT licence, "Copyright (c) 2025 models.dev". Its README says the logos are stored in the repository as SVG files and are served at `/logos/{provider}.svg`. What was NOT verified: MIT covers the code and data the authors wrote. It does not give a right to a company's trademark, and the logos were contributed per provider; no per-logo licence is stated. The user must decide whether this use is acceptable.
- OpenRouter: the terms of use of OpenRouter for reusing the icons under `/images/icons/` were NOT verified. These paths are not a documented API. The user must review the terms before shipping the OpenRouter-sourced icons (the files whose `source` is `openrouter` in `manifest.json`), or remove them.

## Gaps

Ids the app may meet that have no icon on either site; the mark keeps the letter: `litellm`, `llamacpp`, `vllm`, `replicate`, `01-ai`. The sync's own `missing` list in `manifest.json` holds the rest.
