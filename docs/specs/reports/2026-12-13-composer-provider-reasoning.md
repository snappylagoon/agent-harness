Status: Built and verified locally on 2026-12-13 against main 3fd3861; the code is on dev (`packages/core/src/reasoning/Choices.ts` and the reasoning registry beside it, checked by reading on 2026-12-14). Native desktop activation and live provider runs stay pending gates (the swarm made no live model call).

# Composer provider identity and reasoning

The first identity error was `entryOf`: it substituted creator/lab identity for serving-provider identity. The first reasoning error was a stale Luna card declaring only disabled reasoning, followed by direct validation of portable composer labels against native effort sets. The correction groups by provider, retains creator metadata for search and model names, and shares `core/reasoning/Choices.ts` between local presentation, resolved defaults and the pre-binding request gate. The existing reasoning registry now preserves OpenAI reasoning details through OpenRouter tool continuations. Other family replay/signature and cancellation rules are retained.

## Metadata and sources

Checked [DeepSeek model metadata](https://api.deepseek.com/models) privately using the existing environment credential: exact IDs `deepseek-flash` and `deepseek-v4-pro`, names DeepSeek-V4.1-Flash and DeepSeek-V4-Pro, `effort.supported_levels: [low, high, max]`, `default_level: high`. [First-party thinking documentation](https://api-docs.deepseek.com/guides/thinking_mode/) and [chat parameters](https://api-docs.deepseek.com/api/create-chat-completion/) confirm the enabled/disabled toggle and native effort limits. Upstream reasoning is enabled by default; the deployment explicitly defaults to Off. The local top choice deliberately selects native max rather than DeepSeek's compatibility alias xhigh, which the provider maps to high.

[OpenRouter model metadata](https://openrouter.ai/api/v1/models) lists Luna's `reasoning` as `mandatory: false`, `default_enabled: true`, `default_effort: medium`, `supported_efforts: [max, xhigh, high, medium, low, none]`. The [exact Luna endpoint metadata](https://openrouter.ai/api/v1/models/openai/gpt-6-luna/endpoints) and [reasoning documentation](https://openrouter.ai/docs/guides/best-practices/reasoning-tokens) confirm reasoning and effort parameters and structured replay. The model card now reflects those facts; the configured OpenRouter provider still defaults to Off. OpenAI remains the creator and OpenRouter the serving provider addressed by this harness.

No model, wire address, key, credential reference, price or provider dependency was added. Pi, the running main desktop/sidecar and port 1420 were unchanged. Process/User key presence was true for both names and equality was true; subprocess hydration prefers User when available without printing values. Headers, secrets, resolver output and reasoning contents were never logged.

Reasoning availability has one named owner, `ReasoningChoiceKind`, and a discriminated state union: Levels carries a local default, None/Unknown carry no choice. Capability arrival derives that state; model selection carries a compatible local value or derives the destination default; a level-selection event saves a local value. The existing `ModelPick` union owns settled/in-flight/queued save transitions, and `AiCall` owns cancel/terminal transitions. The implementation adds no parallel save-state flags; focused tables cover mandatory-Off refusal, unknown/non-reasoning boundaries and legacy/default adaptation, while existing save/cancel/replay regressions remain active.

## Final adapter contract

| Offering | Off | Low | Medium | High | xHigh |
|---|---|---|---|---|---|
| `deepseek:deepseek-flash` | disabled | low | high | high | max |
| `deepseek:deepseek-v4-pro` | disabled | low | high | high | max |
| `openrouter:openai/gpt-6-luna` | none | low | medium | high | xhigh |

DeepSeek sends `thinking.type` and enabled `reasoning_effort`; OpenRouter sends `reasoning.effort`. Generic adaptation preserves supported native values, otherwise selects the next enabled native rank or saturates at the highest. The mapping is monotonic. Off never becomes enabled reasoning; mandatory models omit/refuse it. Empty, Off-only and unknown capabilities advertise no enabled choice. Legacy minimal/max remain valid settings: supported native values remain unchanged, unsupported values adapt through the same rule, and local display/saves use Low/xHigh. No model-specific override was required. The host advertises the resolved deployment default so upstream enabled defaults do not accidentally turn a fresh composer choice on.

## Bounded live evidence

`scripts/VerifyComposerReasoning.ts --live` used the final `defaultClient` catalogue, pre-binding adapter, HTTP bindings and protocol converters. Each call had a 30-second cancellation timer and a 2,048-token cap, with one configured HTTP attempt. Logging captured only selected effort/provider, emitted reasoning settings, completion shape, deltas, counts and timing. All calls used the exact requested model IDs; all returned successfully. High and Medium on DeepSeek have identical wire payloads, so one live representative verifies that unique mapping, with both local values covered by converter/gate tests.

| Model | Local effort | Emitted native effort | Completion | Duration |
|---|---|---|---|---|
| Flash | Off | thinking disabled | 391; no reasoning | 671 ms |
| Flash | Low | low | 391; 1 reasoning block | 470 ms |
| Flash | Medium | high | 391; 1 reasoning block | 489 ms |
| Flash | xHigh | max | 391; 1 reasoning block | 636 ms |
| Pro | Off | thinking disabled | 391; no reasoning | 1,175 ms |
| Pro | Low | low | 391; 1 reasoning block | 1,346 ms |
| Pro | Medium | high | 391; 1 reasoning block | 1,477 ms |
| Pro | xHigh | max | 391; 1 reasoning block | 1,654 ms |
| Luna | Medium | medium | streamed tool / continuation OK | 810 / 658 ms |
| Luna | Low | low | 391 | 477 ms |
| Luna | High | high | 391; 2 reasoning blocks | 1,758 ms |
| Luna | xHigh | xhigh | 391; 2 reasoning blocks | 1,577 ms |

The first Medium Luna tool request naturally returned no reasoning block. To prove actual reasoning replay, two additional High calls (`--continuation-only`) used a small arithmetic check before echo: streamed tool call, 100 deltas, 53 output tokens, 1 reasoning block, 1,896 ms; continuation emitted one preserved `reasoning_details` entry and returned OK in 489 ms. Tightening the verification to require a real reasoning block and check the actual echo argument prompted one final two-call verification: 100 deltas, 48 tokens, one reasoning block in 1,811 ms; the continuation replayed one detail and returned OK with four deltas/five output tokens in 515 ms. The tool result is its actual checked argument. Luna Off was already verified by the prior [defaults report](DEEPSEEK_OPENROUTER_DEFAULTS.md); enabled reasoning and replay are newly verified here. No provider effort was rejected and no request went stale. This verifies accepted settings and observed reasoning, not a guarantee of reasoning text on every prompt.

## Browser and persistence evidence

Orca's browser rendered the actual App/ModelSelector/ModelPicker at isolated port 1527 using the existing demo session backend. Its models list was generated from the real shipped files through `defaultClient.resolve`, host `offeringOf` and API `jsonable`, not handwritten desired capabilities. The fixture contained exactly three offerings and no credentials. These checks exercised rendered controls:

- All showed DeepSeek (two rows) and OpenRouter (one row), and the OpenRouter chip filtered to Luna while its name retained OpenAI.
- Luna displayed Off, Low, Medium, High, xHigh. Home/End and arrow input selected Off, Low, Medium and xHigh.
- Selecting Flash, Pro and Luna retained local xHigh across the three models.
- Sending the demo draft created a session with `{model: openrouter:openai/gpt-6-luna, reasoning: xhigh}`. Selecting Flash saved `{model: deepseek:deepseek-flash, reasoning: xhigh}`. Selecting Luna and using the slider saved `{model: openrouter:openai/gpt-6-luna, reasoning: medium}`, read back through the session API. Browser demo messages were synthetic; real provider evidence is the separate live run above.

Screenshots: [all providers and Luna xHigh](assets/composer-provider-reasoning-all.png), [OpenRouter filter and saved Luna Medium](assets/composer-provider-reasoning-saved.png). Preview fixtures, server and browser tab were task-owned and removed after verification; main runtime was never activated or restarted.

## Checks and limitations

- Final core/converter/replay/cancellation, provider plugins/HTTP bindings, host reasoning, shipped catalogue BDD and picker logic: 1,961 tests passed across 97 files (`--timeout 30000`), including resolved defaults and legacy values.
- Final composer/shared picker/settings/agent forms: 73 DOM tests passed; unrelated UI scenarios filtered out. Selection, keyboard, favourites, filtering, saving and carry-over remain covered. Existing React act warnings remain. The settings form no longer supplies the global scale for a chosen model with unknown/no reasoning support; an existing stored value remains readable.
- Root, core, host and full app (including scripts and app tests) TypeScript checks passed. Production app build passed, with its existing large-chunk and Vite config warnings.
- Guards: 43 passed; docs check: 58 files, no problem. No fixed prompts/tool descriptions/notes or evidence-gate rows changed. Diff whitespace and private credential-value scans passed in final review.

The initial broad test run hit a five-second host setup-hook timeout on a cold workspace; rerunning that host check alone passed, and the final combined run passed with a bounded 30-second hook allowance. Two old unsupported-effort assertions were updated to prove the new adaptation and mandatory-Off refusal. Bun rejects `--reporter verbose`, so verification used its default verbose reporter. The preview initially had an idle log without ongoing progress; only the task-owned server was stopped and restarted with timed HTTP health logging. No provider, test or build step exceeded the two-minute stale threshold. The main native desktop remains pending coordinator review, integration and activation; no native/full-suite run or push/merge was performed.

## Public browser entry follow-up

Coordinator review identified the new composer imports reaching directly into core source as a package-boundary bypass. They now import the exact public entry `@agent-harness/core/ModelSelection`, documented in [PUBLIC_API.md](../../PUBLIC_API.md), [MODELS.md](../../MODELS.md) and the changelog. The app declares its workspace dependency explicitly; the client SDK is unchanged. The core server index is not loaded by this entry, and the helper implementations still have one owner. The native effort vocabulary moved into the pure `reasoning/Effort.ts` leaf and is re-exported by generation settings to preserve all existing consumers and runtime mappings.

New consumer evidence resolves the entry from a temporary project outside the repository without the `repo` condition. A browser-target bundle test records the full runtime dependency closure and requires exactly four pure modules: `ModelSelection.ts`, `models/ProviderDisplay.ts`, `reasoning/Choices.ts` and `reasoning/Effort.ts`. This rejects accidental additions of schemas, clients, provider libraries or server I/O. Focused public-surface, generation-settings and selection tests passed 189 cases across five files. Root, core, host and full app typechecks passed; the production app build, frozen-lockfile check, 43 guards and 58-file docs check passed. No live calls were repeated because runtime mapping and request behavior are unchanged. No follow-up step went stale.
