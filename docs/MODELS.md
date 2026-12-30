# Models

No model is listed in the code. What a model is, who serves it and what it costs are two YAML files you edit:

| File | Holds |
|---|---|
| [`config/model_labs.yaml`](../config/model_labs.yaml) | **labs** and their **model cards**: what each model is, whoever serves it (modalities, window, parameters, reasoning, a list price) |
| [`config/model_providers.yaml`](../config/model_providers.yaml) | **providers** (protocol, connection, defaults) and their **offerings**: one model as one provider serves it, with its own limits, parameters, prices |

The shapes are OpenRouter's model object and endpoint object ([research/openrouter-model-card.md](specs/research/openrouter-model-card.md)),
in snake_case in YAML and camelCase in code (`AGENTS.md`). The field reference below describes the supported fields. The decisions
are in [MODEL_CATALOGUE_PLAN.md](specs/MODEL_CATALOGUE_PLAN.md); prices in [PRICING.md](PRICING.md).

A Claude on Bedrock needs no offering: it resolves from its id (`core/bindings/bedrock/Describe.ts`, with a floor of 200k context and
32k output). An offering is for a model with more room than that, or one the binding does not know.

## Shipped defaults

Four offerings are enabled:

| Address | Display name |
|---|---|
| `deepseek:deepseek-flash` | DeepSeek V4.1 Flash (direct) |
| `deepseek:deepseek-v4-pro` | DeepSeek V4 Pro (direct) |
| `openrouter:openai/gpt-6-luna` | OpenAI GPT-6 Luna (OpenRouter) |
| `openrouter:~google/gemini-helium-latest` | Google Gemini Helium (latest, OpenRouter) |

The desktop starts on Flash. Both providers are catalogued; no discovery imports extra models. The credentials are `secret:env:DEEPSEEK_API_KEY` and `secret:env:OPENROUTER_API_KEY`; values stay in the sidecar environment or the configured secrets store. Prices are omitted, so unverified costs remain null. Embeddings are disabled; no embedding or rerank offering ships. Other bindings and explicit user configurations remain supported. The Bedrock examples below illustrate configuration syntax; their old deployment is retained only as test fixtures.

See [live verification](specs/reports/DEEPSEEK_OPENROUTER_DEFAULTS.md) for exact IDs, authoritative sources, parameters, calls and runtime limits.

## A card, an offering, a provider

A card (`model_labs.yaml`), addressed `<lab>/<card id>`:

```yaml
labs:
  - id: anthropic
    name: Anthropic
    models:
      - id: claude-sonnet-5-5
        name: "Claude Sonnet 5.5"
        context_length: 1000000
        architecture: { input_modalities: [text, image, file], output_modalities: [text], tokenizer: Claude }
        top_provider: { max_completion_tokens: 128000 }
        supported_parameters: [max_tokens, stop, tools, tool_choice, reasoning]
        reasoning: { mandatory: true, supported_efforts: [max, xhigh, high, medium, low] }
        extensions: { caching: { cache_points: true } }
```

A provider and its offerings (`model_providers.yaml`):

```yaml
providers:
  - id: bedrock-eu
    protocol: bedrock_converse
    connection: { region: eu-west-1 }
    model_defaults: { overrides: { defaults: { max_output_tokens: 8192 } } }
    models:
      - { id: eu.anthropic.claude-sonnet-5-5, lab_model: anthropic/claude-sonnet-5-5, key: sonnet55 }
```

An offering that overrides its card, and one that is complete on its own:

```yaml
      - id: eu.acme.wiz
        lab_model: acme/wiz
        key: wiz
        context_length: 100000                       # this provider's window
        supported_parameters: [max_tokens, stop]     # narrows the card's list
        pricing: { prompt: "0.0000035" }             # replaces the card's prompt price, key by key
        discount: 0.1
        overrides: { input: { modalities: [text, image] } }   # narrows (a provider cannot add a modality)
      - id: own.model                                # no lab_model: complete on its own
        key: own
        context_length: 50000
        max_completion_tokens: 2000
        overrides: { input: { modalities: [text] }, output: { modalities: [text] } }
```

A model is called as `<provider id>:<offering id>`, for example `bedrock-eu:global.xai.grok-4.7`; its `key` (`sonnet55`) is a short name for
scripts and the live suite.

### The fields

Token limits are independent quantities. `context_length` is the combined context window; an offering's
`max_prompt_tokens` is its independently declared prompt ceiling; `max_completion_tokens` is the output ceiling.
`overrides.defaults.max_output_tokens` is a request default, not a model limit. An absent prompt ceiling stays unknown:
neither the context window nor the output ceiling supplies it. The host's `models.list` and `models.get` carry it as
`max_prompt_tokens` on the wire (`maxPromptTokens` in TypeScript), and the OpenRouter-shaped model endpoint list preserves it.

Provider discovery validates each advertised token limit as a positive safe integer. OpenRouter's `/models`
`context_length` supplies the window and `top_provider.max_completion_tokens` supplies the advertised top route's output
ceiling; that ceiling is not evidence about every route. Google's `inputTokenLimit` supplies the prompt ceiling and
`outputTokenLimit` the output ceiling; neither supplies a combined context window. OpenAI-compatible ID lists supply
availability only. `models.list` enumerates the catalogue's discovered and configured enabled offerings, including
incomplete metadata. If discovery fails for a provider, its configured offerings and the other providers' offerings
remain listed. The catalogue retries discovery on a later request after its cache interval. `models.get` exposes a
`resolution_error` when execution settings remain incomplete; calls still
require strict resolution. Neither listing nor metadata refresh rewrites YAML. Ollama's discovered model window is
distinct from the allocated `num_ctx` used by its converter; neither proves a prompt or output ceiling.

Cards and picker rows show Context, Max prompt and Max output independently, with exact token counts. Missing limits
read Unknown. An absent output ceiling reads N/A only when declared output modalities exclude text. A harness alias
does not inherit numbers from its name or a provider card.

- **Card**: `id, name, description, context_length, architecture { input_modalities, output_modalities, tokenizer, instruct_type },
  top_provider { max_completion_tokens, is_moderated }, supported_parameters, default_parameters { temperature, top_p }, reasoning
  { mandatory, default_enabled, supported_efforts, default_effort, supports_max_tokens }, expiration_date, knowledge_cutoff, pricing,
  extensions { caching { cache_points, cache_after_tool_results, cache_min_tokens, cache_points_max, cache_ttl_1h, cache_prefix_points_default, reasoning_replay }, embedding { inputs_per_call, mixed_inputs,
  normalize, purposes } }`. `cache_points` is ours, beside the standard's silence about caching. `cache_min_tokens` (the least prefix the provider caches), `cache_points_max` (cache points per request) and `cache_ttl_1h` (takes the 1-hour lifetime) and `cache_prefix_points_default` (the prefix points are on unless the agent says otherwise; Anthropic Claude cards only) are set only where the provider documents them; unset means unknown and nothing is built on it. Bedrock, from the AWS prompt caching page (read 2026-12-07): Claude takes up to 4 points in `system`, `messages` and `tools`, both 5 minutes and 1 hour; minimums are 4,096 (Opus 4.5 to 4.7, Haiku 4.5), 1,024 (Opus 4.8, Sonnet 4.6, Sonnet 5) and 512 (Opus 5, Opus 5.5, Sonnet 5.5, Haiku 5.5, Fable); the lookback is about 20 content blocks. Models the page does not list (Sonnet 4.5, Opus 4.1) have no figures here.
- **Modalities** are names (`text`, `image`, `file`, `audio`, `video`; outputs also `embeddings`, `decisions` and `rerank`) or typed descriptors:
  `{ type: image, supported_inputs: { formats, max_content_size_bytes, max_items } }`; a limit that is set is checked before the call,
  one that is unset is not. The text descriptor's `{ max_context_length: { value, unit: token }, max_prompt_length: { value, unit:
  character } }` gives the window and the most characters one text may have (a text over it is refused before the call, and the
  chunker never cuts a chunk over it). An embedding model's `dimensions` is the standard's descriptor on the `embeddings` output:
  `{ type: enum, values: [256, 512, 1024], default: 1024 }`.
- **Reasoning** efforts are `max, xhigh, high, medium, low, minimal, none`; `none` (does not think) is our `off`, and is listed exactly when
  `mandatory` is false.
- **Offering**: `id` (the wire id), `lab_model`, `key`, `enabled`, `context_length`, `max_completion_tokens`, `max_prompt_tokens`,
  `supported_parameters`, `pricing`, `discount`, `quantization`, `service_tier`, `supports_implicit_caching`, `provider_name`, `tag`, and
  `overrides` where a field has no endpoint spelling: `{ input: { modalities, limits, max_tokens, inputs_per_call, parameters, reasoning, ... },
  output: { modalities, max_tokens, dimensions, ... }, defaults: { max_output_tokens, temperature, top_p, reasoning, dimensions } }`. A field
  given both on the row and in `overrides` is an error.
- **Provider**: `id, protocol (bedrock_converse, ollama, transcribe_cpp, openai, openrouter, anthropic_messages, gemini_generate_content; the HTTP ones are in [CONVERTERS.md](CONVERTERS.md)), connection, credential_ref (a name, never a secret), model_source (catalogued |
  discovered), model_defaults { context_length, max_completion_tokens, supported_parameters, overrides }, enabled, models`.
- An unknown **field** is an error naming the file and the row, so a typo never drops a setting. An unknown **value** of an open enumeration
  (a modality, a parameter, an effort, a tokenizer, a quantization) is kept out of the capabilities and warned about, never fatal.

## Automatic metadata refresh

On a catalogue read, enabled configured exact identities served through Google or OpenRouter are checked against
their provider's documented model metadata endpoint. This is separate from availability discovery: other returned
identities are discarded and nothing is imported or enabled. OpenAI-compatible ID lists are not limit evidence.
Unsupported providers have no automatic limit refresh, and no official-page scraper is installed.

The process-local cache is a separate layer beneath all explicit card, provider-default, offering and user values.
It fills missing model-scoped context/prompt/output limits only; request defaults, prices, modalities, enablement,
credentials and personal YAML remain untouched. Rebuilding the catalogue after configuration changes drops the cache.
There are no persisted refresh changes, so no transactional bus notification is published. Later catalogue reads
observe refreshed data through the existing queries; there is no new polling loop.

Each provider has one request in flight, a maximum ten-second deadline and a one-hour refresh interval (the cache
option is bounded to five minutes through one day). Failures retain the last verified values and retry on a read
after the interval. Cancellation also retains that snapshot; late completions cannot publish it again.

| State | Event | Result |
|---|---|---|
| idle, ready, failed, cancelled | newer start | refreshing, retaining verified data |
| refreshing | matching success | ready, merge verified exact-identity limits |
| refreshing | matching failure or deadline | failed, retain verified data |
| refreshing | matching cancellation | cancelled, retain verified data |
| any | stale completion | unchanged |

`models.list` and `models.get` include optional `metadata_refresh` with phase, retry time and exact-identity evidence:
source URL, original source field, provider/model IDs, retrieval time and scope. The picker exposes refresh status and
the advertised evidence in its tooltip, separately from effective configured limits. Failed/cancelled or expired
verified data is labelled cached. Layer provenance still uses canonical paths such as `input.max_tokens`,
`output.max_tokens` and `max_prompt_tokens`; user patches are tracked at leaves so changing a request default does
not relabel sibling capabilities as user values.

OpenRouter's `top_provider.max_completion_tokens` is retained as `top_route` evidence. The response does not identify
a concrete serving route: refresh never promotes it to a general execution ceiling. Google's `inputTokenLimit`
and `outputTokenLimit` are model-scoped prompt/output evidence; the combined window remains unknown.
Installed-harness limit metadata, when supplied, carries its own exact model/source/time scope through discovery,
cache and protocol. Current descriptor aliases and adapters without documented token metadata remain unknown.

## From a resolved link to a converter

An address `<provider>:<model>` resolves through the catalogue to a provider and an offering (a link). `routeOf(resolved)` in `core/converters/Registry.ts` gives the converter of the provider's `protocol` and the `ModelRef` of the call: the provider's protocol and the wire id of the offering, which is what the converter (and its model table, for example the Claude generation read from a Bedrock id) is told. The Bedrock request map is the Bedrock converter's, so a request's bytes are the same as before ([CONVERTERS.md](CONVERTERS.md), Bedrock).

## Composer reasoning adaptation

The five local labels are Off, Low, Medium, High and xHigh. They express a portable user choice; `supportedEfforts` remains the model's native capability vocabulary. `core/reasoning/Choices.ts` is shared by the composer and core validation. It preserves supported native values, otherwise picks the next enabled effort at or above the requested rank, saturating at the highest supported level. This explicit monotonic rule supports future declared capabilities without inferring support from a model name. Off is available only when declared and non-mandatory; no enabled choices are advertised for empty, Off-only or unknown capabilities.

Browser consumers import these helpers and `providerDisplayName` from the exact public entry `@agent-harness/core/ModelSelection`. It contains only pure selection logic and the shared effort vocabulary; it does not load generation schemas, clients, provider bindings or server I/O. Generation settings retain their existing effort exports through the same vocabulary owner. The client SDK remains protocol-only.

| Offering | Off | Low | Medium | High | xHigh |
|---|---|---|---|---|---|
| `deepseek:deepseek-flash` | thinking disabled | low | high | high | max |
| `deepseek:deepseek-v4-pro` | thinking disabled | low | high | high | max |
| `openrouter:openai/gpt-6-luna` | `none` | low | medium | high | xhigh |

Direct DeepSeek's native enabled levels are low/high/max. Requests use `thinking.type: enabled` plus `reasoning_effort`; Off uses `thinking.type: disabled`. The local top choice deliberately reaches native max. Luna accepts none/low/medium/high/xhigh/max through OpenRouter's `reasoning.effort`. No model-specific exception is needed for these capabilities. Both deployment providers default to Off, even though their upstream defaults enable thinking. Model cards retain creator/lab identity; the composer groups by serving provider instead.

Resolved defaults and requests use the same adapter before unsupported-effort validation and protocol conversion. A model requiring reasoning still refuses Off, and a non-reasoning model refuses enabled requests. Legacy minimal/max configuration or stored session values remain accepted: a natively supported value is preserved, otherwise normalized by the same rank rule. The UI displays minimal/max as Low/xHigh and retains local choices on model switches. Direct DeepSeek replays its assistant reasoning as `reasoning_content`; OpenRouter's OpenAI adapter preserves its structured reasoning details across tool continuations. Other families keep their existing replay/signature policy and call cancellation remains owned by `AiCall`.

Current metadata, authoritative sources, sanitized live calls and browser evidence are in [the verification report](specs/reports/2026-12-13-composer-provider-reasoning.md). Run `bun scripts/VerifyComposerReasoning.ts --live` only when bounded real provider calls are intended and the two environment credentials are available; it logs selected effort, emitted reasoning fields, timing and success without credentials or reasoning contents.

## Add, remove or override a model

1. Add a card under its lab in `model_labs.yaml` (and the lab, when it is new), unless the model has none to share.
2. Add an offering under its provider in `model_providers.yaml`: `lab_model`, the wire id, a `key`. A region we do not have is a new provider
   row with `protocol: bedrock_converse` and `connection: { region: ... }`.
3. To remove one, delete the row or set `enabled: false`. To serve one card from two providers, write two offerings: each overrides its own
   context, parameters, modalities (narrowing) and prices.
4. Call it as `<provider>:<id>`.
5. Or edit the user layer instead of the shipped files: `model_catalogue.apply` (the app's Models tab, the agent's `model_edit`) writes `models.user.yaml` after the parser has accepted it (see "Edit it from the app, the host or the agent").

Both files are checked together when `defaultClient()` first runs, and every enabled offering is resolved at load: a bad row (an unknown
`lab_model`, a key used twice, a provider adding a modality its card lacks, settings that do not add up) is refused once, with the file, the
row and the address. In a running kernel the catalogue plugin follows the three files (and the desktop engine, which has no watcher, re-reads at once after a write through `modelsFiles`) and keeps the last good version through a bad edit.

### Merge rule

`resolve()` merges: the card, then the provider's `model_defaults`, then the offering. Numbers, flags, defaults and prices: the later layer wins.
Modalities, formats, `supported_parameters`, efforts and maxima: the later layer replaces, and may only narrow (a provider cannot make a model
see images or take a parameter). **Pricing**: the offering's keys replace the card's list price key by key (a key it leaves out keeps the
card's); its `overrides` list, when it has one, replaces the card's whole list; `discount` rides beside and takes over the pricing's own.

The production `Resolve.ts` pricing wrapper delegates field/list inheritance to
`mergeCataloguePricing` from the public `@snappylagoon/ai/catalogue` entry, then
validates the result with Harness's `AiPricingSchema`. Decimal strings, conditional
price overrides and field/source attribution stay intact. Rich capability/default
validation, reasoning adaptation and price evaluation remain Harness-owned.
The root/core pins and lock select the independently cleared AI 0.3.0 archive
from source `5c3fe2b4c5e89807eba8d625f4e5481ac81fe272`, with SHA-256
`5613776c52e3acd11b53ef13ceaa9f9d861cf12ea06ea2b249dc8f03fcea650d`.
The original adjacent provenance is preserved, including its candidate status.
Offline frozen-lock installation with lifecycle scripts disabled succeeded;
root/core package resolution selects 0.3.0.
Astra independently verified the scoped Harness pricing regressions: 32/32 passed
with 49 assertions, and scoped TypeScript 7.0.2 analysis passed. Full-suite and
production/live checks remain pending; this result does not establish live adoption.

## Limits a provider puts on a tool's schema

Bedrock refuses a whole request when one tool's input schema has an upper bound over 1,000,000 (`'maxLength' must not exceed 1000000`, seen with GLM 5.3 and the `obsidian-mcp` server). A request lists every tool, so one such tool of an MCP server would fail every turn. The Bedrock binding therefore leaves out a `maxLength`, `maxItems` or `maxProperties` over that limit when it builds `toolConfig` (`boundedSchema`, `core/bindings/bedrock/Converse.ts`). The server still checks its own input, so nothing is loosened.

## Models that write their tool calls as text

A model trained on its own tool-call syntax can write that syntax in a text block even though the tools were declared. DeepSeek V3.2 does:
on Bedrock (`deepseek.v3.2`, `bedrock-eu-north`) the service parses the calls into Converse `toolUse` blocks but leaves the opening marker
`<｜DSML｜function_calls` in the text. The card is right (`tools`, `tool_choice` are supported; they work). `core/generation/TextToolCalls.ts` keeps a registry
of per-family parsers (DSML first) and the Bedrock binding applies it to each finished generation: a marker beside real tool calls is cut from the
text; a complete DSML block with no real call is read into tool calls, only for declared tools whose arguments fit their schema; anything else
is the error `tool_call_as_text` ("The model wrote a tool call as text and it could not be parsed"), nothing is run and no step is counted.
Text streamed before the answer ended has already been shown live. Record: [specs/investigations/DSML_TOOL_CALLS.md](specs/investigations/DSML_TOOL_CALLS.md).

## The user layer

A third file, `models.user.yaml` (path in `AGENT_HARNESS_MODELS_USER`; it need not exist, and nothing is created until the first write), lays the person's
own rows over the two shipped files. It holds four lists: `labs`, `models` (cards, id `<lab>/<id>`), `providers` and `links` (offerings, id
`<provider>:<wire id>`). A row whose id ships patches it: only the keys written change, the rest of the shipped row stays, and `key: null` clears
a field. A row whose id does not ship is a new row. `hidden: true` hides a shipped row (hiding a provider hides its links). A patch or `hidden` for a row
that no longer ships is kept and reported as an orphan in `warnings`, never fatal. The shipped files are parsed first, alone; the merged rows then go through
the same parser, so an error in a user row names `models.user.yaml` and the row. `ModelFiles.patched` says which fields the user layer set on each shipped row
(its provenance, so a page can show what is overridden) and `ModelFiles.hidden` which shipped rows it hides.

A call resolves its model through the links catalogue (`core/models/Route.ts`, `resolveRoutes`; [CONVERTERS.md](CONVERTERS.md)): a card id lists every link (offering) of the card, an address `<provider>:<wire id>` is one link. `provider.only` and `provider.ignore` pick providers by id, `provider.order` ranks them, `provider.allow_fallbacks: false` keeps the first candidate only, `provider.require_parameters: true` makes a parameter the model does not list a refusal instead of a drop, and `models` adds fallback cards after every link of the first. A link whose capabilities refuse the request is skipped; the next link is tried only after a retryable failure, once the binding's own retries are spent and before anything was delivered. An empty answer is the `no_route` request error; a name with no colon is a card id, so an unknown one is `no_route`.

A model can be asked for by its card id (`vendor/slug`) with an optional `provider` preference (`only`, `order`, `allow_fallbacks`), or by the
`<provider>:<wire id>` shorthand; a card id wins when both read (`core/models/Identity`). Historical addresses retain their fixture coverage in
`tests/core/ModelCatalogueFile.test.ts`, against `tests/fixtures/model-catalogue/golden-addresses.json`; the enabled deployment is the four-offering catalogue above.

## Where the files are

`AGENT_HARNESS_MODEL_LABS` and `AGENT_HARNESS_MODEL_PROVIDERS` (paths; a path that does not exist is an error), else `config/model_labs.yaml`
and `config/model_providers.yaml` under the working directory, else the copies beside the source. A missing file is empty; with no providers file a process has no implicit providers. `OLLAMA_BASE_URL` and `OLLAMA_CONTEXT_LENGTH`, when set,
replace the connection of the provider called `ollama`.

### Profiles

A profile name is searched first in `local/profiles/<name>/`, then in `config/profiles/<name>/` (see [LOCAL_EXTENSIONS.md](LOCAL_EXTENSIONS.md)).

`config/profiles/<name>/` holds a pair of these files for one machine; point the two variables above at them to use it. `pc-aws-sso` is this PC's: the DeepSeek and OpenRouter providers of `config/`, plus the three Bedrock providers (`bedrock-eu`, `bedrock-us`, `bedrock-eu-north`) with the AWS SSO login named in `connection.profile` (`root-dev`; run `aws sso login --profile root-dev` first). The shipped files in `config/` are unchanged. A profile does not copy the local speech models: the host adds the `local` provider to every profile, so a profile written before it existed still lists the speech models (`tests/api/SpeechCatalogueFiles.test.ts` checks the shipped files and each `config/profiles/*`). The desktop engine mounts the Bedrock provider plugin (`apps/agent-harness-api/resources/plugins.desktop.yaml`, row `bedrock`; it registers a binding only for a provider row with protocol `bedrock_converse`, so the shipped catalogue gets none). A model is listed and resolved only when its provider has a binding: without that row a profile's Bedrock models were left out of the picker and an address answered `unknown_provider` ("no provider 'bedrock-eu' in the catalogue"). The engine runs with a cleared environment, so the profile is chosen when the managed desktop is built: `AGENT_HARNESS_MODEL_PROFILE=<name>` copies `config/profiles/<name>/` into the engine bundle (`AGENT_HARNESS_MODEL_LABS` and `AGENT_HARNESS_MODEL_PROVIDERS` name single files and win over it). For this PC, in PowerShell, after `aws sso login --profile root-dev`:

```
$env:AGENT_HARNESS_MODEL_PROFILE = "pc-aws-sso"; $env:AGENT_HARNESS_DEV_AWS_PROFILE = "root-dev"; bun run agha:prepare:windows:local
```

Then build and run the managed desktop as before. The Bedrock models stay unreachable from an engine built without the second variable, which is the dev-only AWS restore described below.

`profile.yaml` of a profile may also hold `default_model` (the engine's agent model) and `operation_models`, a map of operation id to model address, for example `operation_models: { "catalogue.select": "<provider>:<model>" }`. Each address must be an offering of the profile and each key must be an operation id of the operations table (`packages/core/src/operations/Names.ts`); a non-map value, an unknown operation id or an address that is not an offering stops the build with `<profile.yaml>: operation_models['<id>'] '<address>' is not an offering of profile '<name>' (has: ...)`. Like `default_model`, it is read when the managed desktop is built (`operationModelsEnv`), handed to the engine as `AGENT_HARNESS_OPERATION_MODELS` (a JSON map; an invalid value stops `serve` with a clear error) and passed to the host as `HostOptions.operationModels`. It is the default executor of that operation: the host adds a `chat` executor with that model to the agent's operation settings unless they already set `executors` for that operation, so a session setting of the same operation wins, and with no entry nothing changes (the operation inherits the main model). An aspect-wide `executors` list in the session settings does not win over it; set the operation's own `executors` to do so.

### Stress profiles

`stress-mock` and `stress-mock-wide` (`config/profiles/`) are for the stress test only. They use no network and cost nothing. The one provider `stress` has no credential. The plugin `provider-stress` answers every call from a script (see [PLUGINS.md](PLUGINS.md) for its options). The models are `stress:mock` (the default), `stress:mock-fast`, `stress:mock-slow` and `stress:scripted`.

- Select one with `AGENT_HARNESS_MODEL_PROFILE=stress-mock` or `stress-mock-wide` when you build the managed desktop. For the breadth mode, run from source with the same variable.
- `stress-mock-wide` is the same profile with the caps raised to 64: the 4 model streams and the 3 running subagents (the `limits` option of the `stress` row).
- Each profile also mounts the stress door (`stress-door`, `@agent-harness/plugin-providers/StressDoor`). The door writes `<data>/stress/driver.json` for the stress driver.
- Only a `stress-*` profile may mount the door. `tests/guards/StressDoorOnlyInStressProfiles.test.ts` checks this: every `stress-*` profile mounts it once, no other plugin list mounts it, and no stress profile has a `credential_ref`.

Local Ollama (`ollama` provider, `http://localhost:11434`; override with `OLLAMA_BASE_URL`) is in the shipped catalogue and in `pc-aws-sso` with `ollama:qwen3.5:9b` as its listed model (more are found by discovery; the desktop engine mounts the Ollama binding in `apps/agent-harness-api/resources/plugins.desktop.yaml`). Pull it first: `ollama pull qwen3.5:9b`.

The `local` provider (protocol `transcribe_cpp`, no credential) is not written in the files: the host builds it from its speech catalogue and layers it into any loaded catalogue (`withLocalSpeech`; a file that defines its own provider `local` keeps it). It serves the models of that catalogue (`local:whisper-tiny`, `local:parakeet-tdt-v3`, ... all listed by `ai.transcriptions.models` whether downloaded or not; `speech.status` says which are ready), for the transcription kind only (audio in, text out); see "Local transcription" in [AI_API.md](AI_API.md). The host provides the engine; the plugin is `plugin-providers/Local`.

In `pc-aws-sso` Claude Haiku 5.5 is the first Haiku of `bedrock-eu`; GLM 5.3 is `bedrock-eu:global.zai.glm-5.3` (the only GLM 5.3 profile in eu-west-1; GLM 5.4 also exists in the Bedrock listing but has no card here). Pick Haiku as `bedrock-eu:eu.anthropic.claude-haiku-5-5` (regional rate) or `bedrock-eu:global.anthropic.claude-haiku-5-5` (global rate, 10 percent cheaper). Haiku 4.5 is `bedrock-eu:eu.anthropic.claude-haiku-4-5-20251001-v1:0` and the `global.` twin. All four are priced from the AWS Price List API as read on 2026-12-14 (the profile's YAML comment names the source); a prompt over 100,000 tokens pays Haiku 5.5's long-context override.


`bun run app:desktop:aws` runs `bun run app:desktop` with both variables set (`pc-aws-sso` and `root-dev`; `--model-profile` and `--aws-profile` change them), the same on every shell (`scripts/DesktopAws.ts`).

The desktop engine runs with a cleared environment, so it cannot find the AWS SSO login on its own. For a local dev build only, set `AGENT_HARNESS_DEV_AWS_PROFILE=<aws profile>` when running the managed-desktop build (the preparation step hands it, and `USERPROFILE`, to the engine's bundle step only): the engine bundle then restores `AWS_PROFILE` and `USERPROFILE` (the builder's home folder, where `~/.aws` lives) at start. Unset (the default) leaves the engine environment as it was. Never ship a build made with it.

### Edit it from the app, the host or the agent

The host's `model_catalogue.read`, `model_catalogue.apply` and `model_catalogue.test` (scope `config:admin`) and the agent's tools `model_catalogue` (read), `model_edit` (op `edit` or `test`; it asks a person every call) are one code path (`plugin-models/src/CatalogueEdit.ts`, `ConnectionTest.ts`); the plugin `models-tools` (`@agent-harness/plugin-models/Tools`) mounts the tools. They answer `models_not_configured` when no user file is set.

- **Read** gives the four lists with the merged `fields` (snake_case as in the files), `origin` (`shipped`, `user`, or `patched`), `hidden`, `enabled`, `refused` (why the row cannot be used, found by resolving it even when it is disabled) and, for a link, `inherited` (the layer each field comes from: `model`, `provider_default`, `link`, `user`). Disabled, hidden and broken rows are listed, unlike `models.list`.
- **Apply** takes `ops`, each `{ kind: lab|model|provider|link, op: upsert|unset|hide|reset, id, patch }`: `upsert` merges `patch` into the user row (a `null` clears the shipped value), `unset` clears the keys of `patch`, `hide` sets `hidden: true` on a shipped row and deletes a user row, `reset` drops the user layer's change of the id. The user file's rows with the ops applied are laid over the shipped files in memory and run through the real parser; a row that is refused, or a value that looks like a key (`sk-...`, `AKIA...`, a long hex or base64 token: only the name of a secret, `credential_ref: secret:env:NAME`, is kept), is `model_invalid` with one message per row and nothing is written. Otherwise the file is written atomically, `modelsFiles.refresh()` runs, and `models.list` shows it at once. It answers the rows touched.
- **Test** takes a `provider` or a `link` and never calls a model (no tokens). Ollama: `GET <base_url>/api/tags`, and for a link `POST /api/show` for the wire id. Bedrock: the AWS credential chain resolves for the profile and region, and the region's runtime endpoint answers; for a link the listing is not asked (no control-plane dependency), and the check says so. It answers `{ ok, latency_ms, checks: [{ name, ok, detail }] }`.

## Pricing

A card or an offering may carry `pricing`: USD per token as decimal strings (`prompt`, `completion`, `input_cache_read`, `input_cache_write`,
`overrides` by prompt size or time, ...), and an offering a `discount`. The cost of each call is computed from the RESOLVED offering's pricing, the
call's usage and the time (`core/models/Pricing.ts`, [PRICING.md](PRICING.md)) where the usage is recorded (`sessions/Usage.ts`): exact,
`null` while any part of it has no price (never $0). A model whose offering has no pricing stays unpriced (`costUsd: null`; there is no tenant price list).

The imported Bedrock catalogue fixture carries the historical AWS list prices described in [PRICING.md](PRICING.md#the-shipped-bedrock-price-list). The current four offerings have no configured price; their cost stays null unless a provider reports it or a verified price is configured.

## Import a model from OpenRouter

```
bun examples/ImportOpenRouter.ts <openrouter model id> [--provider <our provider id>] [--lab <lab id>] [--tag <endpoint tag>]
bun examples/ImportOpenRouter.ts meta-llama/llama-3.3-70b-instruct --provider bedrock-eu
```

It fetches OpenRouter's PUBLIC `/api/v1/models` (and `/embeddings/models`) and `/api/v1/models/{author}/{slug}/endpoints` (no key; first-party
`openrouter.ai` only; only the model id is sent) and prints YAML for a card and an offering in the shape of the two files: reasoning,
modalities, parameters, pricing strings, expiration date, tokenizer. The card carries no price (the standard's model-level price is an
aggregate); the offering carries the chosen endpoint's (the first, or `--tag`). Read it before merging: the offering's `id` is OpenRouter's
and probably not your provider's wire id, the price is OpenRouter's for that endpoint, and an embedding card has no dimensions in the
standard, so the script says to add them. Fetching and mapping are apart (`cardOf`, `offeringOf`), and the mapping is tested offline on the real
examples of the research file (`tests/fixtures/openrouter/`).

## Check what this account can call

```
bun examples/ProbeModels.ts
```

calls every keyed enabled chat model once (and embeds once with an embedding model) and prints which answered. A model the account has no
access to shows the provider error.

## The live tests follow the files

The Gherkin `models.feature` runs the core scenarios on every harness against every keyed chat model. Regenerate it after editing the files:

```
bun run gen:models-feature
LIVE=1 SKIP_OLLAMA=1 FILTER="The model catalogue" bun test tests/bdd/Live.bdd.test.ts
```

The decision-model loop has its own live scenarios (`FILTER=decision`, see [TESTING.md](TESTING.md)).

The shipped rows are the three chat offerings above. Historical Bedrock embedding limits remain covered by the imported catalogue fixture and [LIVE_BEDROCK_CHECK.md](specs/reports/LIVE_BEDROCK_CHECK.md); they are not enabled defaults.

## Reasoning

Models disagree on how to be asked to think, on what they return, and on what they take back. One adapter per family holds the answer
(`packages/core/src/reasoning/`): `Adapter.ts` is the interface and the replay rule, `Registry.ts` is the one list, and nothing else in the
code asks whether a model is Claude. The adapter of an offering is found by its card's lab (`lab_model: zai/glm-5.3` is `zai`), else by the
wire model id (a Bedrock binding that was handed only an id), else by the protocol; a model nobody claims gets the plain adapter.

| Family (lab) | Asked to think by | Efforts (from the card) | Returns | Sent back of the history |
|---|---|---|---|---|
| `anthropic`, Sonnet 5.5 and Haiku 5.5 | `thinking: {type: adaptive, display: summarized}` and `output_config.effort` | low, medium, high, xhigh, max; always thinks (no `off`) | signed `reasoningText`, or redacted | its own signed or redacted blocks |
| `anthropic`, Sonnet 4.6 | the same, or a budget (`reasoning_budget_tokens`) | off, low, medium, high, max | signed | its own signed blocks |
| `anthropic`, Haiku 4.5 | `thinking: {type: enabled, budget_tokens}` (low 1,024, medium 4,096, high 16,384, clamped under `max_output_tokens`) | off, low, medium, high | signed | its own signed blocks |
| `xai` (Grok) | nothing to send: it reasons unasked | none declared | unsigned text and an opaque redacted block | nothing |
| `zai`, GLM 5.3 | flat `reasoning_effort` (`reasoning/FlatEffort.ts`) | low, medium, high, xhigh, max; always thinks | unsigned text | nothing |
| `zai`, GLM 5 | nothing to send | none declared | none seen | nothing |
| `moonshotai` (Kimi K3) | flat `reasoning_effort`; `off` is sent as `none` (without a value it reasons at its maximum) | off, low, medium, high, xhigh, max | unsigned text | nothing (it fails when it gets it) |
| `deepseek` direct (`connection.dialect: deepseek`) | `thinking.type` and `reasoning_effort` | off, low, high, max | unsigned text | its own text as `reasoning_content` |
| `deepseek` on Bedrock, `qwen` | nothing to send | none declared | none seen | nothing |
| `ollama` (discovered) | `think: true/false` | off, high (when the model lists `thinking`) | `thinking` text | its own text |
| `fake` (test double) | n/a | as its test declares | n/a | its own |

Replay is decided per earlier reasoning block, by where it came from. The client stamps every reasoning block of an answer with the family
that wrote it (`origin` on the `reasoning` part, `AiReasoning`), and the request is built from the history with this rule
(`replayable` in `Adapter.ts`, applied by `replayableContext` in the client before any binding and again in the Converse and Ollama request maps):

- A family is sent only blocks it wrote. A block of another family is dropped, and so is the message when nothing else is left in it.
- A family that signs (Claude) is sent only blocks that carry the provider's signature or redacted data, unmodified. A signature is never made
  up. A block with no `origin` (a history stored before the field, or one an outside client sent) counts as Claude's only when it has a
  signature.
- A family that does not need reasoning back (`none`) is sent none. `caching.reasoning_replay: false` on a card forces this for one model.
- Claude asks that the assistant messages of the turn in progress (a tool loop after the person's last message) keep their thinking next to
  the tool calls. If those blocks were written by another model they cannot be sent, so the call is refused with "turn reasoning off for
  this model, or start a new turn" instead of failing at the provider. Blocks of earlier turns may always be dropped.
- A tool call id is sent as letters, digits, `_` and `-` only, at most 64 (`wireToolId`), the same for the call and its result, because a history that crossed models may carry ids another provider made.
- A failed call stores nothing: its partial reasoning is never part of the history, so a retry sends what the turn before it sent.

The reported failure (GLM 5.3 on the first turn, then Claude Haiku 5.5 with reasoning) was GLM's unsigned block sent as a Claude thinking block:
`messages.3.content.0.thinking.signature: Field required`. See [the investigation](specs/investigations/REASONING_ADAPTERS.md).

### Add a family

1. A file `packages/core/src/reasoning/<Family>.ts` exporting an `AiReasoningAdapter`: its `family` (the lab id), `replay` (`none`, `own` or
   `own_signed`), `thinks(settings)` and `requestFields(settings, {display})` that maps the common effort to the provider's fields or refuses
   what it does not take. A family with no dialect needs no file: `plainAdapter("<lab>")` is one line, and one that takes a flat `reasoning_effort` is `flatEffortAdapter("<lab>")`.
2. A line in `ADAPTERS` of `Registry.ts`.
3. A card in `config/model_labs.yaml` with `reasoning: { mandatory, supported_efforts }`, and the offering in `model_providers.yaml`.
4. A row in the table of `tests/core/ReasoningReplay.test.ts` (a history shape to the blocks sent), and a cell in `examples/ReasoningMatrix.ts`.

`bun run reasoning:matrix` calls every chat offering of the catalogue at each level it declares, with a tool call, and across the model
switches that matter (each cell is `ok`, `refused` with the provider's words, or `skipped`). It needs credentials (`AWS_PROFILE`), sends tiny
prompts, and ends with `STALE: <step>` and a non-zero exit when a call does not answer.

## What a model declares

The capability vocabulary is the model-card standard's, in camelCase (`packages/core/src/models/Capabilities.ts`).

- Input: `modalities` (`text`, `image`, `file`, `audio`, `video`), `limits` per modality (`text.maxChars`; `formats` as media types, `maxBytes`,
  `maxItems`, `maxPages` for a file, `maxSeconds` for audio and video), `maxTokens` (the context window, the text modality's
  `maxContextLength`), `parameters` (the standard's request parameters), `reasoning`, and for embeddings `inputsPerCall`, `mixedInputs`,
  `purposes`. `cachePoints`, `cacheAfterToolResults` and `reasoningReplay` are ours.
- Output: `modalities` (`text`, `image`, `audio`, `video`, `embeddings`, `decisions`, `rerank`), `maxTokens`, `streaming` (a text model streams), and for embeddings
  `dimensions` and `normalize`.

### Decision, rerank and extractions kinds

Beside text, image, audio, video and embedding, the settings have three more kinds (`packages/core/src/generation/Settings.ts`): `decision`, `rerank` and `extractions`. A model that produces `decisions` serves the `decision` endpoint (`/systemone` on the wire) (typed answers with a confidence to questions about a state) and extractions (typed values read from a text); a model that produces `rerank` scores documents for a query. `AiClient.decide`, `rerank` and `extract` take the OpenRouter request shape (`packages/openrouter`), resolve the address like any call, refuse a model without the modality as `unsupported_kind`, and try the offerings in order (a retryable failure falls to the next). The typed builders and readers are in `packages/core/src/decisions/`.

Backends of these kinds: `OllamaBinding.decide` posts to `{base_url}/v1/systemone` (the local server and Ollama cloud take the same path; the cloud differs by base URL and the bearer credential of the provider row; the pure wire is `converters/ollama/Systemone.ts`), and an endpoint the server lacks (404 without a model name, 405, 501) is the typed `unsupported_kind` error so the cascade moves on. `OpenRouterBinding` has `decide` (`POST {base_url}/systemone`), `rerank` (`POST {base_url}/rerank`) and `extract` (`POST` to the alpha `extractions` endpoint of OpenRouter, beside its `/api/v1`); each answer is checked with the generated schema, and a body that drifts is a `malformed_response` error, never a default answer. The LLM backend (`decisions/LlmDecider.ts`, `decideWithChat`) answers the same `DecisionsRequest` with one chat call, in a `structured` mode (a `json_schema` response format) or a `plain` mode (no response format, schema in the system text, tolerant reader, one retry), chosen by the card or the `jsonMode` option; `AiClient.decide` uses it for every text model (docs/DECISION_MODELS.md). A probability or confidence the model does not give is not invented: the answer then has no usable confidence and `readAnswer` reads it as `invalid`.
- The listing reports `decision` per model (`native`, `structured`, `plain` or `none`: how it serves a decision call, from `decisionEligibility` in core): read it, never recompute it.
- Over the API (`GET /api/v1/harness/models`, `models.list`) the capabilities keep these camelCase names and a set is an array: `reasoning.supportedEfforts`
  lists the efforts (`off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`), which is how the desktop app's model selector knows the levels of a model. An empty `supportedEfforts` says the model does not reason; `off` is in it exactly when `mandatory` is false. `tests/host/ModelsReasoning.test.ts` loads the shipped files through the sidecar's catalogue plugin and checks each Claude offering's efforts, in the REST encoding, against what the Claude binding accepts.
- A call is refused before it is made when it sets a parameter the model does not take, or sends a file beyond a limit that is set, or a text
  over `limits.text.maxChars`. An unset limit is unchecked.
- A lab model may carry `expiration_date`: past it, the model still resolves and the result says `deprecated`.
