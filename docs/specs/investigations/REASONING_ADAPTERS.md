# Reasoning adapters: a model switch broke the session

Status: built (2026-12-03, branch `feature/reasoning-adapters`). How it works now is in [MODELS.md](../../MODELS.md), "Reasoning".

## The report

A session ran its first turn on GLM 5.3 (Bedrock, eu-north-1). The user then switched the model to Claude Haiku 5.5 with reasoning Medium, and the
turn failed: `messages.3.content.0.thinking.signature: Field required`.

## Root cause (confirmed live)

GLM 5.3 returns reasoning blocks with no signature. The history stores them as `reasoning` parts, and `bedrock/Converse.ts` replayed every one as
a `reasoningContent.reasoningText` block, adding `signature` only when the part had one. Anthropic requires every replayed thinking block to carry
its own signature, so a block from another family is refused. The same hazards ran the other way: Claude's signed (and redacted) blocks went to
GLM, Kimi, Grok and DeepSeek, which neither need nor understand them (Kimi K3 already failed on any replay, and carried a card flag for it). The
parts did not record who wrote them, and the one filter that existed (`caching.reasoning_replay: false`) was per card, not per origin.

Control cell of `bun run reasoning:matrix`, run against the old behaviour (GLM 5.3's block sent straight to Haiku 5.5 with adaptive thinking):
refused with `messages.1.content.0.thinking.signature: Field required`, the user's error.

## What was built

- `AiReasoning.origin`: the family (the lab of the offering's card) that wrote the block, stamped by the client on every answer, kept in the stored part
  (a missing value in an older history is `null`).
- One adapter per family (`packages/core/src/reasoning/`, registry in `Registry.ts`) saying how it is asked to think, whether the call thinks, and
  which earlier blocks it is sent back: `none`, `own`, or `own_signed`. The replay rule is one function; the client applies it before any binding
  and the Converse and Ollama request maps apply it again.
- Claude's request validation (`bedrock/Claude.ts`) is unchanged and is the Anthropic adapter's `requestFields`; the other Bedrock families are the plain adapter, which
  refuses an effort (as before).
- A turn in progress whose tool calls carry another family's thinking cannot continue on Claude with thinking on: refused with a way out, never
  sent. A failed call stores nothing (`engine/Recovery.ts`), so a retry on the same model sends the same history as before.

## The live matrix (2026-12-03, `bedrock-eu`, `bedrock-us`, `bedrock-eu-north`, one call per declared level, a tool turn per offering, 30 switches)

`AWS_PROFILE=<dev profile> bun run reasoning:matrix`; prompts of one line, `maxOutputTokens` 2,000, sequential with a pause. `ok` means the call
completed and answered 391, then 392.

**A. Levels.** Every level a card declares was accepted, and every refusal of the guard before the call is the card's own.

| Offering | Levels called | Result | Reasoning block returned |
|---|---|---|---|
| Sonnet 5.5 | max, xhigh, high, medium, low | ok | signed at max; none at the others (adaptive chose not to think on a trivial prompt) |
| Haiku 5.5 | max, xhigh, high, medium, low | ok | signed at max, xhigh, high |
| Sonnet 4.6 | max, high, medium, low, off | ok | signed at max, high, medium |
| Haiku 4.5 | high, medium, low, off | ok | signed (budget clamped to 1,024 under the 2,000 cap, as designed) |
| GLM 5.3 | max, xhigh, high, medium, low (flat `reasoning_effort`) | ok | unsigned; none at low |
| Kimi K3 | max, xhigh, high, medium, low, off (sent as `none`) | ok | unsigned, 3 to 163 characters by level; none when off |
| Grok 4.7 | none declared (default) | ok | unsigned text and an opaque redacted block |
| Qwen3 Coder Next, GLM 5, DeepSeek V3.2 | none declared | ok | none |

**B. Two turns with a tool call.** All eight offerings ok (Sonnet 5.5, Haiku 5.5, Sonnet 4.6, Haiku 4.5 at medium; Grok, GLM 5.3, Kimi K3, Qwen, GLM 5,
DeepSeek by default).

**C. Switch (turn 1 on A, turn 2 on B with A's reasoning in the history).** Every cell is ok.

| A to B | Cell |
|---|---|
| GLM 5.3 to Haiku 5.5 medium (the report) | ok |
| GLM 5.3 to Sonnet 4.6 medium | ok |
| Grok 4.7 to Haiku 5.5 medium | ok |
| Kimi K3 to Sonnet 5.5 medium | ok |
| DeepSeek V3.2 to Haiku 5.5 medium | ok |
| Haiku 5.5 medium to GLM 5.3 | ok |
| Haiku 5.5 max (signed) to GLM 5.3 | ok |
| Haiku 4.5 high (signed) to GLM 5.3 | ok |
| Sonnet 5.5 medium and max (signed) to Kimi K3 | ok |
| Sonnet 5.5 max (signed) to Grok 4.7 | ok |
| Haiku 5.5 medium to DeepSeek V3.2 | ok |
| Sonnet 5.5 max (signed) to Haiku 4.5 high | ok |
| Sonnet 4.6 high (signed) to Haiku 5.5 max | ok |
| Haiku 4.5 medium (signed) to Sonnet 5.5 medium | ok |
| Haiku 5.5 medium to Haiku 5.5 low; Haiku 5.5 max to low | ok |
| Haiku 5.5 medium to Sonnet 5.5 medium | ok |
| Haiku 4.5 high to Haiku 4.5 low | ok |
| Sonnet 4.6 medium to off (signed block replayed with thinking off) | ok |
| Sonnet 4.6 off to medium | ok |
| Haiku 4.5 medium to off (signed block replayed with thinking off) | ok |

Control: GLM 5.3's unsigned block sent unfiltered to Haiku 5.5: **refused**, `messages.1.content.0.thinking.signature: Field required`.

Skipped (account cannot call): none.

## What the matrix settled

- A signed block crosses Claude generations (Sonnet 5.5 to Haiku 4.5, Sonnet 4.6 to Haiku 5.5): the family, not the model, is the unit of replay.
- Signed blocks may stay in the history when the next call turns thinking off, and when it changes the level: no refusal, so the adapter does not
  drop them then (`own_signed` keeps its own signed blocks whatever the next effort is).
- Cards corrected after reading Pi (below) and measuring: GLM 5.3 and Kimi K3 take a flat `reasoning_effort`, so their cards now declare `reasoning` (GLM 5.3 mandatory with five efforts; Kimi K3 with `off`). Every effort the Claude cards list was accepted. Grok (no Converse effort field), Qwen, GLM 5 and DeepSeek still declare none.
- Changing the system prompt and adding a tool between two turns, with the first turn's signed thinking in the history, was accepted (Haiku 4.5, Sonnet 4.6, Haiku 5.5): the "thinking is bound to the system prompt and tools" hazard that Pi guards with a beta field did not show on these models.

## Not run

- Ollama: the local server here has only an embedding model, so no thinking model could be called. The `own` policy and the `thinking` string are
  covered by `tests/core/ReasoningReplay.test.ts` only.
- The mid-tool-loop refusal (another family's thinking in the turn in progress) is a unit test only: a model cannot be switched inside one turn from the app.
- GLM 5 and DeepSeek V3.2 were not probed for an effort field; Grok has none on Converse.
- Opus and Fable are not in the catalogue, so they were not called; the Anthropic adapter handles them through the same generation table.

## What Pi does that we adopted / did not adopt and why

Reference: pi-mono (MIT), cloned at `references/pi-mono` (git-ignored, read only), `packages/ai`; notes in
[../references/pi-mono/01-reasoning-and-replay.md](../references/pi-mono/01-reasoning-and-replay.md). It was read after the first design was
built; the design held, and it added the rows marked adopted. Nothing was copied: the effort dialect and the id rule are re-implemented in our
registry, with the source named in a comment (`reasoning/FlatEffort.ts`, `wireToolId` in `bedrock/Converse.ts`).

| Pi | Here |
|---|---|
| `transformMessages` keeps thinking only from the same provider, api and model; another model's is dropped | Adopted as a rule, at family granularity: the live matrix shows Claude's signatures cross generations |
| Another model's thinking is never turned into text (it would read as part of the visible reply); but Bedrock sends a Claude block with no signature as a plain text block | Drop, not convert: not adopted for the text fallback, same reason as Pi's own comment |
| Only Claude takes `reasoningText.signature`; others reject the field | Same effect: only an `own_signed` family is sent a signature, and we never make one up |
| Kimi K3 fails on any replayed reasoning | Already ours (card flag); the family adapter now says `none` too |
| Kimi K3 and GLM 5.3 take a flat `reasoning_effort`; Kimi needs `none` for off (reasons at max when unset); GLM 5.3 cannot be turned off; Nova 2 and Grok have no Converse effort field | Adopted (`FlatEffort.ts`, cards), measured live: accepted at every level, Kimi `none` stops its reasoning |
| Tool call ids: `[^a-zA-Z0-9_-]` to `_`, 64 characters, call and result mapped together | Adopted (`wireToolId`) |
| Synthetic "No result provided" for orphaned tool calls; errored or aborted assistant messages skipped | Already ours: `aiContextCloseOpenToolCalls`, and a failed call's partial is never appended (`engine/Recovery.ts`) |
| Images replaced by a note for a model without vision | Not adopted: the client refuses by modality limits |
| Signed thinking bound to system prompt and tools (beta `thinking-binding-controls`, `block_binding ... drop_block`, rejected by 4.6) | Not adopted: a beta header, and changing system and tools between turns was accepted live on three Claude models. Revisit if one refuses |
| `allowEmptySignature` for Anthropic-compatible providers | Not adopted: no such provider here |
| Per-model compat flags (`supportsReasoningReplay`, `requiresThinkingAsText`, `requiresReasoningContentOnAssistantMessages`, `thinkingFormat` per family) | Same idea as our per-family adapter, in code per family instead of per-model flags. The OpenAI-compatible formats are not needed on Converse; a future OpenAI-compatible binding takes them from this list |
| DeepSeek V3.2 mirrors assistant content sent as an array of text parts in its own output, so Pi sends assistant content as a plain string; DeepSeek's own API wants an empty `reasoning_content` on replayed assistant messages | For the DeepSeek tool-call work (told to the lead): Pi has no DSML handling (no occurrence in `packages/ai`) |
