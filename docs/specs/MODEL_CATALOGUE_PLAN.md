# Model catalogue: labs, providers, model cards and pricing

Status: **decision record; M1, M2 and M3 are done** (the notes below say where the code differs from the wording). The reference is OpenRouter's model card, fetched 2026-12-01 and kept in
[research/openrouter-model-card.md](research/openrouter-model-card.md) (every field, enumeration and example comes from there).
The app has no users: the old `config/models.yaml` format is replaced, not kept beside the new one.

## Decisions

1. Follow OpenRouter's standard: its field names and nesting, in snake_case in YAML (`AGENTS.md`), camelCase in code.
2. Two files directly under `config/`, replacing `config/models.yaml`:
   - `config/model_labs.yaml`: labs and their model cards, provider-free.
   - `config/model_providers.yaml`: providers (protocol, connection, defaults) and the offerings that name a card and override parts of it.
3. Vocabulary is the standard's: input modalities `text`, `image`, `file`, `audio`, `video` (our `document` becomes `file`); output
   modalities `text`, `image`, `audio`, `video`, `embeddings`. Open enum: an unknown value is kept and warned about.
4. The model card and the provider offering are different objects, as OpenRouter's `/models` and `/models/{id}/endpoints` are. The
   card holds `architecture`, `context_length`, `top_provider.max_completion_tokens`, `supported_parameters`, `default_parameters`,
   `reasoning`, `expiration_date`, `knowledge_cutoff`, an optional list `pricing`. The offering holds `context_length`,
   `max_completion_tokens`, `max_prompt_tokens`, `supported_parameters`, `pricing`, `discount`, `quantization`, `service_tier`,
   `supports_implicit_caching`. Architecture, `default_parameters`, `reasoning` and `expiration_date` live only on the card.
5. Prices belong on the offering. A card's model-level price is an aggregate in OpenRouter's data, not a lab fact.
6. Per-modality limits use the standard's typed descriptors (`{ type: image, supported_inputs: { formats, max_content_size_bytes } }`),
   enforced before the call when set; unset means unchecked.
7. What the standard is silent about goes under `extensions:` on the card: caching behaviour (`cache_after_tool_results`,
   `reasoning_replay`) and embedding detail (`max_inputs_per_call`, `mixed_inputs`, `normalize`, `purposes`). Embedding
   `dimensions` use the standard's own `ParameterDescriptor` grammar on the `embeddings` output modality.
8. Reasoning: the card's `reasoning` object (`mandatory`, `default_enabled`, `supported_efforts`, `default_effort`,
   `supports_max_tokens`). Efforts follow the standard (`max`, `xhigh`, `high`, `medium`, `low`, `minimal`, `none`); our `off` is
   the standard's `none`; `minimal` is added.
9. Pricing: decimal strings, USD per token; keys `prompt`, `completion`, `input_cache_read`, `input_cache_write`,
   `input_cache_write_1h`, `internal_reasoning`, `web_search`, `image`, `image_output`, `audio`, `audio_output`, `input_audio_cache`,
   `overrides`. Absent key = not priced separately (cache read and write fall back to `prompt`, reasoning to `completion`).
   `overrides` conditions: `min_prompt_tokens` (strictly greater), UTC window and days; later entries win per key; an entry with an
   unknown condition field is skipped. `discount` multiplies by `1 - discount`. Reasoning tokens bill at `internal_reasoning` when it
   exists, else `completion`. Image pricing is applied only when set explicitly (the public unit is ambiguous). A model with no
   pricing stays unpriced.
10. An import script (`examples/ImportOpenRouter.ts`) writes cards and offerings from OpenRouter's public API.

## Shapes

See the example files the work produces (`config/model_labs.yaml`, `config/model_providers.yaml`), which are the source of truth.
In outline, a card:

```yaml
labs:
  - id: anthropic
    name: Anthropic
    models:
      - id: claude-sonnet-5-5
        name: Claude Sonnet 5.5
        context_length: 1000000
        architecture: { input_modalities: [text, image, file], output_modalities: [text], tokenizer: Claude }
        top_provider: { max_completion_tokens: 128000 }
        supported_parameters: [tools, tool_choice, temperature, top_p, max_tokens, stop, structured_outputs, reasoning]
        reasoning: { mandatory: true, supported_efforts: [high, medium, low], default_effort: medium }
        extensions: { caching: { cache_after_tool_results: true, reasoning_replay: true } }
```

and an offering:

```yaml
providers:
  - id: bedrock-eu
    protocol: bedrock_converse
    connection: { region: eu-west-1 }
    models:
      - id: eu.anthropic.claude-sonnet-5-5
        lab_model: anthropic/claude-sonnet-5-5
        key: sonnet55
        pricing: { prompt: "0.000003", completion: "0.000015" }
```

Merge rule (`resolve()`, unchanged in spirit): lab card, then the provider's `model_defaults`, then the offering's overrides.
Modalities, formats and supported parameters may only narrow; numbers, defaults and prices are replaced by the later layer.

## Packages

| # | Package | Touches |
|---|---|---|
| M1 | Capabilities and catalogue vocabulary: `media` to `input_modalities`, `document` to `file`, `kinds` to `output_modalities` (`embeddings`), typed modality limits and their gate, finer `supported_parameters`, the `reasoning` object and `minimal`, card and offering attributes | `packages/core` and every user of the old names |
| M2 | Pricing module: decimal parsing, overrides, discount, cost from usage | new files in `packages/core/src/models` |
| M3 | The two files, their parser, the catalogue and provider plugins by `protocol`, labs in `RegistryCatalogue`, pricing attached to cards and offerings and cost wired into usage records, migration of the current rows, removal of `models.yaml`, the import script, docs | kernel-side plugins, `config/`, sessions usage |

M1 and M2 ran in parallel; M3 started when both were merged.

## M1 notes (done)

Where the code differs from the plan's wording, on purpose: `limits` has no `text` entry, because the text limit is the
context window `input.maxTokens` and is kept in one place (`textLimits()` reads it); the standard's `default` of the embedding
`dimensions` descriptor stays in the catalogue's `defaults.dimensions` (`dimensionsDescriptor()` joins them); the gate checks
`temperature`, `top_p`, `tools` and `response_format`/`structured_outputs` against `input.parameters`, the settings that were
checked before, so no existing model behaves differently; `maxSeconds` and `maxPages` are carried but not checked (the bytes do
not tell them). An image over a limit is skipped by `embeddingInputsOf` as `unsupported_media` when its format is not listed and
as `over_limit` when it is too large or beyond `maxItems`.

## M3 notes (done)

The two files, their parser (`core/models/File.ts`, protocol-neutral), the plugins by `protocol`, labs in `RegistryCatalogue`, pricing on cards and
offerings, cost wiring, the migration, the importer and the docs are in. `config/models.yaml`, `ModelRow`, `parseModelCatalogue`, `bedrockModelOf` and
`AGENT_HARNESS_MODELS` are gone; the env vars are `AGENT_HARNESS_MODEL_LABS` and `AGENT_HARNESS_MODEL_PROVIDERS`. Where the code differs from the
wording above, on purpose:

- **Text characters.** `input.limits.text = { maxChars }` (the standard's `max_prompt_length`, unit character) was added: partial, strict and narrow-only
  like the other limits, refused before the call in the gate (`text <n> characters (at most <max>)`), and `chunkText` takes `maxChars`
  (`embeddingInputsOf` passes the model's). This replaces the M1 note that `limits` has no `text` entry; `input.maxTokens` is still the text window.
- **Cards are `<lab>/<card id>`.** `AiLabModel.id` is namespaced by its lab, so two labs may name a card alike; a provider's `lab_model` is that id.
- **Extensions.** `extensions.caching` also carries `cache_points` (the flag that tells Grok from GLM 5.3), which the standard has no spelling for.
- **`overrides`** is a snake_case mirror of the settings (`input`, `output`, `defaults`); a field given both on an offering row and in `overrides` is an
  error. What a call asks for unless told otherwise (`defaults.max_output_tokens`) is a provider `model_defaults.overrides` (8,192 on Bedrock), an offering
  overrides it (DeepSeek's 8,000).
- **Unknown values** of the open enums are kept out of the capabilities and reported in `ModelFiles.warnings`; core's enums stay closed.
- **Protocol names** are snake_case on the wire: `BEDROCK_CONVERSE` is now `bedrock_converse`.
- **Providers.** A plugin row is just `module` and `enabled` (the Bedrock `profile` is the connection's). With no providers file a process has the
  built-in `ollama`, `bedrock-eu` and `bedrock-us`; with one, the file is the catalogue. `OLLAMA_BASE_URL` and `OLLAMA_CONTEXT_LENGTH` replace the
  connection of the provider called `ollama`.
- **Cost.** The loop has a pricer port (`IAiPricer`); the offering's pricing prices a message (`sessions/Usage.ts`, `docs/PRICING.md`). The
  tenant price list that once came second was removed.
- **Prices.** None is shipped: no public price was fetched for this change, so every model is unpriced.
- **Importer.** `examples/ImportOpenRouter.ts` prints the endpoint's price on the offering and none on the card; it chooses the first endpoint or `--tag`.
- **Embedding rows** carry the figures measured in docs/specs/reports/LIVE_BEDROCK_CHECK.md (Titan multimodal's text window is the empirical 100, not the card's 128;
  Cohere v4 is text only because the binding sends texts only), and `cohere.embed-english-v3` has a row.
