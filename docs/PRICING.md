# Pricing

What a call cost, from a price list, a usage and a time. Code: `packages/core/src/models/Pricing.ts`. Spec: decision 9 of
`docs/specs/MODEL_CATALOGUE_PLAN.md`; the standard it follows: `docs/specs/research/openrouter-model-card.md` (section 1.2, 2, 5).

## The price list

`AiPricingSchema` (camelCase) and `parsePricing(raw)` (the standard's snake_case record). Prices are plain decimal
strings of USD: per token, except `web_search` (per search), `image` and `image_output` (per image), `request` (per
request). The exact string is kept. Rejected: negatives, exponents (`1e-7`), signs, spaces, numbers, more than 24 decimals.

Keys: `prompt`, `completion`, `request`, `image`, `image_token`, `image_output`, `audio`, `audio_output`,
`input_audio_cache`, `input_cache_read`, `input_cache_write` (5-minute), `input_cache_write_1h`, `internal_reasoning`,
`web_search`, `overrides[]`, `discount` (a number 0..1). Every price key is optional: absent means "not priced
separately", never zero. An unknown top-level key throws (an importer filters first).

`overrides[]`: conditions `min_prompt_tokens`, `utc_start` + `utc_end` (HHMM, `[start, end)`, wraps midnight when
start > end, end may be `2400`, start = end is rejected), `utc_days` (`monday`..`sunday`); prices `prompt`,
`completion`, `audio`, `input_audio_cache`, `input_cache_read`, `input_cache_write`, `input_cache_write_1h`. An entry
with any other field is **skipped** (the standard: do not apply prices you cannot condition); `parsePricing` returns
`{ pricing, skippedOverrides }` so the loader can warn. A malformed value in a known field throws.

## Rules (`priceUsage`)

| Usage | Billed at | Else |
|---|---|---|
| `inputTokens` (not cache) | `prompt` | unpriced |
| `cacheReadTokens` | `input_cache_read` | `prompt` |
| `cacheWriteTokens` (5-minute) | `input_cache_write` | `prompt` |
| `cacheWrite1hTokens` (subset of the writes) | `input_cache_write_1h` | `input_cache_write`, then `prompt` |
| `outputTokens` - `reasoningTokens` | `completion` | unpriced |
| `reasoningTokens` | `internal_reasoning` | `completion` |
| `audioInputTokens` / `audioOutputTokens` | `audio` / `audio_output` | unpriced |
| `audioCacheTokens` | `input_audio_cache` | `audio` |
| `images` / `imagesOutput` / `imageTokens` | `image` / `image_output` / `image_token`, only when set | unpriced |
| `webSearches` | `web_search` each | unpriced |
| `requests` (default 1) | `request` each, only when set | free |

Overrides: all entries whose conditions all match apply; later entries win per key; absent keys keep the base price.
`min_prompt_tokens` is strictly less than the request's TOTAL prompt tokens (input + cache reads + cache writes +
audio + cached audio + image tokens): equal does not apply. The window and the day are those of `options.at` in UTC (a
window that wraps midnight is judged by the UTC day of `at` itself).

Discount: `options.discount` if given (it replaces, never stacks with, `pricing.discount`), else `pricing.discount`.
The whole is multiplied by `1 - discount`.

### The usage schema, as assumed

`AiUsage` (`generation/Result.ts`) has `inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheWriteTokens` and
`units`, and an optional `cacheWrite1hTokens` (the part of the writes made with the 1-hour lifetime, from Converse `cacheDetails`; not stored per turn yet). The four counts are disjoint: `inputTokens` is the prompt without the cache (the rest of the code totals a call as the sum of
the four). A message's usage items (`sessions/Usage.ts`, `billed`) also record `reasoningTokens` as a `reasoning_tokens` item (part of the output tokens, no cost of its own) and the provider's own `cost` as a `provider_cost` item in `usd` (`priceId` `provider`); neither changes the cost the catalogue's pricing gives. An `AiUsage` is accepted as is. `AiPricingUsage` adds optional counts that `AiUsage` does not carry yet
(`reasoningTokens`, audio, image, `webSearches`, `requests`; M3 maps `units` onto them). Reasoning
tokens are assumed to be INCLUDED in `outputTokens` (the reasoning guide: they are output tokens), so they are carved out of
it, never added: `internal_reasoning` absent gives the same total as not splitting. Reasoning above the output count is
clamped and noted. Audio, image tokens and cached audio are assumed NOT included in the other counts.

## Result

```ts
priceUsage(pricing: AiPricing | undefined, usage: AiPricingUsage, options: { at: Date; discount?: number }): {
  usd: string | null; unpriced: boolean; parts: Record<string, string>; appliedOverrides: number; notes: string[];
}
```

- `unpriced: false`: `usd` is the cost (`"0"` for a free or empty usage).
- `pricing` undefined: `usd: null`, `unpriced: true`, even for a usage of zero (never a silent $0).
- Some part needs an absent price: `unpriced: true`, and `usd` is the priced part only (a lower bound) or `null` when no
  part could be priced. Record the cost as `unpriced ? null : usd`, as `records/Usage` does (null while any item is unpriced).
- `parts`: each priced part after the discount, keyed by the standard's price key (a part billed by fallback is in the
  key it was billed at, so reasoning without `internal_reasoning` is in `completion`). Parts are rounded individually;
  `usd` is rounded once from the exact total, so they may differ in the last place.
- Throws `RangeError` for a count that is not a non-negative safe integer or a discount outside 0..1.

`sumUsd(values)` adds decimal strings exactly (a turn's cost); `compareUsd(a, b)` gives -1, 0, 1; `isDecimalUsd(x)` tests
the form (non-negative, plain).

## Arithmetic and rounding

No floating point in a money path. A price is parsed into a BigInt scaled by 10^24; a token count is a BigInt; the
products are exact. The discount number is read as the decimal text it prints as (`String(0.05)` is `"0.05"`, not the
binary float's long tail; exponent forms like `1e-7` are expanded exactly) and applied as the exact ratio
`(10^k - n) / 10^k` to the exact total.

The only rounding is the last step: **half up at 18 decimal places**, trailing zeros trimmed (`"2.5"`, `"0"`). 18 is the
scale of `AiDecimal` (`agent/records/Money`), whose `decimalAdd` truncates beyond 18 places, so our strings add there
without losing a digit. Prices of up to 18 places times integer tokens are exact. A cost that is above zero but would
round to zero is reported as `0.000000000000000001` with a note, never as `"0"`.

## Unit anomalies (unresolved)

- `image` is documented as USD per input image, yet a live model carries `image` numerically equal to its `prompt`
  price, a per-token-scale number. `image_token` (per image token) is documented but never emitted for chat models.
  So an image is priced only from an explicit `image` / `image_output` / `image_token` and the unit is taken as
  documented; it is never derived from `prompt`. A usage with images and no such price is unpriced. Treat a listing's
  `image` price with suspicion until verified per model.
- `request` is documented but never seen live.
- `internal_reasoning` vs `completion` when both exist: the docs do not say whether reasoning is carved out of the
  output (assumed here) or an extra. With the carve-out a provider that reports reasoning separately from its output
  count (not inside it) would be undercounted: the binding must normalise before pricing.

## What M3 wires (done)

- **Loading.** `models/File.ts` runs `parsePricing` over a card's and an offering's `pricing` and warns when `skippedOverrides > 0`. `resolve()` puts
  the merged list on the resolved model (`AiResolvedModel.pricing`, `mergePricing`): the offering's keys replace the card's key by key, its
  `overrides` list replaces the card's whole list when it has one, and the offering's `discount` is carried as `AiResolvedModel.discount`.
- **Recording.** `sessions/Usage.ts` prices a message by it when its address resolves to an offering with `pricing` (`offeringPricesOf(client)`,
  `AiClient.resolve`; the journal, the turn settlement, the embedding and the memory-resolution calls all pass it):

```ts
const priced = priceUsage(offering.pricing, { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens }, { at, discount: offering.discount });
const costUsd = priced.unpriced ? null : priced.usd;          // SessionMessageUsage.costUsd, up to 18 places
```

  The loop's budget (`SessionJournal.cost`, the agent's `IAiPricer`) asks the same function. A usage with `units` (images, seconds) is unpriced by a
  token price list. A message keeps its items (quantity, and its own share of the cost when its price key is its own; `price_id` is `catalogue`).
- **Totals.** See [A turn's total](#a-turns-total).
- **No offering pricing.** A model whose offering has none, or an address that resolves to nothing (a harness's own model), is unpriced: its
  message records `costUsd: null`, and so does its turn. There is no tenant price list (it was removed), so a budget by cost (`maxCostUsd`)
  needs priced offerings. The historical Bedrock fixture offerings are priced (next section), except the two named there. The current DeepSeek/OpenRouter defaults have no configured price; unverified costs stay null.

## A turn's total

A turn's `costUsd` is the exact sum of every priced ledger row of the turn: its own calls, the operations it caused (context preparation, compaction, turn summaries, memory) and its
embeddings (`turnCostOf`, `sessions/Usage.ts`). It is null only while one of the turn's **own** calls has no price. Another call with no price does not blank
it: `unpricedMessages` counts it. An embedder priced at zero shows zero; one with no price is "not priced".

A row can arrive after the turn ended (extraction, an embedding, a resolution). `recordUsage` then locks the turn row, sums again, saves the total and
publishes `turn.usage_changed` in the same transaction. A second record of the same `(turnId, messageId)` changes nothing.

Each row's `purpose` gives its category (`usageSourceOf`, `core/src/UsageCategory.ts`): `model`, `context` (context preparation: `memory_recall`,
`tool_selection`), `compaction`, `turn_summary`, `memory` (extraction and resolution), `embeddings` (`messages`, `summaries`, `memories`, `queries`) or `other`. `turns.calls` answers `total_cost_usd`, `unpriced_calls` and `breakdown` by these.

A call beside the turn's own takes the provider's reported cost when the catalogue cannot price it, and always for a reranker (it bills by search unit).
A reranker that reports no cost and no tokens is "not priced" unless its offering is free (`sidePrice`, `sessions/Usage.ts`).

An embedding is the spend of the turn that owns what was embedded. One embed call that covers several turns is apportioned by the length of what each sent
(`recordSharedUsage`): tokens and money add up exactly to the call. File text, a copy a branch made and a search outside a turn belong to no turn.

A manual `/compact` records each of its model calls on the head turn as the call completes, so a pass that fails keeps their cost.

A turn's token fields hold its own calls only, so the context figures are not moved by background calls. Limits: `maxCostUsd` counts the totals above;
`maxTotalTokens` counts the turn's own tokens.

## The `pc-aws-sso` Haiku prices

`config/profiles/pc-aws-sso/model_providers.yaml` prices four Haiku offerings of `bedrock-eu`, verified on 2026-12-14 against the AWS Price List API (`AmazonBedrockFoundationModels`, eu-west-1, on-demand standard, effective 2026-11-01; `aws pricing get-products` with the `root-dev` login). USD per 1M tokens (prompt / completion / cache read / 5-minute write / 1-hour write):

| Offering | Prompt | Completion | Cache read | Write 5 min | Write 1 h |
|---|---|---|---|---|---|
| `eu.anthropic.claude-haiku-5-5` | 0.11 | 0.55 | 0.011 | 0.1375 | 0.22 |
| `global.anthropic.claude-haiku-5-5` | 0.10 | 0.50 | 0.01 | 0.125 | 0.20 |
| `eu.anthropic.claude-haiku-4-5-20251001-v1:0` | 1.10 | 5.50 | 0.11 | 1.375 | 2.20 |
| `global.anthropic.claude-haiku-4-5-20251001-v1:0` | 1.00 | 5.00 | 0.10 | 1.25 | 2.00 |

Haiku 5.5 also has a long-context override from 100,000 prompt tokens: `eu.` 0.55 / 2.75 / 0.055 / 0.6875 / 1.10 and `global.` 0.50 / 2.50 / 0.05 / 0.625 / 1.00. Haiku 4.5 has none. Batch, provisioned throughput and the other tiers are not modelled.

## The `pc-aws-sso` Sonnet and GLM prices

Same source and date as above for the Claude rows (AWS Price List API, `AmazonBedrockFoundationModels`, effective 2026-11-01; Sonnet 5.5 and 4.6 read again 2026-12-14). USD per 1M tokens (prompt / completion / cache read / 5-minute write / 1-hour write):

| Offering (bedrock-eu) | Scope | Prompt | Completion | Cache read | 5-min write | 1-h write |
|---|---|---|---|---|---|---|
| `eu.anthropic.claude-sonnet-5-5` | regional (eu-west-1) | 2.20 | 11 | 0.11 | 2.75 | 4.40 |
| `global.anthropic.claude-sonnet-5-5` (no offering) | global | 2.00 | 10 | 0.10 | 2.50 | 4.00 |
| `eu.anthropic.claude-sonnet-4-6` | regional (eu-west-1) | 3.30 | 16.50 | 0.33 | 4.125 | 6.60 |
| `global.anthropic.claude-sonnet-4-6` (no offering) | global | 3.00 | 15 | 0.30 | 3.75 | 6.00 |
| `global.zai.glm-5.3` | Global CRIS | 1.68 | 5.28 | 0.312 | 2.10 (30-minute) | - |

GLM 5.3 is not in the AWS Price List API (`AmazonBedrock` lists GLM 4.7, 4.7 Flash and 5 only; its `Z AI` provider has no 5.3 or 5.4 row). Its rate is read from the Bedrock pricing page (aws.amazon.com/bedrock/pricing, Standard tier, read 2026-12-14): Global CRIS 1.68 / 5.28, cache read 0.312, cache write 2.10; the US CRIS rate is 1.848 / 5.808 / 0.3432 / 2.31 (no `us.` GLM 5.3 profile exists in eu-west-1, and EU CRIS is not listed). The page was read through a page-to-text summariser, not the API, so those numbers are less firmly verified than the Price List ones (the same page's GLM 5 Stockholm row, 1.20 / 3.84, matches the Price List). Batch, flex and priority tiers are not modelled.

## The shipped Bedrock price list

Historical USD per 1M tokens, preserved in `tests/fixtures/model-catalogue/bedrock-model_providers.yaml` (per token there). These are not the current enabled offerings. Source: the AWS Price List API (`AmazonBedrockFoundationModels` for Claude and Cohere Embed, `AmazonBedrock` for the rest; on-demand, standard tier), read 2026-12-12; effective 2026-11-01 (Claude), 2026-07-01 (Cohere Embed), 2026-12-01 (the rest). Claude's global rates match Anthropic's pricing page (platform.claude.com/docs/en/about-claude/pricing) and its note that regional endpoints carry a 10 percent premium. The `eu.` / `us.` (geo) profile is priced at the regional rate and `global.` at the global rate; that mapping of a profile to a rate is AWS's naming (`..._global_...` against plain usage types), not checked against a billed line. Batch, flex, priority and provisioned throughput are not modelled.

| Offering (wire id, provider) | Rate | Input | Output | Cache read | 5-min write | 1-h write |
|---|---|---|---|---|---|---|
| `eu.anthropic.claude-sonnet-5-5` (bedrock-eu) | regional | 2.20 | 11 | 0.11 | 2.75 | 4.40 |
| `eu.anthropic.claude-haiku-5-5` (bedrock-eu), prompt up to 100,000 tokens | regional | 0.11 | 0.55 | 0.011 | 0.1375 | 0.22 |
| the same, prompt over 100,000 tokens (`overrides[].min_prompt_tokens`) | regional | 0.55 | 2.75 | 0.055 | 0.6875 | 1.10 |
| `eu.anthropic.claude-opus-5-5` (bedrock-eu) | regional | 4.40 | 22 | 0.22 | 5.50 | 8.80 |
| `eu.anthropic.claude-sonnet-4-6` (bedrock-eu) | regional | 3.30 | 16.50 | 0.33 | 4.125 | 6.60 |
| `eu.anthropic.claude-haiku-4-5-20251001-v1:0` (bedrock-eu) | regional | 1.10 | 5.50 | 0.11 | 1.375 | 2.20 |
| `global.xai.grok-4.7` (bedrock-eu) | global | 2 | 6 | 0.50 | - | - |
| `global.moonshotai.kimi-k3` (bedrock-eu) | global | 3 | 15 | 0.30 | 3.75 (a 30-minute write) | - |
| `zai.glm-5` (bedrock-eu-north) | regional | 1.20 | 3.84 | - | - | - |
| `deepseek.v3.2` (bedrock-eu-north) | regional | 0.74 | 2.22 | - | - | - |
| `qwen.qwen3-coder-next` (bedrock-us) | regional | 0.50 | 1.20 | - | - | - |
| `amazon.titan-embed-text-v2:0` (bedrock-eu) | regional | 0.026004 | - | - | - | - |
| `cohere.embed-multilingual-v3`, `cohere.embed-english-v3` (bedrock-eu) | regional | 0.10 | - | - | - | - |
| `eu.cohere.embed-v4:0` (bedrock-eu) | regional | 0.12 | - | - | - | - |

For reference, the global rates of the Claude models (the `global.anthropic.<id>` profile) and one the shipped files have no offering for: Sonnet 5.5 2 / 10 / 0.10 / 2.50 / 4; Haiku 5.5 0.10 / 0.50 / 0.01 / 0.125 / 0.20 (over 100,000 prompt tokens 0.50 / 2.50 / 0.05 / 0.625 / 1.00); Opus 5.5 4 / 20 / 0.20 / 5 / 8; Sonnet 4.6 3 / 15 / 0.30 / 3.75 / 6; Haiku 4.5 1 / 5 / 0.10 / 1.25 / 2; **Fable 5.2** 8 / 40 / 0.20 / 10 / 16 global, 8.80 / 44 / 0.22 / 11 / 17.60 regional (no card in the shipped files, so no offering: its capabilities are not verified here).

**Unpriced on purpose** (cost `null`): in the shipped fixture `global.zai.glm-5.3` (not in the AWS price list; the `pc-aws-sso` profile prices it from the pricing page, above) and `amazon.titan-embed-image-v1` (the list has per-image and per-1K-token rows whose text and image units were not reconciled). Test: `tests/core/ModelCatalogueFile.test.ts` (one row per offering, plus a known Haiku 5.5 usage: 10,000 input, 2,000 output, 50,000 cache read and 5,000 cache write cost exactly `0.0034375` USD).
