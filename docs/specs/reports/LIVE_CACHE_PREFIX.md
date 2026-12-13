# Live check of the prefix cache points and the 1-hour lifetime on Bedrock

Status: built and run (2026-12-07), `feature/cache-improvement` at aec5030 plus `scripts/CachePrefixLive.ts`. AWS profile `root-dev`, region eu-west-1, model `bedrock-eu:eu.anthropic.claude-haiku-5-5` (512 token cache minimum), this machine. It tests phase C5 of [CACHE_IMPROVEMENT_PLAN.md](../CACHE_IMPROVEMENT_PLAN.md): `generation.cachePrefixPoints` (a cache point after the tool list and one after the system block, besides the one at the end of the last user message) and `generation.cacheTtl: "1h"`.

Command, once per mode: `AWS_PROFILE=root-dev AWS_REGION=eu-west-1 bun scripts/CachePrefixLive.ts bedrock-eu:eu.anthropic.claude-haiku-5-5 <default|prefix|prefix-1h> <gapSeconds>`. One agent with 12 tools (about 4.6k tokens of definitions) and a long system text (about 6k tokens, a unique label per mode and run). Session A runs turn A1 and A2, waits `gapSeconds`, runs A3; then a new session B (same tools and system text, another first message) runs B1. Modes run side by side.

## Experiment 1: no pause (gap 0)

| mode | turn | cacheRead | cacheWrite | hit |
|---|---|---|---|---|
| default | A1 | 0 | 10313 | 0% |
| default | A3 | 10838 | 123 | 99% |
| default | **B1** | **4580** | 5733 | **44%** |
| prefix | A1 | 0 | 10553 | 0% |
| prefix | A3 | 10603 | 86 | 99% |
| prefix | **B1** | **10466** | 87 | **99%** |
| prefix-1h | A3 | 11247 | 58 | 99% |
| prefix-1h | **B1** | **10826** | 87 | **99%** |

(A2 is left out: the model hit the 200 token output cap in some modes, which makes a turn several model calls and adds their counts.)

## Experiment 2: a 330 second pause (past the default 5 minute lifetime)

| mode | turn | cacheRead | cacheWrite | hit |
|---|---|---|---|---|
| default | **A3** (after the pause) | **4580** | 7324 | **38%** |
| default | B1 | 4580 | 5853 | 44% |
| prefix | **A3** (after the pause) | **4580** | 6473 | **41%** |
| prefix | B1 | 10586 | 87 | 99% |
| prefix-1h | **A3** (after the pause) | **11510** | 163 | **99%** |
| prefix-1h | B1 | 10946 | 87 | 99% |

## What it shows

- **The prefix points matter for a new session that shares the agent's text.** With only the end-of-message point, B1 reads the tools (4580 tokens) and rewrites the system text: 44%. With the prefix points it reads the tools and the system text (about 10.5k tokens): 99%. In the app the system text carries the session's own working folder, so the sharing is across sessions of the same folder and agent; the tool point is shared more widely.
- **The 1-hour lifetime does what it says.** After 330 seconds the default lifetime has lost the system text and the messages (A3 in `default` and `prefix` reads only the tools and rewrites 6.5k to 7.3k tokens); with `prefix-1h` A3 reads 11.5k tokens and rewrites 163.
- **The request is accepted.** Bedrock took cache points in `system` and in `toolConfig` and a `ttl` of `1h` on Haiku 5.5 without a validation error, which is what the unit tests could not show.

## What it does not show

- **The 4580 token tool entry is not a clean measurement.** Every run read it, in every mode, also after the pause: the three modes ran side by side with identical tools, and the `prefix-1h` run wrote that entry with the 1-hour lifetime. Only the system text and the messages are a fair test of the lifetime.
- **One run per mode.** The differences are large (44% against 99%, 38% against 99%) but the counts will vary a little between runs.
- **Several turns were multi-step** (the model hit the output cap and the loop went on, or called a tool), so A2 counts are inflated in the raw logs; B1 and the post-pause A3 were single calls in the rows quoted above.
- **Price is not measured.** A 1-hour cache write is priced higher than a 5-minute one (`Pricing.ts` carries the tier), and `cacheWrite1hTokens` is not stored per turn, so the cost of the longer lifetime is not visible in the stored usage yet. Whether the saving pays depends on how often a session is resumed within the hour.
- The prefix points were not combined with a long tool loop (the case of the 20 block lookback) or with recall.
- Both settings stay off by default. This report is the evidence for turning them on, not the decision.

Cost: six runs (three modes, two experiments) of two sessions each on Haiku 5.5, a few cents; the token totals were not summed. No step went stale; the longest run was 346 s, almost all of it the pause.
