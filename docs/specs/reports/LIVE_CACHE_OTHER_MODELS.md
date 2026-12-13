# Live cache baseline on four non-Claude Bedrock models

Status: built and run (2026-12-07), `feature/cache-improvement` at 2d5e013. AWS profile `root-dev`, this machine (Windows 11). The same `scripts/CacheBaseline.ts` as [LIVE_CACHE_BASELINE.md](LIVE_CACHE_BASELINE.md), six turns each, `maxOutputTokens` 200, default settings, a system text of about 3.5k tokens with a unique label. The prefix cache points are on by default for Anthropic Claude only, so none of these models got them; this run shows what each model does without them.

Commands (one run each): `AWS_PROFILE=root-dev AWS_REGION=eu-west-1 bun scripts/CacheBaseline.ts <address> 6 90`, with the addresses below. The region is the provider's own (`config/model_providers.yaml`).

| model | address (region) | card says | turn 1 | turns 2 to 6 | mean hit from turn 2 |
|---|---|---|---|---|---|
| GLM 5.3 | `bedrock-eu:global.zai.glm-5.3` (eu-west-1) | `cache_points: true`, `cache_after_tool_results: false` | wrote 3552, read 0 | read 3552 to 3646, wrote about 24 a turn | 99% |
| Kimi K3 | `bedrock-eu:global.moonshotai.kimi-k3` (eu-west-1) | no caching fields | wrote 3481, read 0 | read 3481 to 3737, wrote 53 to 77 a turn | 98% |
| Qwen3 Coder Next | `bedrock-us:qwen.qwen3-coder-next` (us-east-1) | no caching fields | read 0, wrote 0 | read 0, wrote 0, all input uncached (3.9k to 4.1k a turn) | 0% |
| DeepSeek V3.2 | `bedrock-eu-north:deepseek.v3.2` (eu-north-1) | no caching fields | read 0, wrote 0 | read 0, wrote 0, all input uncached (3.8k to 3.9k a turn; turn 2 shows 7.7k, a two call turn) | 0% |

## What it shows

- **GLM 5.3 caches as the card says**, with the one message-end point and no point after tool results (its card's `cache_after_tool_results: false`). From turn 2 each turn reads what the previous one wrote.
- **Kimi K3 caches although its card declares no cache points.** The engine places a cache point only where `capabilities.input.cachePoints` is true, which the Kimi card does not say, so the reads came without one (inferred from the card; the request itself was not captured). Bedrock caches this model by itself and reports the reads and writes, so the hit rate view works for it. The card could say so, but the engine would still send nothing; there is nothing to fix.
- **Qwen3 Coder Next and DeepSeek V3.2 reported no cache activity at all** in six turns: no reads, no writes, every input token uncached. Either Bedrock does not cache them or it does not report it for them; this run cannot tell which. The harness sends them no cache point either way (their cards declare none), so none of the work in this branch changes how they run. The app shows no hit rate for a turn with no cache counts, not "0%".
- **None of this touches the Claude default.** These models do not carry `cachePrefixPointsDefault`, and each ran its pre-change request shape.

## What it does not show

- One run of six turns per model, so counts vary a little. The 0% rows are zero, not a small number.
- Only the plain conversation: no recall, no tool loop, no pause past the cache lifetime, and no `cachePrefixPoints: true` on a non-Claude model (their cards give no `cache_points_max`, so the points would not be placed anyway).
- The Qwen and DeepSeek runs are in different regions from the others (us-east-1, eu-north-1); a regional difference in caching is possible and was not tested.
- Cost: a few cents, mostly uncached input on Qwen and DeepSeek.
