# Pi (pi-mono): reasoning and replay across models

Paths are relative to `references/pi-mono/packages/ai/` (a git-ignored clone, MIT, read only). Read from source; nothing was run. Used for the
reasoning adapters ([../../investigations/REASONING_ADAPTERS.md](../../investigations/REASONING_ADAPTERS.md)).

## 1. Replay across models

- `src/api/transform-messages.ts`, `transformMessages(messages, model, normalizeToolCallId)`, is shared by every API adapter. A thinking block is kept only
  when its message came from the same provider, api and model id; then a redacted or signed block is kept even with empty text. Another model's thinking is
  dropped, not converted to text. A tool call's `thoughtSignature` from another model is removed and its id normalised, the results mapped to match.
- Second pass: a tool call with no result gets a synthetic error result, system messages between a call and its results are held back, and assistant
  messages that ended in error or abort are skipped. Images are replaced by a note for a model without vision.

## 2. Bedrock Converse (`src/api/bedrock-converse-stream.ts`, `catalog/providers/amazon-bedrock.ts`)

- Only Claude takes `reasoningText.signature`. A same-model non-Claude block is replayed as unsigned `reasoningText`; encrypted reasoning from non-Anthropic
  models is replayed as `redactedContent` bytes; `compat.supportsReasoningReplay === false` skips replay (Kimi K3: `InternalServerException` otherwise).
- Request fields: Claude adaptive (`thinking {type: adaptive, display}` + `output_config.effort`) or budget (`budget_tokens`); Kimi K3 and GLM 5.3 a flat
  `reasoning_effort` (GLM 5.3 low to max, no off; Kimi off as `none`); Nova 2 `reasoningConfig.maxReasoningEffort`; Grok no effort field; gpt-oss a flat
  clamped `reasoning_effort`; other GPT `reasoning.effort`.
- Newer Claude (not 4.6): `block_binding.prefix_mismatch_behavior: drop_block` with a beta, because signed thinking is bound to the system prompt and tools.
- Tool call ids: `[^a-zA-Z0-9_-]` becomes `_`.

## 3. Compat flags (`src/providers/compat-schema.ts`, `src/api/openai-completions.ts`)

Per-model flags: `requiresThinkingAsText`, `requiresReasoningContentOnAssistantMessages` (DeepSeek: an empty `reasoning_content` on replayed assistant messages
when reasoning is on), `thinkingFormat` (`openai`, `openrouter`, `deepseek`, `zai`, `qwen`, `chat-template` ...), `supportsReasoningEffort` (off for Grok, Z.ai,
Moonshot), `allowEmptySignature`. DeepSeek V3.2 through NVIDIA NIM mirrors an array of text parts in its output, so assistant content is always sent as a plain
string. No DSML handling exists in `packages/ai`.
