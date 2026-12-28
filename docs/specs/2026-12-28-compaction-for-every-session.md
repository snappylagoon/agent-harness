Status: Proposed (review 2026-12-28; nothing built). Baseline dev at ad2cc76f0.

# Compaction for every session and every model

## Why

Session `d7203e6c-d810-46e1-8aa3-5287b3974240` (delegate job `j_75b0e89e56e8`, `deepseek:deepseek-flash`, 1,048,576-token window, 33,168 reply allowance) ran 21 turns of read-only inventories and died on the provider's refusal: 1,053,477 tokens requested (1,020,309 in the messages, 33,168 in the completion). Its history was never reduced: the failing request still carried every turn.

With the shipped defaults (`over_ratio` 0.7) the trigger for that model is 700,835 tokens: `compactionBudget(1,048,576, 1,048,576, 33,168, 0.7)` = 734,003 minus the 33,168 reply reserve. The session was above that for many turns and nothing was ever replaced. A delegate session has no compaction settings of its own (see Today), so it only ever sees code defaults, and what a chat configures never reaches it.

The person's requirements:

- a sub-agent must not need compaction config: the current compaction config is associated automatically with every session and every model;
- a model with a 1M window starts compaction at 95% of its context window by default, and that budget includes the compaction prompt;
- a fixed setting (for example compact at 120,000 tokens) still applies when one is set.

### What the failure text shows

The "Context compaction did not finish" row carried 1,053,341 tokens requested (1,020,173 in the messages, 33,168 in the completion). The turn's own failures were 1,053,477 (1,020,309 + 33,168) and, on a later turn, 1,053,870 (1,020,702 + 33,168): three turn calls a few records apart (136 and 393 tokens = the step records, including the `AiSummaryFailed` record).

A compaction call cannot produce those numbers in this code:

- its output ask is `outputTokensFor(target)` with `target = clamp(0.25 x source, 300, 6000)`, so at most 12,512 (`packages/core/src/operations/Summarize.ts`, `Budget.ts`); 33,168 is the turn model's allowance;
- its input is `transcript(covered)`, which caps each tool result at `TOOL_RESULT_CHARS` = 2,000 chars (`packages/core/src/operations/Inputs.ts`). Measured on a 320-result, 30 kB-per-result history: 2.64M tokens whole, 213k tokens as the summary read.

So the numbers on that row belong to the turn's call; the compaction's own reason is the stored `AiSummaryFailed` record's `code` and `message` (`apps/agent-harness-api/src/Adapters.ts`, `anchoredSeparators`).

Tool output is not missing a file. `packages/agent/src/tools/Bash.ts` spills to `<spillDir>/<session>/bash-<ts>-<id>.txt` (`BASH_OUTPUT_BYTES = 30_000`) and `packages/agent/src/tools/Shell.ts` keeps about 15 kB head plus 15 kB tail inline with `; full output in <path>`. 30 kB x ~300 calls is a 1M-token conversation by itself.

## Today

Three places build a compaction node, from two different option sources.

| Where it is built | Node | Options come from | Exists when |
|---|---|---|---|
| `packages/sessions/src/graphs/Chat.ts` (`chatGraph`) -> `packages/agent/src/default/graphs/Conversation.ts` | plain `Summarize` (no checkpoints, no prune) | `compactionOf(config).options`: `summarize_over_tokens`, `over_ratio`, `keep_recent_turns`, `keep_recent_batches` | `summarisesHistory(config)`: `operations.summaries.session.enabled === true` and `compaction.options.strategy === "summarize"` |
| `packages/sessions/src/graphs/Compaction.ts` (`compacted`, `compactionNode`) | staged `Compact` (checkpoints, prune, `apply_checkpoints`) | the same `compactionOf(config).options` | `chatGraph` calls it only in the summaries-off branch, where `compactionNode` returns null; in practice only `compactedGraph` (evaluation) and `operationGraph` |
| `plugins/agent/src/Host.ts` (`compactedLoop`, through `registryAgent`) | staged `Compact` | `operationSettings(agentSettings.operations, "compaction.context").options` - not the session config | every session whose graph kind is null or whose `graphFor` returns null |

Chat session: `packages/sessions/src/Seed.ts` seeds type `chat` with `operations.summaries.enabled: true` and `operations.compaction.options: { strategy: "summarize", keep_recent_turns: 2 }`. `over_ratio` is not stored: 0.7 comes from `OPERATIONS["compaction.context"].optionDefaults` (`packages/core/src/operations/Names.ts`) and `OVER_RATIO` (`packages/agent/src/default/Defaults.ts`); the app repeats it as `DEFAULT_COMPACTION_OVER_RATIO` (`apps/agent-harness-app/src/features/settings/Settings.ts`). A fixed `summarize_over_tokens` is honoured as a `min()` in `compactionBudget`.

Sub-agent session: `ensureSubAgentSessionType` (`packages/sessions/src/services/SessionSubAgents.ts`) inserts type `subagent` with code, name and description only - no settings, no runtime. The child's session settings layer, written at creation in the same file, carries `harness`, `agent` (permissions, approvals, tools) and `references.paths` - no `operations`. So `effectiveRuntime` is null, the graph kind is null, and `registryAgent` builds `compactedLoop` with `over_ratio` from the option defaults (0.7). The summarising operation is switched on at the node by `placedOperations` (`packages/agent/src/operations/Wire.ts`), which treats "not set" as "on". A delegate therefore compacts at the default 0.7 and ignores every compaction option of the chat it belongs to: a chat set to 120,000 tokens does not pass that on, and a chat never gets the staged `Compact` (checkpoints, prune, `apply_checkpoints`).

What already follows the model: `Summarize.threshold` -> `windowShare` -> `generator.capabilities(modelId)` -> `compactionBudget(maxTokens, maxPromptTokens, maxOutputTokens, ratio, fixed)`; `packages/agent/src/harness/cli/Prompt.ts` uses the same function for replay. The ratio applies to whatever model the session runs, and a model switch is picked up on the next call. A capability failure falls back to `DEFAULT_CONTEXT_TOKENS` = 200,000. External harnesses (Codex, ACP) run their own loop and compact nothing of ours.

## Gaps

- G1. No single owner: three node builders and two option sources; chat uses the plain `Summarize` and never the staged `Compact`.
- G2. A delegate has no runtime and no `operations` layer, so it takes the code defaults and inherits none of the parent's compaction options (ratio, fixed cap, recent turns, strategy).
- G3. The default ratio is 0.7 and the budget reserves only the reply; nothing is reserved for the compaction call itself.
- G4. The trigger is computed against the session model's window only. If `summaries.session` is pointed at a different (smaller) model, the compaction request can overflow it.
- G5. `summarize()` has no ceiling: the read caps each tool result at 2,000 chars but renders text whole, so a text-heavy span close to the window makes an over-long compaction request.
- G6. DeepSeek's over-length 400 arrives as `invalid_request_error` with the text "maximum context length is N tokens", not `code: "context_length_exceeded"`; `openAiErrorMap` (`packages/core/src/converters/openai/Errors.ts`) does not map it, so `recoverable()` (`packages/agent/src/engine/Recovery.ts`) is false and `shrink()` never runs. `structured()` has no overflow recovery at all.
- G7. `placedOperations` switching `summaries.session` on is the only reason a delegate compacts; "off" is expressed as `summaries.session.enabled: false`, not as `compaction.enabled`.
- G8. Compaction absent for external harness sessions (documented; unchanged here).

## Required behaviour

- R1. Compaction is automatic for every session that runs our loop, chat or delegate, with no configuration.
- R2. The compaction options are the session tree's: the effective config of the session's type and session layer; a delegate inherits the parent's compaction policy (ratio, fixed cap, recent turns and batches, strategy, prune, checkpoints). A delegate may still differ in harness, model and permissions.
- R3. The trigger follows the model, per call: for a 1M-token model with a 33,168 reply it is 95% of the window, and the 5% headroom covers the reply and the compaction call itself (its prompt and its summary target).
- R4. A fixed `summarize_over_tokens` (for example 120,000) is a `min()` over the ratio threshold, in chats and in delegates, and is not set by default.
- R5. The compaction request always fits the summarising model's input limit: the read is bounded, and an over-long refusal is classified as a context overflow and retried smaller instead of failing the row and the turn.
- R6. Off is explicit: only an explicitly disabled operation or a strategy other than summarize stops compaction.

## Key changes

- `packages/agent/src/default/Defaults.ts`: `OVER_RATIO` 0.7 -> 0.95. `packages/core/src/operations/Names.ts`: `optionDefaults.over_ratio` 0.7 -> 0.95. `apps/agent-harness-app/src/features/settings/Settings.ts`: `DEFAULT_COMPACTION_OVER_RATIO`. Widen `CompactionOptionsSchema` if 95 is to remain reachable as a stored value.
- `packages/agent/src/default/Defaults.ts` (`compactionBudget`): add a compaction reserve beside the reply reserve:
  `threshold = min(ratio x window, window - reply - reserve, ratio x promptLimit, fixed)`
  with `reply = min(output, share x 0.5)` (as today) and `reserve = tokens(op_summaries_session system and JSON-schema instruction) + outputTokensFor(target)` (target at the cap, 6,000 -> 12,512). On 1M with 33,168 reply and about 14.5k reserve: `min(996,147, 1,000,896)` = 996,147 (95%), with 52,429 of headroom covering 33,168 + 14,512.
- `packages/agent/src/default/nodes/Summarize.ts` (`threshold`, `windowShare`): take the smaller of the session model and the summarising model (`capabilities(summariesAddress).input.maxTokens` minus prompt and target).
- `packages/sessions/src/graphs/Compaction.ts`: one `compactionOptions(config)` that reads `compaction.context` and applies defaults, never returning null; `compactionNode` builds the staged `Compact` for every session; `chatGraph` uses it instead of the plain `Summarize` branch in `Conversation.ts`, so chats get checkpoints, prune and `apply_checkpoints` too.
- `packages/sessions/src/services/SessionSubAgents.ts` and `packages/sessions/src/Seed.ts` (and the host seeding in `packages/host/src/Host.ts`): seed type `subagent` with `runtime: { graph: "chat" }` and an empty config; at child creation copy the parent's `operations.compaction.options`, the explicit on/off of `summaries.session` and `summaries.session`'s executor/prompt/budget into the child's session layer.
- `plugins/agent/src/Host.ts` (`registryAgent`): stop reading compaction options from `agent.settings.operations`; a session without a graph kind takes the same `compactionOptions(config)`. `placedOperations` no longer decides whether compaction runs.
- `packages/core/src/operations/Summarize.ts`: bound the read to the summariser's input limit minus prompt and target (lower `toolResultChars`, or drop the oldest covered messages from the read while keeping the previous summary and kept messages).
- `packages/core/src/converters/openai/Errors.ts` (or `callErrorOf` in `packages/core/src/converters/Boundary.ts`): use `isContextOverflow` on the message (`packages/core/src/bindings/Errors.ts`, already used for Bedrock and Ollama) so DeepSeek's 400 becomes `ContextOverflow` and `shrink()` runs; give `structured()` / `summarize()` an overflow retry with a tighter read.

## Tests and docs

- Update: `tests/agent/Compaction.test.ts`, `CompactionSettings.test.ts`, `Summarize.test.ts`, `tests/sessions/CompactionOptions.test.ts`, golden fixtures, `docs/COMPACTION.md` (default 70% -> 95%, the reserve, delegate inheritance), `docs/CONFIGURATION.md`.
- Check the `CHAT.supersedes` upgrade in `Seed.ts` still matches so existing chat types do not drift.
- New: a delegate with no config compacts at the default 95%; a chat with `summarize_over_tokens: 120000` hands the cap to its delegate; a 1M model's threshold includes prompt and target; a smaller summarising model lowers the threshold; a DeepSeek over-length 400 shrinks and retries.

## Open decisions

1. Is 95% taken before the reply reserve (effective 90 to 92% on 1M, as in R3) or after everything (`0.95 x (window - reply - reserve)`)?
2. Keep `MAX_OUTPUT_DEDUCTION` (0.5 x share) as it is? With a model whose configured output allowance is huge (393,216 on the DeepSeek link) it still pulls the trigger to about 57%.
3. Does a delegate copy its parent's compaction policy at creation (visible in its settings) or resolve it from the parent at run time?
