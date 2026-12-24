# Prompt caching

A provider reuses what it cached only when a request starts with the same bytes as an earlier one. The harness rebuilds the request every turn, so this page says what the request is made of, where the cache point goes, what moves the start of the request and what does not, and how to see the result. The reasoning and the phases are in [specs/CACHE_IMPROVEMENT_PLAN.md](specs/CACHE_IMPROVEMENT_PLAN.md).

## What is cached, and where the point goes

The request is, in this order: the model, the system text, the tools, then the messages. Only Bedrock Converse takes explicit cache points (a model's card says so: `cache_points`, [MODELS.md](MODELS.md)); Ollama reuses its own KV cache and takes none.

| Point | Setting | Default |
|---|---|---|
| At the end of the person's last message (the conversation before the turn is read back) | `generation.promptCaching` | on |
| After the system block, and after the tool list | `generation.cachePrefixPoints` | on for Anthropic Claude models, off for the rest |
| Lifetime of the points: `"5m"` or `"1h"` | `generation.cacheTtl` | the provider's 5 minutes |

`cachePrefixPoints` is for a long tool loop that misses late, and for a new session that shares the tools and the system text: both are still read back. Unset, it follows the model's `cache_prefix_points_default`, which only Anthropic Claude cards (and the Claude ids Bedrock describes) carry; `true` or `false` in the agent settings decides. It adds points only up to the model's `cache_points_max` and only where the card gives one (Claude on Bedrock: 4); `cacheTtl: "1h"` is sent only where the card says `cache_ttl_1h`. A prefix certainly shorter than the model's `cache_min_tokens` gets no point, because the provider would ignore it. Where the card is silent nothing is built on a guess (`packages/agent/src/engine/Caching.ts`, the numbers and their sources in `packages/core/src/bindings/bedrock/Describe.ts`).

## What moves the start of the request

Each row is a deliberate act, or something that must not move it. `tests/agent/RequestOrder.test.ts` ("what may change the prefix") and `tests/host/CachePrefix.test.ts` (turn N+1 starts with turn N's request and its answer) keep the table true; a new thing put in the system text or the tools has to be placed in it.

| Changes the prefix (one cold turn) | Does not |
|---|---|
| Editing `system_prompt.md` or `system_prompt.append.md` ([SYSTEM_PROMPT.md](SYSTEM_PROMPT.md)) | Another session adding, changing or removing a given folder |
| Adding, removing or enabling a tool (an MCP server connecting); loading a tool of an `on_demand` MCP server (`load_tools`, or the per-request check, which runs before the turn's first call) | Tools and skills registered in another order (they are sent sorted by name) |
| A skill appearing or going away | A reconnect that builds the same request again |
| Changing the model; a thinking budget changes the messages | Recall: the facts are stored with the turn and replayed in place |
| A `Summarize` rollup, at the first covered message | Steering and the "Continue." line (appended) |
| A `window` history moving its cut, once per `WINDOW_STEP_TURNS` (4) turns | |
| `apply_checkpoints: on_cadence`: a stored checkpoint replacing turns at turn start, once per quantized step of 4 turns ([COMPACTION.md](COMPACTION.md#apply_checkpoints-when-a-checkpoint-replaces-turns)) | `apply_checkpoints: on_threshold` (default): the sent prefix stays byte-identical until the compaction threshold |

How the stable parts are kept:

- **The given folders are a turn note, not system text.** The list is per chat (`session.folders.*`) and changes with the chat's list or its project folders switch, so a change in the system text would make that session cold. The host hands the agent a note; the turn stores it as the `folders` key of the leading `system_reminder` note of its user message when it differs from the last note in the history (the first turn that has folders, a change, or "none any more"). Earlier turns replay unchanged. Clients do not show it as the person's words (`aiMessageText`, the app's turn view and the export leave it out); the history read, which returns every part, still shows it.
- **Recall is replayed.** The `memory_recall` node leaves its step record on the turn; every later request rebuilds the same message in the same place ([MEMORY.md](MEMORY.md)).
- **The loaded set only grows.** The tools of an `on_demand` MCP server are not sent until loaded; the set is read from the transcript (stored records, `load_tools` answers and the tools the history calls), so a resumed session sends the same tools and the prefix stays put between turns. The catalog message and the skills note are stored once, in place, and stored again only when their text changes or their anchor message is gone (docs/MCP.md, Loading). Each load costs one cold request; trimming the set at compaction is not built.
- **Tools are sorted** by name in code-unit order, the `ask_user_question` tool last; **skills** are listed by name.
- **The window moves in steps**: with `strategy: "window"` the first kept turn is a multiple of 4 turns, so the cut moves once per 4 turns instead of every turn. The default (whole history and `Summarize`) is not affected.

Limits, by decision:

- **Skills are not frozen for a session** (D2). A skill whose `paths` filter matches a file in the working folder appears when the file appears: one cold turn. Freezing would need a stored field per session.
- **A request's own `instructions` still replace the agent's** (D3), so a turn that carries them, and the next one, are cold. Nothing was changed because callers were not checked for a safe place to append.
- **A system prompt edit is read on the next turn** and costs one cold turn.
- **Existing sessions pay one cold turn** after this change: the recall replay and the folders note change what their history sends.

## Reading the hit rate

The hit rate of a call is `cacheRead / (input + cacheRead + cacheWrite)` (`cacheHitRate` in `@agent-harness/core`; the four counts are disjoint, [PRICING.md](PRICING.md)). The same formula is used everywhere:

- **The app**: the turn's Message options show **Cache hit**, and the session usage panel shows it for the session; "-" means the turn reported no cache counts (a provider that has none, or a call before any point was placed).
- **The trace**: each model response node carries `cacheReadTokens`, `cacheWriteTokens` and `cacheHitRate`.
- **The event `model.cache_miss_suspected`** (observe class, [AGENT_LOOP.md](AGENT_LOOP.md)): a cache point was on the request, the conversation had an earlier model call, and the provider read nothing. It carries `inputTokens` and `cacheWriteTokens`: a write of 0 as well means the prefix was too small to cache; a write above 0 means the prefix changed or the lifetime ran out. It is a diagnostic and changes nothing.

Turn 1 of a session can only write. From turn 2 a healthy session shows a hit rate close to the share of the input that did not change.

## Measuring against a real model

`scripts/CacheBaseline.ts` runs an N turn session against a real model and prints one row per turn (read, write, uncached input, hit rate), with a unique label in the system text so another run's cache cannot satisfy it:

```
AWS_PROFILE=root-dev AWS_REGION=eu-west-1 bun scripts/CacheBaseline.ts bedrock-eu:eu.anthropic.claude-haiku-5-5 10
```

It needs the provider's credentials in the environment, is not part of any test, prints the elapsed seconds per turn and exits non-zero with `STALE: <step>` on a hang. A first run on Bedrock is in [the live cache baseline](specs/reports/LIVE_CACHE_BASELINE.md): about 99% from the second turn on.

## Known limits

- `cacheWrite1hTokens` is parsed and priced but not stored per turn (no column), so a stored cost prices the writes at the 5-minute rate.
- The model gateway (`MAX_CACHE_POINTS`, 2) is unchanged.
- `Summarize` does not replay the prefix: its summary call is a request of its own and is cold. The change was deferred: it needs a replay path next to `structured()` in `core/src/operations/Call.ts` (see the plan, phase C4b).

## Measured on Bedrock

Live runs on Bedrock (`root-dev`, 2026-12-07; Haiku 5.5 except the last report; one run each, so counts vary a little) are in `docs/specs/reports/`:

| Report | What it shows |
|---|---|
| [LIVE_CACHE_BASELINE.md](specs/reports/LIVE_CACHE_BASELINE.md) | A plain conversation: about 99% of the input is read from cache from the second turn on. |
| [LIVE_CACHE_RECALL.md](specs/reports/LIVE_CACHE_RECALL.md) | With recall firing every turn, a turn reads everything the previous turn cached (100% from turn 3 on); the commit before the replay read nothing from turn 3 on and rewrote its whole prompt. |
| [LIVE_CACHE_PREFIX.md](specs/reports/LIVE_CACHE_PREFIX.md) | With `cachePrefixPoints`, a new session that shares the tools and the system text reads them (99%, against 44% with the end-of-message point only); with `cacheTtl: "1h"` a turn after a 5.5 minute pause still reads its prefix (99%), while the default lifetime lost it. The prefix points are on by default for Anthropic Claude models only; the 1-hour lifetime stays off, because the price of 1-hour writes is not measured yet. |
| [LIVE_CACHE_OTHER_MODELS.md](specs/reports/LIVE_CACHE_OTHER_MODELS.md) | Four non-Claude models, one run each: GLM 5.3 and Kimi K3 are read back from cache from the second turn on (99% and 98%; Kimi with no cache point sent, its card declares none); Qwen3 Coder Next and DeepSeek V3.2 reported no cache activity at all. |
