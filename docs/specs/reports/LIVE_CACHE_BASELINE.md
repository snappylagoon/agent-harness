# Live cache baseline on Bedrock

Status: built and run (2026-12-07), `feature/cache-improvement` at f51777b plus the script fixes below. AWS profile `apex-dev`, region eu-west-1, model `bedrock-eu:eu.anthropic.claude-haiku-5-5` (512 token cache minimum), on this machine (Windows 11). It is the dated report that phase C0 of [CACHE_IMPROVEMENT_PLAN.md](../CACHE_IMPROVEMENT_PLAN.md) asks for.

Command: `AWS_PROFILE=apex-dev AWS_REGION=eu-west-1 bun scripts/CacheBaseline.ts bedrock-eu:eu.anthropic.claude-haiku-5-5 10 120`. One session, ten turns, a system text of about 5.5k tokens with a unique label, `maxOutputTokens` 200, default settings (one cache point at the end of the last user message; `cachePrefixPoints` and `cacheTtl` off).

| turn | cacheRead | cacheWrite | uncached in | hit | seconds |
|---|---|---|---|---|---|
| 1 | 0 | 5565 | 4 | 0% | 2.2 |
| 2 | 5565 | 58 | 4 | 99% | 0.8 |
| 3 | 5623 | 40 | 4 | 99% | 0.9 |
| 4 | 5663 | 40 | 4 | 99% | 1.2 |
| 5 | 5703 | 112 | 4 | 98% | 1.0 |
| 6 | 5815 | 42 | 4 | 99% | 0.9 |
| 7 | 5857 | 46 | 4 | 99% | 1.1 |
| 8 | 5903 | 40 | 4 | 99% | 1.1 |
| 9 | 18208 | 505 | 12 | 97% | 4.9 |
| 10 | 27011 | 827 | 16 | 97% | 6.1 |

Mean hit rate from turn 2 on: 99%. No step went stale; the whole run took 20.7 s.

## What it shows

- Turn 1 writes the whole prefix and reads nothing, as expected. From turn 2 each turn reads everything the previous turn wrote and writes only what the new message and answer added (40 to 110 tokens). The cache point at the end of the last user message, the usage parsing, the `cacheHitRate` helper and the stable prefix all hold in a plain conversation.
- Turns 9 and 10 took several model calls each: the answer hit `maxOutputTokens=200` and the loop went on (`answer cut off ... at step 1, 2, 3`). Their read and write counts are summed over those calls, which is why they are three to four times larger and the hit rate is still 97%.

## What it does not show

- It did not exercise recall, the window strategy, a summary rollup, the workspace folders note, tools or skills, so C1 to C4 are covered by the tests, not by this run. Most of those need a longer, richer conversation than this script runs.
- `cachePrefixPoints` and `cacheTtl` were off. The system and tool cache points and the 1-hour lifetime have not been called on Bedrock yet.
- The default 5 minute lifetime was not crossed: a pause longer than that loses the cache whatever the prefix does.
- No run on `main` for a before and after: the plain conversation was already stable there, so the difference is expected in the cases above, not here.
- Cost: about 85 thousand input tokens read from cache and about 7 thousand written over the ten turns (summed from the table), a few cents on Haiku 5.5.

## Script fixes made by this run

- The usage example named a provider that does not exist (`bedrock:`); the catalogue provider is `bedrock-eu` (`config/model_providers.yaml`). The first attempt failed on every turn with `no provider 'bedrock' in the catalogue`, and the script still printed "done" and exited 0.
- It now counts a turn that spent no tokens as failed, prints `FAILED: ...` and exits 1.
