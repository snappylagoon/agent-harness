Status: Built and verified locally on 2026-12-13; exact models, isolated desktop runtime and branch checks passed.

# DeepSeek and OpenRouter defaults

## Scope and provider evidence

The shipped catalogue enables exactly these offerings, with no model discovery or implicit AWS fallback. Other provider bindings remain available through explicit configuration; the imported Bedrock catalogue is preserved under `tests/fixtures/model-catalogue/` for library regression coverage.

| Offering | Wire model ID | API base | Verified metadata limits |
|---|---|---|---|
| DeepSeek V4.1 Flash | `deepseek-flash` | `https://api.deepseek.com` | 1,048,576 context; 393,216 output |
| DeepSeek V4 Pro | `deepseek-v4-pro` | `https://api.deepseek.com` | 1,048,576 context; 393,216 output |
| OpenAI GPT-6 Luna | `openai/gpt-6-luna` | `https://openrouter.ai/api/v1` | 1,050,000 context; 128,000 output |

Authenticated model-list requests returned HTTP 200 and contained all three exact IDs. Only the requested records were inspected; the full lists were never imported into configuration. DeepSeek metadata declares low/high/max thinking efforts; Luna's configured efforts conservatively expose only disabled reasoning, which was verified. The deployment defaults to 8,192 output tokens and disabled reasoning; no prices are invented or copied from unrelated providers.

Authoritative sources consulted on 2026-12-13: [DeepSeek first call](https://api-docs.deepseek.com/), [models and limits](https://api-docs.deepseek.com/api/list-models/), [pricing and versions](https://api-docs.deepseek.com/quick_start/pricing/), [thinking and replay](https://api-docs.deepseek.com/guides/thinking_mode/), [OpenRouter Luna](https://openrouter.ai/openai/gpt-6-luna), and [OpenRouter API](https://openrouter.ai/docs/api_reference/overview). DeepSeek identifies `deepseek-flash` as V4.1 Flash 1017; the retired V4 Flash IDs were deliberately not configured.

## Pi and credentials

The local `pi` command resolves to `C:/Users/PC/.pi/agent/bin/pi.ps1`, which launches Node through `pi-launcher.js`. The installed Pi 1.8.0 provider metadata in `models-store.json` lists the three exact requested IDs with API `openai-completions`, matching base URLs, and display names. `settings.json` has no selected default provider/model; its only field is the changelog version. `auth.json` contains no provider credentials. `models.json` overrides OpenRouter authentication with a PowerShell encoded command; its decoded logic reads `OPENROUTER_API_KEY` from environment scopes including User, with no network or filesystem access or mutations. The resolver was classified without printing its command or output. Pi's adapter uses DeepSeek thinking parameters and assistant reasoning replay; its environment-key map names `DEEPSEEK_API_KEY` and `OPENROUTER_API_KEY`.

For both credential names, Process and User values were present and equal (boolean comparison only). No key was printed, copied into a file, or passed as an argument. Harness rows use `credential_ref: secret:env:DEEPSEEK_API_KEY` and `secret:env:OPENROUTER_API_KEY`; the provider plugin resolves them through the supported secrets seam or process environment. The harness has no dependency on Pi, its command resolver, or its runtime. Pi configuration and global environment were unchanged.

## Bounded live evidence

Calls used the final three-offering catalogue through `defaultClient` and the real HTTP bindings/converters. Each used a 30-second cancellation timer and one configured HTTP attempt. Completion prompts requested `OK`; tools declared one benign `echo({word: string})` function and supplied the result `OK`. Normal calls capped output at 128 tokens; the additional DeepSeek thinking continuations capped it at 512. Provider/model selection was captured through the client's `onStarted` hook; streaming deltas were observed through `onDelta`. No benchmark was run.

| Wire ID | Non-stream completion | Streamed tool call | Streamed continuation | Extra thinking-mode tool/continuation |
|---|---|---|---|---|
| `deepseek-flash` | `OK`, 585 ms, 1 output token | `echo({word: "OK"})`, 678 ms | `OK`, 727 ms | low effort: 855 / 1,027 ms; 49 / 11 output tokens |
| `deepseek-v4-pro` | `OK.`, 1,018 ms, 2 output tokens | `echo({word: "OK"})`, 782 ms | `OK`, 1,183 ms | low effort: 946 / 1,038 ms; 55 / 37 output tokens |
| `openai/gpt-6-luna` | `OK`, 575 ms, 5 output tokens | `echo({word: "OK"})`, 826 ms | `OK`, 498 ms | not claimed |

The first Luna streamed tool request failed locally with `stream_out_of_order`: its trailing usage frame repeated the already delivered `tool_calls` finish reason with an empty delta. One bounded diagnostic call established the exact frame sequence. The stream converter now suppresses that repeated empty terminal choice while retaining usage; regression evidence covers it, and the final Luna calls above succeeded. No provider or model substitution was used.

DeepSeek uses `connection.dialect: deepseek` on the existing OpenAI-compatible binding. The converter maps disabled reasoning to `thinking.type: disabled`, low/high/max to enabled thinking plus `reasoning_effort`, sends the output cap as `max_tokens`, and converts stored assistant reasoning into `reasoning_content`. The client preserves its own reasoning for this dialect while leaving legacy Bedrock replay behavior intact. Both thinking-mode continuations used messages converted from actual harness results, proving the stored-message replay path.

## Desktop/runtime and limits

A separate Bun subprocess booted the complete `config/plugins.desktop.yaml` with an isolated temporary database and directories, inherited credentials, and the actual desktop default `deepseek:deepseek-flash`. All plugins became active; its registry listed exactly the three offerings and only providers `deepseek` and `openrouter`; embedding was `none`. Its own `host.client.text` calls succeeded: Flash `OK` in 489 ms, Pro `OK.` in 1,303 ms, Luna `OK` in 602 ms, each capped at 16 output tokens. The host was disposed and its temporary directory removed.

The running main desktop, sidecar and port 1420 were untouched. This verifies a fresh desktop plugin runtime, not the environment or bundled resources of an already running Tauri process. Rebuild/package the resources and start the desktop from an environment with these keys to activate the change; a desktop already running with stale inherited credentials requires a restart. No claim is made that the existing desktop has received the new defaults.

Operation chains already use the selected chat model through the inherited chat executor; there is no Bedrock operation chain to replace. Embeddings remain disabled; keyword/grep/glob search is available, semantic/hybrid search is unavailable without an explicitly configured embedding provider. No chat model is presented as an embedding or reranking model. Existing user catalogue additions, session model choices and launcher overrides remain intentional user overrides and are not rewritten. The offline standalone consumer retains its scripted provider/default for tests and demos; desktop configuration uses the real default.

## Checks

- 1,155 focused/core tests passed across 66 files; after the final fallback/default and empty-replay assertions, the relevant 181 tests passed across eight files. The final shipped-catalogue BDD and provider-default checks passed 17 tests across two files.
- `bun run test:guards`: 43 passed, zero failed; `bun run docs:check`: 58 files, no problem. `git diff --check` against branch base passed.
- Root tests/examples/scripts, core, provider plugin and desktop TypeScript checks passed. The changed-file credential-value scan found zero leaks.
- No command or provider call went stale. The unsupported Bun `--reporter=spec` option was replaced with Bun's verbose default; an initial test load failure was resolved by a frozen-lockfile dependency install. The temporary first live script called a nonexistent client cleanup method after its requests; it was corrected without rerunning successful DeepSeek completions.
