# Cache improvement plan

Status: built, except C4b; the live checks ran (a plain conversation, recall, the prefix points and the 1-hour lifetime) (2026-12-07, branch `feature/cache-improvement`). What is built is described in [CACHING.md](../CACHING.md). Where the code departs from the plan:

- C3: the recall is replayed from the step record the `memory_recall` node already stores on the turn (`withRecall`, `agent/records/Context.ts`; message ids `memory-recall:<first message id>`), not from a new snapshot field. Option 1 of D4 in effect; the memory doc says so.
- C2/D1: the given folders are a stored turn note, a leading `<note name="workspace_folders">` text part of the turn's user message (`agent/src/TurnNote.ts`), told when it differs from the history's last such note. `aiMessageText`, the app's turn view and the export leave it out; the history read still returns it.
- C2/D2: skills are not frozen per session (the live `paths` filter stays, the list is sorted). D3: per-request `instructions` still replace the agent's; no caller check was made.
- C4: `WINDOW_STEP_TURNS = 4`, the first kept turn is rounded up to a multiple of it.
- C4b (`Summarize` replays the prefix): deferred. A contained edit cannot do it: the cut and the replayed context differ, `keep_messages` ids refer to real messages, `structured()` has no replay path, and the summary system text differs. Proposal: a `structuredReplay` next to `structured()` in `core/src/operations/Call.ts` that reuses the request's system, tools and messages with the instruction as a final user message and no `toolChoice`, the spans given as `[id]` user lines in a trailing `<conversation>` block; used only when the summarize model address equals the turn's model, with the current path as the fallback; validated by a live cache-read measurement before it is built.
- C5: built; the prefix points are on by default for Anthropic Claude models only (`cache_prefix_points_default` on the card, or from the Bedrock Claude description), the 1-hour lifetime stays off (`generation.cachePrefixPoints`, `generation.cacheTtl`, the card fields `cache_min_tokens`, `cache_points_max`, `cache_ttl_1h`). `cacheWrite1hTokens` is parsed and priced but not stored per turn (no column), so a stored cost prices writes at the 5-minute rate. The model gateway's `MAX_CACHE_POINTS` (2) is unchanged.
- C0: the helper, the trace and app display and the `model.cache_miss_suspected` event exist; `scripts/CacheBaseline.ts` ran on Bedrock (Haiku 5.5, 10 turns): about 99% from turn 2 on, see [LIVE_CACHE_BASELINE.md](reports/LIVE_CACHE_BASELINE.md); two further live runs cover recall ([LIVE_CACHE_RECALL.md](reports/LIVE_CACHE_RECALL.md): reread 100% from turn 3 on against 0% on the base) and the prefix cache points and the 1-hour lifetime ([LIVE_CACHE_PREFIX.md](reports/LIVE_CACHE_PREFIX.md)); the window, a summary rollup and long tool loops rest on the tests only.
- C6: `tests/host/CachePrefix.test.ts` (the real turn path) and the table in `tests/agent/RequestOrder.test.ts`; the real-provider check is the baseline script, not CI.

Below, the plan as it was written (2026-12-07, against `feature/workspace-folders`, read from the code, not measured).

## Why

A provider only reuses what it cached when the request starts with the same bytes as an earlier one. The harness rebuilds each request every turn, so anything that changes early in the request makes everything after it cold. [references/deepseek-harness](../../references/deepseek-harness) is built around keeping that prefix stable (append-only history, volatile facts appended as messages, sorted tools, a compaction that replays the prefix, a measured hit rate). This plan takes the parts that fit here.

What differs and must not be copied blindly: DeepSeek caches prefixes on its own; here the only native bindings are Bedrock Converse (explicit cache points, default 5 minute lifetime) and Ollama (its own KV reuse, no cache points). Bedrock reads and writes are already parsed, stored and priced (`Converse.ts:358-359`, `Pricing.ts`); nothing computes or shows a hit rate.

## What breaks the prefix today

Read from the code; "from" is where the cached prefix ends.

| # | Cause | Where | When | From |
|---|---|---|---|---|
| 1 | Recall message sits before the incoming message and is not stored | `sessions/src/Context.ts:517-526` | every turn that recalled facts | the previous turn's user message |
| 2 | `window` strategy slides by whole turns (opt-in: the default keeps the full history, `Summarize` compacts past a threshold) | `sessions/src/Context.ts:35-48` | each turn once full, for sessions that choose `window` | the first message |
| 3 | `Summarize` rollup | `agent/src/default/nodes/Summarize.ts` | at the threshold | the first covered message |
| 4 | `system_prompt.md` and `.append.md` re-read every turn | `host/src/SystemPrompt.ts:40`, `Host.ts:685` | when a file is edited | everything |
| 5 | Workspace note lists the given folders, a list shared by every session | `host/src/Workspace.ts:54-64` | when any session changes a folder or its access | everything |
| 6 | `<available_skills>` filtered by files in the workspace; skills in registry order | `plugin-agent/src/Host.ts:42-52`, `records/Context.ts:489-499` | a matching file appears; plugin reload | everything |
| 7 | Tools in registry order; MCP connect, disconnect or enable moves tools to the end | `kernel/src/Registry.ts:92-101`, `plugin-mcp/src/Manager.ts:206-279` | MCP changes | everything (tools come first) |
| 8 | Per-request `instructions` replace the agent's | `Turn.ts:144,357` | a turn that carries them, and the next one | everything |
| 9 | Model or reasoning change | `Turn.ts:142,220` | on change | everything for a model, the messages for a thinking budget (from Anthropic's docs, not this code) |
| 10 | Failed tool attempts hidden after a repair | `records/Messages.ts:424-437` | on a repair | the first failed attempt |

Not a problem: recall text within a turn, the "Continue." line, steering (appended), tool schema serialisation, skill text (no time or counter in them).

## Phases

Each phase ships on its own. Order matters: C0 first, because it decides how much C3 and C4 are worth.

### C0. Measure

- One helper, `cacheHitRate(usage) = cacheRead / (input + cacheRead + cacheWrite)`, next to `AiUsage` (`core/src/generation/Result.ts`), so the app, the API and the tests agree on the formula.
- Per model call and per turn in the trace; the turn view and the context meter in the app show it (`features/cost`, the composer's usage meter). The demo backends stop hard-coding 0.
- A trace event when a cache point was placed and the read count is 0 after the first call of a session.
- Tests: usage parsed from a Bedrock and an Ollama response (table-driven; none exists), and the helper.
- A dated live check in `docs/specs/reports/`: a 10 turn session on a Bedrock Claude model, one row per turn (read, write, uncached input), once with recall facts and once without. This gives the baseline for C3 and C4.

Done when: a hit rate is visible for every turn in the app and the baseline report exists.

### C1. Deterministic order (cheap)

- Sort tools by code-unit name (not locale) where the tool list is built for a request (`Turn.ts:329` `resolveTools`), with the `ask_user_question` client tool in a fixed slot. An optional `toolOrder` is a later extra, not part of this phase.
- Sort inline skills and `<available_skills>` by name in `records/Context.ts`.
- Test: the same tools and skills registered in two orders give byte-identical requests.

Removes #7's reordering on reconnect and #6's order. A changed set of tools or skills is still a miss, by design.

### C2. A system text that does not move

Goal: the system text of a session changes only on a person's explicit action, not because another session did something.

- #5: the folders a person gave are a global list. Decision needed (D1): either freeze the list in the workspace note per session at its first turn and tell the model of later changes in an appended message, or leave the folders out of the system text and send them as an appended note when they change. deepseek-harness does the second (volatile values become runtime-context messages, an unchanged value emits nothing).
- #6: decision (D2): list skills as of the session's first turn, or keep the live filter and accept a miss when a matching file appears. Skill bodies load through the `skills` tool either way.
- #4: keep reading the files every turn (a documented feature: an edit applies to the next message, `docs/SYSTEM_PROMPT.md`). It is a rare, deliberate edit; say in the doc that it costs one cold turn.
- #8: per-request `instructions` are appended as a message after the history instead of replacing the agent's instructions. Check who uses them before changing (D3).

Test: a second session adding a folder does not change the first session's system text.

### C3. Recall that keeps the previous turn warm

The cost: every turn with recalled facts re-pays the previous turn's body (user message, assistant answer, tool results), which can be most of the context. Three options (D4), decided by the C0 report:

1. Store the recall message on the turn like any message: the replay is byte-stable and the next turn has it in the same place. The history grows by the recalled text each turn.
2. Place it after the incoming message: the history up to and including the previous turn stays stable; the model reads the facts after the question.
3. Keep it as it is, if C0 shows the facts are rare.

Option 1 is the likeliest, but it changes "never stored" (`Context.ts:11-15`, `MemoryRecall.ts`) and the doc for memory; confirm with the memory plan before building.

### C4. A window that slides in steps

Only for sessions that set `strategy: "window"`. `fittedTurns` is stateless, so the step is derived from the turn index: drop whole turns in multiples of K (say K = 4, or a share of `windowTokens`), still keeping the last turn. The cut then moves once per K turns instead of every turn, and a stored transcript gives the same cut every time. Test: a table of turn counts against the first kept turn.

If C0 shows most sessions use the default (full history and `Summarize`), C4 stays small or is dropped, and the effort goes into `Summarize`:

- `Summarize` replays the prefix: its call reuses the last request's system, tools and messages and adds the instruction as a trailing message, so the summary itself hits the cache (deepseek-harness does this, `2026-07-21-compaction-summary-prefix-cache-reuse`). Check what `Summarize.ts` sends today and whether it can do the same.

### C5. Cache points and lifetime (after C0)

Only if the baseline shows misses that stability cannot fix.

- A second cache point on the system block and the tool config (`Converse.ts:203-230`), so a miss at the end of a long tool loop still reuses them. Bedrock accepts several; check the limit and the 20 block lookback against the provider's documentation before building.
- An optional `ttl` of 1 hour, which fills `cacheWrite1hTokens` (priced, never filled today). Check the Converse `cachePoint` field for it.
- A minimum cacheable size in `Capabilities.ts` (a cache point below it is silently ignored), so C0 can tell "too small" from "broken".

### C6. Guards that keep it fixed

- A prefix test on the real turn path: build the request of turn N and of turn N+1 and assert that the second starts with the first, minus the tail the turn adds. This is the one test that catches C1 to C4 regressions (deepseek-harness: `request-reconstruction.spec.ts`).
- A table of "what may change the prefix" (the table above, as a test), so a new section or injection has to say where it goes.
- A real-provider check in the dated reports (not in CI): after the first call, `cacheRead >= preceding input - 256`, with a unique label so a shared system prompt cannot satisfy it.
- Docs: a `docs/CACHING.md` page (placement, what breaks it, how to read the hit rate), listed in `docs/README.md`; update `docs/SYSTEM_PROMPT.md`, `docs/AGENT_SESSIONS.md` and `docs/MEMORY.md` where behaviour changes; `bun run docs:check` passes.

## Decisions

| | Question | Leaning |
|---|---|---|
| D1 | Given folders: frozen at session start, or an appended note? | appended note |
| D2 | Skills list: as of the first turn, or live? | as of the first turn |
| D3 | Who passes per-request `instructions`? | check the callers first |
| D4 | Recall: stored, after the question, or as is? | stored, if C0 shows it matters |
| D5 | Build C5 at all? | only after C0 |

## Not in this plan

- Changing models mid-session to save cache (a model is a different cache).
- A provider with automatic prefix caching (OpenAI-compatible, DeepSeek): there is no binding; if one is added, `supportsImplicitCaching` (`Cards.ts:222`, unused) is where to start.
- Thinking-block signatures after a prefix change (deepseek-harness drops stale signed thinking on the Anthropic path): check whether Bedrock Claude here has the same failure before a window or summary change, but it is a correctness question, not a cache one.

## Checks before building

- Which strategy the desktop app's sessions really use (`graph.history` in `host/src/Explain.ts:149-150`) and the `SUMMARIZE_OVER_TOKENS` default.
- What `Summarize.ts` sends for the summary call.
- The Bedrock Converse limits: cache points per request, `ttl`, minimum tokens.
- The callers of per-request `instructions`.
