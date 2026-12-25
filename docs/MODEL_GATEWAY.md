# The model gateway

> **Experimental** ([EXPERIMENTAL.md](EXPERIMENTAL.md)): no stability promise; it may change or be removed. Stub-tested only: the "Not verified" list below is open.

A coding CLI speaks one vendor's API: Claude Code speaks Anthropic's Messages API, Codex speaks OpenAI's Responses API. The model
gateway (`packages/harnesses/src/model-gateway/`) is a small local server that lets such a CLI run on **any model our own client
(`AiClient`, `packages/core`) can reach**: Bedrock, Ollama, an OpenAI model, anything with a binding. The CLI is told that the
gateway is its vendor's API; the gateway translates each request into one call of the agent's client and the answer back.

The gateway calls the client with a `ChatRequest` (the OpenRouter chat shape, built by `toChatRequest` from what its codecs decode) and gets back the deltas and the `AiTurn` the client makes of the binding's `ChatResult`; the provider converters of [CONVERTERS.md](CONVERTERS.md) sit under the bindings it reaches. A request through the gateway reaches the model as any other call does, so the routing of [MODELS.md](MODELS.md) (links, `provider` preferences, `models` fallback) applies to it. This document is the design, what was verified (with sources), what was not, and how to add another CLI.

## Design: a small hexagon

```
 Claude Code ──/v1/messages──────────┐                          ┌── AiClient ── Bedrock / Ollama / ...
 OpenAI client ─/v1/chat/completions─┼─►  codec ─► canonical ─► Gateway ─┤   (region, retries, cache points,
 Codex ─────────/v1/responses────────┘   (pure)    form       (server)  └    reasoning rules: the catalogue's)
                                          ▲          │
                                          └──────────┘  the answer, encoded in the format of the path
```

- **The canonical form is ours**, not a fourth wire format. Inbound it is the parts of a stored transcript (`system`, `messages`,
  `tools`, text settings), which the gateway builds into a `ChatRequest` with the core's `toChatRequest` (the one place a
  transcript becomes the chat shape, with the conversation rules of `aiConversationIssue` checked first); outbound it is
  `AiStreamEvent` / `AiTurn` / `AiCallError`. The client produces these from the binding's `ChatResult` and chunks, so no
  format is ever translated into another.
- **A codec is a set of pure functions** (`IGatewayCodec` in `Codec.ts`): `decode(body)`, `encodeStream(events, options)`,
  `encodeMessage(generation, options)`, `errorBody(error)`, `requestErrorBody`, `statusBody(401 | 404)`. No server, no
  network, no model: tested with exact fixtures.
  - `codecs/Anthropic.ts` (`anthropic`): `POST /v1/messages`, `POST /v1/messages/count_tokens`
  - `codecs/OpenAiChat.ts` (`openai-chat`): `POST /v1/chat/completions`
  - `codecs/OpenAiResponses.ts` (`openai-responses`): `POST /v1/responses`
  - `codecs/OpenAiCommon.ts`: what the two OpenAI codecs share (error object, function tools, `tool_choice`, sampling knobs)
- **The gateway** (`Gateway.ts`, `startModelGateway(generator, address, { routes })`) is the only part with I/O. It listens on
  `127.0.0.1`, port chosen by the system, for the length of one turn. It authenticates with a per-turn token, picks the codec
  by path, decodes, binds the request to a model, calls the client, encodes the answer, and cancels the call when the CLI goes
  away.

### What the gateway decides

| | |
|---|---|
| **Auth** | `Authorization: Bearer <token>` (Claude Code's `ANTHROPIC_AUTH_TOKEN`, Codex's `env_key`, any OpenAI client's key) or `x-api-key: <token>` (Anthropic SDK). Compared in constant time. No or wrong token: `401` in the format of the path asked, before anything is decoded; the model is never called. |
| **Unknown path / method** | `404` in the format of the path (the first codec's for an unknown one). Only `POST` on the paths above is served. |
| **Bad body** | `400` in the format's own error shape (`invalid_request_error`). |
| **Model routing** | The request's `model` field is looked up in `routes` (`{ "fast": "bedrock-eu:eu.anthropic.claude-haiku-4-5-20251001-v1:0" }`); any other name, whatever the CLI sends, is the turn's own address. A CLI can therefore never spend on a model nobody chose. The `model` the CLI sent is echoed in the answer. |
| **Limits** | `maxTokens` is capped at the model's output ceiling (left to the model's default when the format sets none); `temperature` and `top_p` are dropped for a model that rejects them; a forced tool choice is dropped when no tools are declared. |
| **Cache points** | Anthropic only: where Claude Code marked `cache_control`, at most two, as the model allows. The OpenAI formats mark none. |
| **Errors** | Before the stream begins: an HTTP error in the format's shape (429 and 5xx are what the clients retry). After it began: the format's own failure event. |
| **Cancel** | A client that disconnects closes the stream, which cancels the call, so the model stops. |
| **Content** | A stream that ends with the generation and no deltas (a test fake; no binding does) is given the deltas the generation is made of (`withContent`), so every codec writes the content it carries. |
| **Accounting** | None. The gateway is not the agent's turn: nothing is recorded or spent here. What the CLI ran is what the CLI reports. |

### What each codec maps

| Canonical | Anthropic Messages | OpenAI Chat Completions | OpenAI Responses |
|---|---|---|---|
| system text | `system` (string or blocks; Claude Code's billing-header block dropped); a `system` message later in `messages` is user text where it stands | `system` / `developer` messages (one that is not first is user text where it stands) | `instructions` and `developer` / `system` input items (same) |
| user text, image | `text`, `image`, `document` blocks | string or `text` / `image_url` parts (data URIs only; a URL is named, not fetched) | string input, `input_text`, `input_image` |
| assistant text | `text` block | `content` | `message` item, `output_text` |
| tool call | `tool_use` block | `tool_calls[]` (`id`, `function.name`, `function.arguments` as JSON string) | `function_call` item (`call_id`, `name`, `arguments` as JSON string) |
| tool result | `tool_result` block in a user message (becomes a `tool` message) | `tool` message with `tool_call_id` | `function_call_output` item with `call_id` |
| parallel calls | several `tool_use` blocks | several `tool_calls` and several `tool` messages | several `function_call` and `function_call_output` items |
| reasoning | `thinking` / `redacted_thinking` blocks, signature kept and replayed | not sent | `reasoning` items are OpenAI's own (encrypted) and are **dropped** on input; a model's reasoning text is sent as a `reasoning` item with a summary |
| tools | `input_schema` tools; server tools (no schema) left out | `type: "function"` | `type: "function"`; `namespace`, `web_search`, `custom` and other types left out |
| `tool_choice` | `any` / `tool` | `"required"` / named function / `"none"` withdraws the tools | same |
| limit | `max_tokens` (required) | `max_completion_tokens` (else `max_tokens`) | `max_output_tokens` |
| sampling | `temperature`, `top_p`, `stop_sequences` | `temperature`, `top_p`, `stop` | `temperature`, `top_p` |
| usage | `usage.input_tokens`, `output_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens` (input excludes cache) | `prompt_tokens` (= input + cache read + cache write), `completion_tokens`, `prompt_tokens_details.cached_tokens` | `input_tokens` (same sum), `output_tokens`, `input_tokens_details.cached_tokens` |
| stop reason | `end_turn`, `tool_use`, `max_tokens`, `stop_sequence`, `model_context_window_exceeded`, `refusal` | `stop`, `tool_calls`, `length`, `content_filter` | `completed`; `incomplete` with `incomplete_details.reason` `max_output_tokens` or `content_filter` |
| stream | `message_start`, `content_block_start` / `delta` / `stop`, `message_delta` (stop reason, usage), `message_stop` | `chat.completion.chunk` `data:` events, last one `finish_reason`, usage chunk only with `stream_options.include_usage`, then `data: [DONE]` | `response.created`, `response.in_progress`, per item `response.output_item.added` ... `response.output_item.done`, then `response.completed` / `incomplete` / `failed`; every event has `sequence_number` |
| failure after the stream began | `event: error` (`rate_limit_error`, `overloaded_error`, `api_error`) | `data: {"error": ...}`, no `[DONE]` | `response.failed` with `error.code` (`rate_limit_exceeded`, `context_length_exceeded`, `server_error`) |
| HTTP failure | `{"type":"error","error":{"type","message"}}`; 429, 529, 400 (`prompt is too long` makes Claude Code compact) | `{"error":{"message","type","param","code"}}`; 429, 503, 400 (`context_length_exceeded`) | same as Chat |

## Claude Code and Codex on the gateway

- **Claude Code** (`bindings/ClaudeCode.ts`): behaviour unchanged. For a Bedrock model that is not Anthropic's, `route()` sets
  `modelEndpoint` and `startModelEndpoint` starts a gateway; Claude Code gets `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN` and no
  API key. (An Anthropic model on Bedrock keeps Claude Code's own route; Ollama is reached directly by its Anthropic-compatible
  API.)
- **Codex** (`harnesses/src/codex/`, harness id `codex`, plugin `packages/plugin-harnesses/src/Codex.ts`): always through the
  gateway, whatever the provider, because Codex cannot speak to Bedrock or Ollama's own APIs and, since 0.161, only to the
  Responses wire. `route()` names the model by its `<provider>:<model>` address (`-c model=<address>`) and gives its context
  window (`-c model_context_window=<n>`, Codex has no metadata for the name). `startModelEndpoint` starts the gateway and
  writes a **throw-away `CODEX_HOME`** whose `config.toml` defines one provider (`agha`: `base_url = <gateway>/v1`,
  `env_key = "AGHA_GATEWAY_TOKEN"`, `wire_api = "responses"`) and sets `CODEX_HOME` and the token in the CLI's environment. The
  person's own `~/.codex` is never read or written on a route, and the token is never in a file or an argument. Stopping the
  endpoint stops the gateway and removes the home.
- Arguments: `app-server -c web_search=disabled -c model=<address> ...`; the prompt goes in as `turn/start` on the JSON-RPC connection (see "Codex app-server protocol" in HARNESSES.md), not on stdin. No argument holds a double quote (Windows
  refuses one when a `.cmd` shim is started): values are passed unquoted (Codex falls back to a raw string when a value is not
  TOML, which was checked) or as TOML literal strings.
- **Native sandbox and host tools.** The adapter chooses native sandbox and approval settings from the turn's permissions, in progressive sessions too: Bypass/Autonomous give `danger-full-access` with `never`, Auto gives `workspace-write` with `on-request`, and Manual with coding tools gives `workspace-write` with `untrusted`; `tools.access: read` or `shell_profile: read_only` keeps `read-only`. Workspace writes can also use Agent Harness tools such as `bash` over MCP (`mcp_servers.agha`, token from `AGHA_MCP_TOKEN`). `enabled_tools` lists every offered tool of ours, including one that needs approval, and the host applies the session's tool access, approvals and workspace policy to those calls.
- **Events**: the thread id (`thread/start` result) is the session; an `agentMessage` or `reasoning` item is a block of the model message being built, and `item/agentMessage/delta` streams its text; `commandExecution` is the tool `shell`, `fileChange` is `apply_patch`, `mcpToolCall` of our server is the tool by its plain name; `item/started` shows the call, `item/completed` ends it with its output (a `fileChange` result keeps its native text, failure status and bounded diff, with `item/fileChange/outputDelta` deltas accumulated); `thread/tokenUsage/updated` carries the billing usage (Codex's `inputTokens` includes the cached ones; ours are kept apart; turn totals follow the growth of `tokenUsage.total`) and the context measurement (the latest request's `last.inputTokens` and `modelContextWindow`), and `turn/completed` is the result (`failed` is a failed result). An `error` notification is kept as an unrecognised line, not read as the end.
- **Known limits**: resume goes through `thread/resume`; the turn's usage is attached to its last message;
  the user's own skills under `~/.agents/skills` may still appear in Codex's prompt (seen in the recorded request; not
  investigated); `codex-cli 0.178.` is the only version recorded: another is refused (`cli_version_unsupported`) until recorded.

## Verified facts, and how

`[doc]` read in the page, `[source]` read in the Codex repository's source, `[live]` observed running `codex-cli 0.161.0` on this
machine against a local scripted server (no paid API, no OpenAI account; the requests it sent were recorded), `[test]` asserted by
the offline scenarios.

### Codex

Note: the `codex exec --json` facts below were recorded on `codex-cli 0.161.0` for the gateway (the Responses wire is the same under `app-server`); the app-server's own wire is in HARNESSES.md, "Codex app-server protocol".

- `[live]` `wire_api = "chat"` is refused: `` `wire_api = "chat"` is no longer supported. How to fix: set `wire_api = "responses"` ``
  (it links <https://github.com/openai/codex/discussions/7782>). Codex can only be pointed at a Responses API.
- `[doc]` Custom provider: `model = ..`, `model_provider = "<id>"`, `[model_providers.<id>]` with `name`, `base_url`, `env_key`,
  `wire_api = "responses"`, `query_params`, `http_headers`, `env_http_headers`; `openai`, `ollama`, `lmstudio`, `amazon-bedrock`,
  `amazon-bedrock-runtime` and `gcp` are reserved ids; `model_provider` / `model_providers` are ignored in a project-local
  `.codex/config.toml`. <https://developers.openai.com/codex/config-advanced> (redirects to
  <https://learn.chatgpt.com/docs/config-file/config-advanced>). The page does not list the `wire_api` values or define `env_key`;
  both were settled `[live]`.
- `[live]` `CODEX_HOME=<dir>` with a `config.toml` there is read instead of `~/.codex`; with such a provider Codex posts to
  `<base_url>/responses` (here `POST /v1/responses`) with `Authorization: Bearer <the env_key's value>`, and made no other request
  (no `/models`). Headers seen: `accept`, `authorization`, `originator`, `session-id`, `thread-id`, `user-agent`,
  `x-client-request-id`, `x-codex-beta-features`, `x-codex-turn-metadata`, `x-codex-window-id`.
- `[live]` The request body keys: `model`, `stream: true`, `instructions` (about 17 000 characters), `input`, `tools`,
  `tool_choice: "auto"`, `parallel_tool_calls: true`, `reasoning: {"summary": "auto"}`, `store: false`,
  `include: ["reasoning.encrypted_content"]`, `prompt_cache_key`, `client_metadata`. `input` is a list of `message` items with
  `input_text` parts (`developer` first, then `user`: Codex sends the environment and the prompt as two user messages), then,
  on the next request, the model's `function_call` and Codex's `function_call_output` (`call_id`, `output` a string).
  Tools: `function` tools (`exec_command`, `write_stdin`, `request_user_input`, `view_image`, `get_goal`, `create_goal`,
  `update_goal`, and `list_mcp_resources` ... with an MCP server), one `namespace` tool (`multi_agent_v1`, holding function tools)
  and a hosted `web_search` tool. The gateway takes only `function` tools. `-c web_search=disabled` removes `web_search`.
- `[live]` A scripted answer in the Responses format drives Codex: a `function_call` item makes it run the tool and send the
  output back; a `message` item becomes an `agent_message`; a `reasoning` item with a summary becomes a `reasoning` item
  (`{"type":"reasoning","text":...}`); `response.completed` with `usage` ends the turn. Reasoning items sent back by Codex
  without encrypted content are dropped by the gateway.
- `[live]` `-c key=value`: the value is parsed as TOML and, failing that, kept as a raw string, so `-c model=bedrock-eu:global.zai.glm-5.3`,
  `-c approval_policy=never` and `-c mcp_servers.agha.url=http://127.0.0.1:1/mcp` work unquoted. `--strict-config` rejects an
  unknown key (`unknown configuration field`) and accepts `web_search`, `approval_policy`, `model_context_window`,
  `mcp_servers.<id>.url`, `.bearer_token_env_var`, `.enabled_tools`, `.default_tools_approval_mode`.
- `[live]` A top-level `{"type":"error","message":"Reconnecting... waiting for network (...)"}` is printed while Codex retries a
  failed request, and a `item.completed` of type `error` for `Model metadata for <name> not found. Defaulting to fallback metadata`.
- `[live]` On this Windows machine, `--sandbox read-only` and `workspace-write` rejected `exec_command` (`blocked by policy`) and
  Codex answered the model with a `function_call_output` holding the error; no `command_execution` item was printed. With
  `--sandbox danger-full-access` the command ran. (This is why the live scenario asserts that the model *got a result*, not
  which.)
- `[doc]`/`[source]` `codex exec --json` events: `thread.started` (`thread_id`), `turn.started`, `turn.completed` (`usage`:
  `input_tokens`, `cached_input_tokens`, `cache_write_input_tokens`, `output_tokens`, `reasoning_output_tokens`), `turn.failed`
  (`error.message`), `item.started` / `item.updated` / `item.completed` (`item.id`, `item.type`), `error` (`message`). Item types:
  `agent_message` (`text`), `reasoning` (`text`), `command_execution` (`command`, `aggregated_output`, `exit_code`, `status`:
  `in_progress`, `completed`, `failed`, `declined`), `file_change` (`changes[]` of `path` and `kind`: `add`, `delete`, `update`;
  `status`), `mcp_tool_call` (`server`, `tool`, `arguments`, `result.content[]`, `error.message`, `status`), `collab_tool_call`,
  `web_search`, `todo_list`, `error` (`message`). <https://developers.openai.com/codex/noninteractive>,
  <https://raw.githubusercontent.com/openai/codex/main/codex-rs/exec/src/exec_events.rs>. `[live]` confirmed for `thread.started`,
  `turn.started`, `turn.completed`, `item.completed` of `agent_message`, `reasoning`, `error`, and `item.started` /
  `item.completed` of `command_execution` (the stub `tests/bdd/plugins/Harnesses/StubCodex.ts` has that recorded shape).
- `[doc]` `codex exec` runs in a read-only sandbox by default; `--sandbox workspace-write | danger-full-access`;
  `--full-auto` is no longer supported (`--approve-for-me` routes approvals to automatic review); `--skip-git-repo-check`;
  `--ephemeral` (no session files); `-o/--output-last-message <file>`. `[live]` `codex exec --help` also lists `--ignore-user-config`
  (do not load `$CODEX_HOME/config.toml`), `--ignore-rules`, `--color`, `--output-schema`, `-p/--profile`. The prompt is read from
  stdin when it is `-` (without it, stdin that is not closed makes Codex wait).
- `[source]` Codex's Responses SSE parser (<https://raw.githubusercontent.com/openai/codex/main/codex-rs/codex-api/src/sse/responses.rs>)
  acts on `response.output_item.added` / `.done` (the item), `response.output_text.delta` (`delta`),
  `response.reasoning_summary_text.delta` / `.done`, `response.reasoning_summary_part.added`, `response.reasoning_text.delta`,
  `response.created` (optional `response.id`), `response.completed` (required `response.id`, `usage`, optional `end_turn`),
  `response.incomplete` (`incomplete_details.reason`: `content_filter` is an error, `interrupted` a normal end, any other an
  error carrying the reason), `response.failed` (`response.error`: `rate_limit_exceeded`, `context_length_exceeded`,
  `insufficient_quota`, `invalid_prompt`, ... are mapped), `error`. It ignores `response.in_progress`, `response.output_text.done`,
  function-call argument events and content-part events. A stream that ends before `response.completed` is an error
  (`stream closed before response.completed`). This is why the Responses codec's `max_tokens` stop is `response.incomplete`.

### OpenAI Responses API

- `[doc]` Request: `input` is a string or a list of items: `message` (`role` `user` / `assistant` / `system` / `developer`,
  `content` a string or parts `input_text`, `input_image`, `input_file`, `output_text`, `refusal`), `function_call` (`call_id`,
  `name`, `arguments` a JSON string), `function_call_output` (`call_id`, `output` a string or parts); function tools are
  `{ "type": "function", "name", "description", "parameters", "strict" }`.
  <https://developers.openai.com/api/reference/resources/responses/methods/create>.
- `[doc]` Response `incomplete_details.reason`: `max_output_tokens`, `max_messages`, `content_filter`, `steered`; `error` has
  `code` and `message` (`server_error`, `rate_limit_exceeded`, `invalid_prompt`, ...); output item types include `message`,
  `function_call`, `function_call_output`. <https://developers.openai.com/api/reference/resources/responses>.
- `[doc]` The streaming guide names `response.created`, `response.output_text.delta`, `response.completed`, `error`, and the
  event classes for in-progress, failed, output item added / done, content part added / done, text done, function-call
  arguments delta / done. <https://developers.openai.com/api/docs/guides/streaming-responses>. The JSON shapes of the events were not
  on the pages fetched; they are the ones the SDKs and Codex's parser use (`output_index`, `item_id`, `content_index`,
  `summary_index`, `sequence_number`) and were exercised `[live]` against Codex, which accepted them.

### OpenAI Chat Completions

- `[doc]` Roles `developer`, `system`, `user`, `assistant`, `tool` (needs `tool_call_id`), `function` (deprecated); `tools` of
  `type: "function"`; `tool_choice` `none` / `auto` / `required` or a named function; `max_tokens` is deprecated for
  `max_completion_tokens`; `stream_options.include_usage`; `finish_reason`: `stop`, `length`, `tool_calls`, `content_filter`,
  `function_call`; usage `prompt_tokens`, `completion_tokens`, `total_tokens`, `prompt_tokens_details.cached_tokens`,
  `completion_tokens_details.reasoning_tokens`; streaming chunks `chat.completion.chunk`, first delta `role`, content
  fragments, last content chunk empty delta with `finish_reason`, then a chunk with empty `choices` and `usage`, then
  `data: [DONE]`. <https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create>.

### Anthropic Messages API

- `[doc]` Stream: `message_start`, per block `content_block_start` / `content_block_delta` / `content_block_stop`, one or more
  `message_delta` (the usage in it is cumulative), `message_stop`; `ping` events may appear; deltas `text_delta`,
  `input_json_delta` (`partial_json`), `thinking_delta`, `signature_delta` (just before the block stops); an error in the stream
  is `event: error` with `{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}`.
  <https://platform.claude.com/docs/en/build-with-claude/streaming>.
- `[doc]` Errors: 400 `invalid_request_error`, 401 `authentication_error`, 403 `permission_error`, 404 `not_found_error`,
  413 `request_too_large`, 429 `rate_limit_error`, 500 `api_error`, 529 `overloaded_error`; the body is
  `{"type":"error","error":{"type","message"}}`; the SDK retries 408, 409, 429 and 5xx. <https://platform.claude.com/docs/en/api/errors>.
- `[test]` What Claude Code 2.1 sends (system blocks with a billing header, `cache_control`, mid-conversation `system`
  messages, `thinking`, server tools) is the existing recorded behaviour of `codecs/Anthropic.ts`, kept as it was.

## Not verified, or uncertain

- **OpenAI's exact wire details the gateway sends that no client here checked**: the `type` of a 429 body (`requests` here;
  OpenAI's documentation was not fetched for it), the 503 `server_is_overloaded` code, and a stream error as a bare `data:
  {"error": ...}` without `[DONE]`. OpenAI SDKs retry on the status; they were not run against the gateway.
- **The Chat Completions streaming `delta.tool_calls` shape** is the well-known one (index, then id / type / name on the first
  chunk, arguments in fragments after), but the page fetched did not show an example of it. No Chat client was run.
- **Real Codex against our MCP endpoint** (`mcp_servers.agha`): the keys are accepted by `--strict-config`, but a Codex call of one
  of our tools over MCP was not run, nor that `enabled_tools` withholds a tool, nor that a call needs no approval in `exec`.
- **File changes (`file_change`) and `mcp_tool_call` items** are read from the source's definitions, not from a live run.
- **Versions**: only `codex-cli 0.161.0`; `claude` was not run for this change (its behaviour is the existing tests').
- **Real models behind the gateway**: Bedrock and Ollama were not called (offline). What a model does with Codex's 17 000
  character prompt and its tools is not known; parallel tool calls depend on the model.
- **Reasoning round trip for OpenAI formats**: a model's reasoning is sent to Codex as a summary and dropped when Codex sends it
  back, so a model that needs its own reasoning replayed (Claude with signatures) loses it on this route.
- **Chat Completions and Responses `store`, `previous_response_id`, `conversation`, `background`, WebSocket transport**: not
  served; Codex worked without them.

## How to add another CLI

1. **Which wire does it speak?** If it is one of the three, nothing to add to the gateway. If it is another (Gemini's
   `generateContent`, say), add a codec: a pure module `codecs/<Name>.ts` exporting an `IGatewayCodec`, with fixtures in
   `tests/bdd/plugins/ModelGateway/Codecs<Name>.feature`, and add it to `CODECS` in `Gateway.ts` (and `codecs/index.ts`).
2. **A binding** in `packages/harnesses/src/bindings/<Cli>.ts` implementing `IAiCliBinding`: `argv`, `prompt`, `parse(line)` into
   `AiCliEvent`s, `hostArgv` / `hostEnv`, `recordedAgainst`; for a route, `route()` returns `modelEndpoint: true` and
   `startModelEndpoint(generator, address)` starts `startModelGateway` and returns the environment (and any throw-away
   configuration) that points the CLI at `gateway.url` with `gateway.token`. Clean up in the endpoint's `stop()`.
3. **A plugin** `packages/plugin-harnesses/src/<Cli>.ts` (`harnessPlugin` + `cliHarness(binding, options, plugin)`), exported
   from `index.ts`, and a `[Binding, description]` entry in `CLIS` in `packages/harnesses/src/index.ts`.
4. **A stub executable** in `tests/bdd/plugins/Harnesses/` that prints the CLI's recorded output (and its `--version`), a
   scenario in `tests/bdd/plugins/FullLoop/`, and, where the binary may be installed, a scenario like
   `tests/bdd/plugins/ModelGatewayLive/CodexBinary.feature` that runs it against a scripted model.
5. **Record before you parse**: run the CLI against a local scripted server (see how this was done for Codex: a `Bun.serve` that
   logs each request and answers in the wire's format), keep the output lines as the fixture, and list what was verified here.

## Tests

- `tests/bdd/plugins/ModelGateway/Codecs*.feature`: each codec with exact fixtures: decode (conversation, system, tools, settings,
  refusals), streamed text, tool call, parallel calls, thinking, usage, stop reasons, errors before and after the stream, a whole
  message.
- `tests/bdd/plugins/ModelGateway/Gateway.feature`: the server over raw HTTP against a scripted model: each path streamed and
  not, tool call and tool-result turns, token and `x-api-key` auth, a wrong token, unknown path and method, bad bodies, model
  routing, the output cap, errors before and after the stream, and the Claude Code and Codex bindings' own endpoints.
- `tests/bdd/plugins/FullLoop/CodexHarness.feature`: a turn on `codex` through the router and the plugin, with an app-server stub executable (a plain turn, a command, an approval answered yes and no, resume, a crash, a failed turn).
- `tests/bdd/plugins/ModelGatewayLive/CodexBinary.feature`: the real `codex` binary, skipped where it is not installed, against a
  scripted model through the gateway (no paid API).
