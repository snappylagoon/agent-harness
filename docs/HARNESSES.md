# Harnesses

> **Experimental** ([EXPERIMENTAL.md](EXPERIMENTAL.md)): the `pi`, `codex`, `grok` and `antigravity` harnesses and the model gateway. `agent-harness` and `claude_code` are the supported ones. `config/plugins.yaml` mounts only those two; `pi`, `codex`, `grok` and `antigravity` are opt in (`config/plugins.experimental.yaml`; the desktop file has `grok` and `antigravity` rows that are off). Availability probing, the Sign in button and the harness choice in the app are not experimental: they are part of the stable Settings page.

A harness is whatever runs the loop of one turn. This page covers the seven we have (`agent-harness`, our own loop, then `claude_code`, `pi`, `codex`, `grok`, `antigravity` and `opencode`), the port they sit behind, how a request reaches one, and how to add another. The four **subscription harnesses** (`claude_code`, `codex`, `grok`, `antigravity`) run on the person's own vendor login: [SUBSCRIPTION_HARNESSES.md](SUBSCRIPTION_HARNESSES.md) has sign in, the policy rules and troubleshooting. `grok` and `antigravity` run over ACP ([ACP.md](ACP.md), which also covers `agha acp`, agha as an ACP agent for an editor); `codex` runs over `codex app-server`. See also the [plan](specs/2026-12-17-subscription-harnesses-plan.md). Everything here was read in the code named; where it comes from a doc (`docs/MODEL_GATEWAY.md`) or a test, it says so.

## OpenCode desktop binding

The desktop registers `@agent-harness/plugin-harnesses/OpenCode` as `opencode`, running
`opencode acp --pure`. It reuses `AcpHarness`, its streaming mapper, permission forwarding,
cancel/stop handshake, resume/replay and plugin leases. The minimum version is 1.19.6.
Astra separately verified that version's ACP v1 launch and model/effort selection
contract. This implementation session did not run the CLI or tests; streaming,
cancellation, resume and desktop integration still need independent verification.

Select the native model `opencode/deepseek-v4.1-flash-free` under OpenCode in the model
picker. The omitted reasoning choice resolves to `low`, the lowest enabled variant
for this requested model. Explicit reasoning is an exact native variant: it is never
rounded, renamed or retried at another level. There is no default model or catalogue
substitution. Unsupported variants (including Off when absent) fail before dispatch.
Only the reasoning option has a native ACP turn binding. Other explicit generation
options, including output caps, sampling and provider routing, are refused rather than
ignored; clear inherited unsupported generation overrides when choosing OpenCode.
The resolved settings keep the host schema's 8192-token bookkeeping value; it is not
an enforced native output cap.
The descriptor has no fallback models; a failed/empty ACP discovery leaves an empty
picker. Token limits remain unknown unless existing exact-identity metadata or runtime
ACP usage supplies them.

Executable discovery uses the shared runtime lookup, including PATH, Windows npm and
WinGet folders, `~/.opencode/bin` and `~/.local/bin`. It preserves the existing home,
XDG directories and `OPENCODE_CONFIG` / `OPENCODE_CONFIG_DIR` paths. It neither creates
nor replaces profiles. The plugin requires `allowAmbientLogin: true`, uses the CLI's
existing profile and rejects `apiKeySecret`. Ambient key/token variables are excluded.
Availability only establishes an executable version; it does not prove account access.
Install and sign-in actions remain user driven through the existing harness methods.

The binding's state transitions are the existing ACP machine:

| State/event | Action/invariant |
| --- | --- |
| Start → initialize → new/load → idle | Require a reported version of at least 1.19.6; preserve the established resume fallback notes |
| Idle → model selection | Require an advertised enabled model; set it and require a confirming config response |
| Idle → variant selection | Read refreshed model-specific options; set the exact variant and confirm the model and variant together |
| Idle → prompt | Recheck both choices immediately before every prompt, including steered prompts |
| Prompting → cancel → native stop | Reuse ACP cancel and timeout/kill behavior; do not start a second prompt before the stop |
| Selection failure / turn end / plugin teardown | Report failure where applicable and close the owned client/MCP host through the existing lifecycle |

The verified 1.19.6 contract uses ACP v1 initialize, then `session/new`.
The binding requires `session/new` or a resumed `session/load` to return `configOptions`
containing a unique `type: "select"` model option with `id: "model"` and a unique effort
option with `id: "effort"`, `category: "thought_level"`. `thought_level` is a category,
never a setter ID. Flat and grouped `options` are supported; disabled entries/groups
are excluded. Values are native strings. Before prompt, send `session/set_config_option`
with `configId: "model"`, `value: "opencode/deepseek-v4.1-flash-free"`, then with
`configId: "effort"`, `value: "low"`. Each reply must return the full config options
with the requested `currentValue`; the effort response must still confirm the selected
model. Missing, ambiguous, rejected, fallback or unconfirmed choices fail explicitly.
There is no retry using `thought_level` or `variant` as a setter ID. Model discovery
selects each advertised model in an owned, bounded ACP session to read its own effort
choices; it sends no prompt.

Astra's follow-up verification should record only sanitized initialize/new/load/set-option
responses, executable version, native option IDs/values and confirmation behavior.
Confirm the exact model and `low` after both setters, test a refused effort and fallback
acknowledgements, then exercise streaming, cancellation, resume and process cleanup
separately. Future contract changes need captured evidence and an explicit binding
update; do not silently fall back to another method/model/variant.
Do not read credential files or modify an existing profile for this verification.

Offline verification instructions for Astra, from the Harness Git root (not run in
the implementation session):

```sh
bun test tests/harnesses/OpenCode.test.ts tests/harnesses/CliRuntime.test.ts tests/harnesses/Models.test.ts tests/protocol/Harnesses.test.ts
bun test tests/harnesses/AcpClient.test.ts tests/harnesses/AcpSession.test.ts tests/harnesses/AcpSignals.test.ts
bun run typecheck
bun run docs:check
```

These are scoped feature-development checks, not a claim that the desktop was built.
Regenerate the protocol artifacts with `bun run protocol:generate` after the new harness wire ID is reviewed; no generated artifacts were rebuilt
in this session. API `Modules.ts` adds only the OpenCode import and bundled module-map
entry. Those two lines are the handoff boundary with the concurrent 11B API work;
the implementation session could not identify a reachable 11B session.

## Model metadata and availability

The context meter and session usage prefer the context window the running harness reports with its latest request:
Codex's `modelContextWindow` in `thread/tokenUsage/updated`, and the `size` sent with `used` in ACP `usage_update` (Grok,
Antigravity). That runtime window is used only while the measurement is the latest request of the turn's session and no compaction,
settings change, model change, resume or new turn has made it stale. Provider measurements must match the session's
selected model route; when a native harness measurement has no provider route, its harness session id identifies the
measurement. Otherwise the published model limit below applies. The measurement carries the latest request's full prompt
(`inputTokens`, cached input counted once) apart from the billed usage, which keeps the cumulative turn totals.
When Codex, Grok or Antigravity supplies only aggregate billing, the meter marks the prompt size as an estimate
based on the recorded components. The billing totals remain unchanged.

Codex live context uses the latest request total (`last.totalTokens`) and the effective `modelContextWindow`. A `contextCompaction` item starts a live progress row. While it runs, a new size with unchanged cumulative spend measures the compacted context. A billed summarization request cannot supply that size. The next reported usage can fill a missing result after completion. The session journal stores both counts on one divider.

Claude Code (`status` messages), Pi (`compaction_start`/`compaction_end`) and ACP (`compaction_update`) start the same
progress row and end it as failed when compaction fails. Pi reports the context size after each finished message.

The optional `harnesses.models` limit metadata carries context, maximum prompt and maximum output independently.
Each value names the installed model, source field, discovery source, retrieval time and installed-model scope
(plus harness version when available). Invalid values or a different identity are discarded. The shipped descriptor
rows and discovery adapters supply documented limits for their known exact identities (Claude Code models and current
aliases, Codex account GPT models, Antigravity Gemini/Claude families, Grok models); an identity with no documented
figures stays unknown, and names never supply a limit.
Settings > Harnesses shows these quantities on expandable model cards, and the model picker preserves them. As the
fallback when no current runtime window applies, the context meter and session usage use a harness model's advertised
prompt limit, else its context window, as the model-limit denominator (`contextWindowOfSession`). Claude Code
reports its window only when a turn ends; a later turn of the same model keeps it until then. Pi reports no window.
Without a runtime window both use published model limits when available. The native
`agent-harness` loop uses the model's catalogue window. Compaction thresholds remain independent of this display limit.

The existing availability event invalidates both status and models after probing or sign-in. Model discovery is
single-flight per probe. Older probes cannot replace newer pending probes, stale discovery returns the latest
cache entry, and the UI clears model lists older than its newest availability status while rediscovery completes.

## TLDR

Account limits and API balances are shown by the sidebar's **Used** row and on
Models and usage. See [ACCOUNT_USAGE.md](ACCOUNT_USAGE.md) for supported sources
and the distinction between subscription limits, balances and session costs.

- A harness is an `IAiHarness` (`packages/agent/src/harness/Port.ts`): `run(context, step, { closer })` returns how the turn ended.
- `agent-harness` is our own graph; every other harness is an `AiSignalHarness` that **yields signals** and `drive` (`Drive.ts`)
  turns them into the same events, records and spend, so subscribers cannot tell which one ran.
- `claude_code` and `pi` are one class, `CliHarness` (spawn per turn, stdout read line by line), plus a small per-CLI **binding** (`packages/harnesses/src/bindings/`).
  `codex` is a `CliHarness` subclass, `CodexAppServerHarness` (`packages/harnesses/src/codex/`): a two-way JSON-RPC conversation with `codex app-server`.
- `grok` and `antigravity` are ACP agents, not CLI bindings: `AcpHarness` (`packages/harnesses/src/acp/`) starts `grok agent stdio` or `agy acp` and speaks ACP, with one small **dialect** per vendor.
- Claude Code and Codex can run on any model through a local **model gateway** (`packages/harnesses/src/model-gateway/`) that
  translates their vendor API into a call of our own client.
- Each harness is mounted as a plugin (`plugins/harnesses`); `HarnessRouter` picks one by id and fails loudly, never
  falling back to another.

## Where things live

| Path | What it is |
|---|---|
| `packages/agent/src/harness/Port.ts` | `IAiHarness`, `IAiSuspendingHarness`, `AiSignalHarness`, `AiHarnessCapabilities` |
| `packages/agent/src/harness/Drive.ts` | `drive`: signals in, events/records/spend out; handles cancel and deadline |
| `packages/agent/src/harness/Signals.ts`, `Services.ts` | the signals a harness reports; `IAiHarnessServices`, all a harness may use of the turn (it never emits) |
| `packages/agent/src/harness/Internal.ts` | `InternalHarness`: our graph as a harness |
| `packages/agent/src/harness/Registry.ts` | `AiHarnessRegistry` (name to entry); `namedEntry` for name-only entries |
| `packages/agent/src/harness/Host.ts`, `cli/Host.ts` | what we give a harness (our tools over MCP) and how we answer its approvals and `ask_user_question` |
| `packages/agent/src/harness/cli/` | `Process`, `Input`, `Lines`, `Normaliser`, `Prompt`, `Environment`, `Route`, `Harness` (`CliHarness`), `WindowsShim` |
| `packages/harnesses/src/bindings/` | `ClaudeCode.ts`, `Pi.ts` (+ `assets/pi_agha_mcp.ts`); Codex is in `packages/harnesses/src/codex/` |
| `packages/harnesses/src/acp/` | `AcpHarness`, `AcpClient`, `AcpSession` (the session machine), `AcpProcess`, `AcpSignals`, the dialects (`Dialect.ts` holds `GROK_DIALECT`; `AntigravityDialect.ts`) |
| `packages/harnesses/src/availability/` | `Descriptors.ts` (`HARNESS_DESCRIPTORS`), `Availability.ts` (the reducer), `Probe.ts` (`HarnessProbe`), `Models.ts`, `Versions.ts` |
| `packages/harnesses/src/model-gateway/` | `Gateway.ts`, `Codec.ts`, `codecs/{Anthropic,OpenAiChat,OpenAiResponses,OpenAiCommon}.ts` |
| `plugins/harnesses/src/` | `AgentHarness`, `ClaudeCode`, `Pi`, `Codex`, `Grok`, `Antigravity` plugins; `Router.ts`, `Errors.ts`, `Support.ts`, `Cli.ts` |

Dependency rule (from `packages/harnesses/src/index.ts`): `agent/` never imports `packages/harnesses`; a binding may import only
`core/`, `tools/` and, from `agent/`, the harness port, records and identity, never the engine.

## The port

```ts
interface IAiHarness {
  readonly name: string;
  readonly capabilities: AiHarnessCapabilities; // graph, graphEvents, approvals: "hold" | "none", suspend, needs
  run(context, step, options: { closer }): Promise<AiGraphResult>;
}
```

- `InternalHarness.run` just runs its graph. It is the only harness with `graph`, `graphEvents` and `suspend` true
  (`INTERNAL_HARNESS_CAPABILITIES`), and the only `IAiSuspendingHarness` (it has `resume`).
- `AiSignalHarness.run` does three things: `recallInto` (facts recalled before the harness reads its context, so a CLI prompt
  includes them), then `signals(context, services)` (an async generator the subclass writes), then `drive(...)`.
- `drive` maps signals to events (model call started to `model.requested`, a delta to `model.delta`, approval asked to
  `tool.approval_requested`, and so on; the table is in the header of `Drive.ts`). A harness that reports a tool call nothing
  asked for gets an `AiHarnessError`.
- `stop()` is called by `drive` on cancel or deadline **before** the stream is closed, because a waiting JS generator cannot be
  closed until its wait ends. `held()` reports seconds a person kept the harness waiting; the deadline leaves those out.
- `capabilities.needs` is `cli` and `filesystem` for the CLI harnesses (`CLI_CAPABILITIES`, `packages/harnesses/src/index.ts`).
- A CLI harness has no graph: `graph` and assistant routing are refused (`harness_has_no_graph`, per the header of
  `packages/harnesses/src/index.ts`).

## How a request is routed to a harness

```mermaid
flowchart TD
  A["Agent asks for harness id + options<br/>(harnessRouter.harnessFor)"] --> B["route(id): try id, id with _ for -, id with - for _"]
  B --> C{"id in live 'harnesses' registry?"}
  C -- "no" --> E1["HarnessRouteError: no harness mounted<br/>(lists what is mounted)"]
  C -- "yes" --> D["entry.factory(options)"]
  D --> D2["merge plugin defaults + call options + services<br/>(models, providers, tools, skills, storage)"]
  D2 --> F{"spec.build returns?"}
  F -- "null and entry.own" --> G["agent-harness: the agent runs its own graph"]
  F -- "null and not own" --> E2["HarnessRouteError: cannot be built,<br/>prerequisites missing"]
  F -- "CliHarness(binding)" --> H["HarnessLeases.adopt: busy counter,<br/>emits harness/built"]
  H --> I["AiSignalHarness.run: recallInto, signals, drive"]
  G --> J["InternalHarness / graph.run"]
```

Notes, all from `plugin-harnesses/src/Router.ts` and `Support.ts`:

- The registry is looked up **per request**, so the next request after a plugin swap reaches the new plugin. A harness already
  built keeps running; if its plugin goes away it is stopped at once when idle, or after its current turn when busy
  (`HarnessLeases`, which also emits `harness/released`).
- `legacyRegistry()` returns an `AiHarnessRegistry` over what is mounted now, for code written against the old registry. Its
  `build` throws if the factory is async (use `harnessFor`).
- Separately, `registerHarnesses(registry)` and `registerHarnessNames(registry)` in `packages/harnesses/src/index.ts` fill an
  `AiHarnessRegistry` without plugins; the second registers names and capabilities only (`AiNamedHarness`, which throws if run)
  for a process that dispatches turns but never runs them. It also registers `strands` by name; Strands is outside this page.

## A CLI harness turn through the model gateway

`CliHarness` owns the process; the binding owns the CLI's flags and parser. When the binding's `route()` returns
`modelEndpoint: true`, `CliHarness` calls `binding.startModelEndpoint` before spawning (it ends the turn with
`cli_model_endpoint_unavailable` if that throws) and stops the gateway after the process ends.

```mermaid
sequenceDiagram
  autonumber
  participant H as "CliHarness"
  participant G as "Gateway (127.0.0.1, port 0)"
  participant CLI as "CLI process"
  participant C as "Codec"
  participant P as "AiClient / provider"
  participant N as "Normaliser"
  participant D as "drive"

  H->>G: "startModelGateway(generator, address): per-turn token"
  H->>CLI: "spawn with gateway URL + token in env, prompt on stdin"
  CLI->>G: "POST /v1/messages | /v1/responses | /v1/chat/completions"
  G->>G: "constant-time token check (else 401 in the path's format)"
  G->>C: "decode(body) to a ChatRequest"
  G->>P: "generator.stream(request): model from routes or turn address"
  P-->>G: "AiStreamEvent stream"
  G->>C: "encodeStream(events)"
  C-->>CLI: "SSE in the vendor's wire format"
  CLI-->>H: "JSON lines on stdout"
  H->>H: "LineFramer to binding.parse(line): AiCliEvent[]"
  H->>N: "feed(events)"
  N-->>D: "signals (model_started, delta, model_finished, tool_*, harness_end)"
  D-->>D: "model.*, tool.* events, records, spend"
  CLI--xG: "disconnect cancels the model call"
```

What each hop does, from code:

- **Which CLI uses the gateway.** Codex always (`CodexBinding.route` returns `modelEndpoint: true` whatever the provider, and
  `startModelEndpoint` writes a throw-away `CODEX_HOME` with a `config.toml`; the token goes in `AGHA_GATEWAY_TOKEN`). Claude
  Code only for a Bedrock model that is not Anthropic's (`provider.protocol === BEDROCK_CONVERSE && !anthropic(wire)`); an
  Anthropic model on Bedrock uses Claude Code's own Bedrock route, and Ollama is reached at its base URL directly. Pi never
  uses the gateway (`modelEndpoint: false`): Bedrock natively or Ollama through a written `models.json`.
- **Gateway** (`Gateway.ts`): `Bun.serve` on `127.0.0.1`, port 0. Auth is `Authorization: Bearer <token>` or `x-api-key`.
  Unknown path or non-POST gives 404; bad JSON gives 400, both in the path's codec's error shape. The request's `model` is
  looked up in `options.routes`; any other name is the turn's own address, so the CLI cannot choose a model. `maxTokens` is
  capped to the model's output ceiling, `temperature`/`topP` dropped when the model does not take sampling, tool choice dropped
  when no tools. Cache points (Anthropic only) are limited to `MAX_CACHE_POINTS = 2`.
- **Codecs** (`Codec.ts`): pure functions `decode`, `encodeStream`, `encodeMessage`, `errorBody`, `requestErrorBody`,
  `statusBody`. Paths: `anthropic` serves `/v1/messages` and `/v1/messages/count_tokens`, `openai-chat` serves
  `/v1/chat/completions`, `openai-responses` serves `/v1/responses` (per `docs/MODEL_GATEWAY.md`).
- **Errors/cancel**: a failure before the first event is an HTTP error in the format's shape; after streaming begins it is the
  format's own error event. If the CLI goes away, closing the stream calls the call's `cancel`.
- **The gateway records and spends nothing**; the CLI's own report is what the turn counts (doc and `Gateway.ts` header).
- **Normaliser** (`cli/Normaliser.ts`) builds one assistant message from the blocks a CLI prints, starts a tool call when its
  message is whole, ends it from the printed result, and holds the end until the process has exited, since an exit code that
  disagrees with a clean result is a failure. It never invents a stop reason.

## CLI process lifecycle

```mermaid
stateDiagram-v2
  [*] --> Preflight
  Preflight --> Failed: "no approver but CLI could write (cli_approval_unavailable), cli_not_found, cli_version_unsupported"
  Preflight --> Starting: "checks pass"
  Starting --> Failed: "route refused, skill invalid, model endpoint unavailable"
  Starting --> Running: "scratch dir, route files, gateway, MCP host open, prompt built (replay capped), process spawned"
  Running --> AwaitingPerson: "CLI asks approval / ask_user_question"
  AwaitingPerson --> Running: "person answers (that wait is not counted against the deadline)"
  Running --> Canceling: "drive calls stop() aborts and kills the process tree"
  Canceling --> Stopped
  Running --> TimedOut: "deadline reached (maxSeconds left + held)"
  TimedOut --> Exited: "tree killed"
  Running --> Exited: "process exit item"
  Exited --> Finished: "normaliser.finish - result, usage, harness run record, end"
  Failed --> [*]
  Stopped --> [*]
  Finished --> [*]
```

Facts behind it:

- **Preflight** (`CliHarness.signals`): `host.refusal()` ends the turn with `cli_approval_unavailable` if the CLI would hold
  something that can change things and nobody can approve. The executable is `command` or `Bun.which(executable)`. The version
  is checked once per harness instance: via `versionArgv` (Pi, Codex run `--version`, two tries of 20 s), or from the stream
  (Claude Code's `system/init`). A version not starting with a `recordedAgainst` prefix is refused.
- **Starting**: native CLI state uses a persistent app-private directory when routed by a session (`harness-sessions/<session>/<timeline>/<harness>`); otherwise it uses a `mkdtemp` scratch directory removed afterwards. The database maps the Agent Harness session/timeline/harness to its native ID, cwd and last covered message; it does not store vendor session files. `AiCliHost.open()` serves our tools, including `skills`, over a local MCP endpoint and writes its config to a file (the token is never in an argument). No skill directories are written. External harnesses load skills through our `skills` tool, including Claude Code and Pi, instead of the CLI's native skill loader. A skill's tools load only after the skill is loaded; the MCP list is fixed when the host opens, so those tools are offered from the next turn.
- **Replay bound.** `conversationPrompt` (`cli/Prompt.ts`) sends instructions, inline skills, recalled memory, notes,
  catalogue-picked skill suggestions and the current message. `catalogue.select` picks skills only, never tools. Same-harness native resumes use their existing history. When switching harnesses (or recovering a missing session), the host sends the missing transcript as a warm handoff, compacted when needed; switching back to a mapped harness sends only the messages after its coverage marker. The `replay_history` option stays off by default but enables replay when a new native session is opened for other reasons. Handoff compaction uses the same pass and accounting as the loop (see [COMPACTION.md](COMPACTION.md#external-harnesses)). Memory recall stays unjudged, and memory extraction still runs after every external turn. Stored text attachments in the current turn and replayed handoff history are resolved
  into their labelled text part (same 100,000-character cap and escaping as the model path); their `[name](attachment:<id>)`
  link becomes the label. An unreadable file keeps its link with a short note; recorded messages keep the `stored_file` reference.
  Current-message PNG, JPEG, GIF and WebP images use Codex data URLs, Claude Code image blocks in a single JSON frame followed by EOF, Pi temporary `@file` arguments, or ACP image blocks when the peer advertises image support. Codex and ACP also resolve images on steering messages. History replay stays text-only. Pi temporary images are removed when the invocation ends.
  When enabled, replay keeps the newest complete messages within the model and compaction budgets. All CLI bindings use the local
  `o200k_base` tokenizer for prompt text. A provider with a different vocabulary may report a different count.
  Codex also limits the assembled input to 1,048,576 characters. The current request, instructions, skills and notes
  take precedence over history. The omission notice appears only when it fits. If the current input alone exceeds
  the transport limit, the harness reports it before sending the turn. Stored messages remain intact.
- **Running**: `runProcess` yields stdout lines (max 1,000,000 chars per line) and keeps a bounded 16,000-byte stderr tail. Lines
  go to an inbox, are parsed, and normalised. Lines the binding cannot read become `unrecognised`, kept on
  `CliHarness.unrecognised`, not in records or events.
- **Approvals/asks**: handled by `AiCliHost` (see the table below); `held()` seconds extend the process deadline.
- **Cancel**: `stop()` aborts the pump and puts a `stopped` item into the inbox; on POSIX the process group gets `SIGKILL`, on
  Windows `taskkill /T /F`; `runProcess` waits for the reap (up to 10 s, then `SIGKILL` on the leader).
- **Deadline**: `deadline` option, else `budget.maxSeconds` minus elapsed. `CliHarness.grace = 15` so the process's own stop at
  the deadline is what counts, and the turn ends `exhausted` (seconds) if no result was printed.
- **One turn at a time per instance**: it keeps `unrecognised`, `routeDescription` and the version check on itself.

### Opt-in writable stdin

`runProcess` (`cli/Process.ts`) keeps the one-shot path by default: a string `stdin` is written whole and closed at once. A binding can opt in with the optional `IAiCliBinding.inputFrames` contract (`cli/Harness.ts`); `CliHarness` passes the initial frames and receives an `AiCliInput` handle backed by `CliInput` (`cli/Input.ts`). `CliInput` writes newline-delimited one-line frames in FIFO order, waits for the write callback and stream drain before the next frame, and rejects pending, queued and later writes with `AiCliInputError` when a write fails. Its lifecycle is `open -> ending -> ended`, with `broken` and `aborted` for stream errors, premature close, cancellation, deadline or process exit; `end()` is idempotent. On a verified terminal result (a parsed `result` event), `CliHarness` calls `end()` before waiting for process exit, so the child sees EOF and can exit normally. Abort, deadline and exit dispose the handle and reap the child. Scripted transport tests: `tests/agent/CliStdin.test.ts`.

**Claude Code live steering.** `ClaudeCodeHarness` keeps stdin open (`options.liveInput`): the prompt is one stream-json frame, and `claude/LiveSteer.ts` writes each steer as another. The CLI reports `command_lifecycle` for a frame's uuid; a steer counts as delivered only on `started`, otherwise it stays queued for the next turn (recorded on 2.1.358: a steer during a tool call joins the answer, one during text follows it in the same process, and closing stdin after the result still runs a queued one). Pi stays one-shot. `inputFrames` for session-mode framing (`ClaudeStreamInputTrust`, `CLAUDE_STREAM_INPUT_EVIDENCE`) is unused in production.

**Still needed for live Claude steering (not enabled):** sanitized fixtures from a real exact CLI version for fresh, resumed and ephemeral sessions that prove stream-json input framing, argv, and the prompt-UUID echo (`user_message_uuid`/`user_message_uuids` or replay echoes). A receipt or result UUID proves receipt or acknowledgement, not consumption or that a correction was applied; consumption evidence, interruption (`now` vs `next`), compaction boundaries, tool-result ordering, result-before-EOF, and error/exit ordering must also be verified before production evidence is populated. This path uses the CLI's existing stdio contract; no SDK is involved.

## Codex app-server protocol

Codex subscription quotas come from `account/rateLimits/read` and live `account/rateLimits/updated` notifications. The host shares the latest reading for its managed CLI and Codex home. Live updates require a verified ChatGPT account and are ignored for gateway turns and other runtimes. Account changes clear the prior account's reading. A live reading supersedes an already-running probe, and a failed probe keeps the last reading for that account marked stale. Quota readings are separate from thread token usage and the context meter.

`codex app-server` speaks JSON-RPC 2.0 as one JSON object per line on stdin and stdout, **without** the `"jsonrpc":"2.0"` member (the connection of `packages/acp` is opened with `omitJsonRpcHeader`). Method names live in `packages/harnesses/src/codex/Protocol.ts` (`CodexMethod`, `CodexApprovalRequest`, `CodexNotification`); the table below was verified against `codex-cli 0.178.0` (OpenAI's app-server page, the schema `codex app-server generate-json-schema` writes, and a run of the real binary against a scripted model). The recorded version is `codex-cli 0.178.`; another is refused (`cli_version_unsupported`) until recorded. The run with a person's own login is pending.

| Direction | Method | Use |
|---|---|---|
| client request | `initialize` (then the notification `initialized`) | handshake: `clientInfo`, `capabilities` |
| client request | `thread/start`, `thread/resume` | new thread, or the one in `options.resume`; `cwd`, `approvalPolicy`, `sandbox` |
| client request | `turn/start` | `input: [{ type: "text", text }]` |
| client request | `turn/interrupt` | the turn's time is out; the turn ends `interrupted` |
| server request | `item/commandExecution/requestApproval`, `item/fileChange/requestApproval` | reply `{ decision }`: `accept`, `decline`, `cancel` (`acceptForSession` is never sent) |
| server request | `item/permissions/requestApproval` | reply `{ permissions, scope }`; a refusal is `{ permissions: {} }` |
| notification | `turn/started`, `turn/completed` | the turn's status: `completed`, `interrupted`, `failed` |
| notification | `item/started`, `item/completed` | `agentMessage`, `reasoning`, `commandExecution` (tool `shell`), `fileChange` (`apply_patch`), `mcpToolCall`; a finished `fileChange` result keeps its native `output`, `error.message`, a failure `status` marker and a bounded `diff` |
| notification | `item/fileChange/outputDelta` | text of a running `apply_patch`, appended to its result when the item completes |
| notification | `item/agentMessage/delta`, `item/reasoning/*Delta` | text and reasoning deltas; a text delta carries the item's optional `phase` (`commentary` or `final_answer`) as the shared `TextDeltaPhase` on `model.delta` when the server reports it on the delta or the item opened with it, and no phase (legacy, read as the final answer) when the server reports none |
| notification | `thread/tokenUsage/updated`, `error` | usage and context; `error` with `willRetry: true` keeps the turn active |

`thread/tokenUsage/updated` carries `tokenUsage.last` (this request's counts), `tokenUsage.total` (the thread's running sum) and `modelContextWindow`. Turn billing adds the growth of `total`, so a repeated notification with the same counts bills nothing twice and three 80k requests bill 240k input; the latest request's `last.inputTokens` (cached included once) and `modelContextWindow` are kept as the context measurement on the turn's `message_end` and stored on the context row apart from the billing header.

A person's refusal ends the turn (`cancel`), as for the other CLI harnesses. The offline stub is `tests/bdd/plugins/Harnesses/StubCodex.ts`: `bun StubCodex.ts <text> <delay ms> <mode>` with the modes `tools`, `approve`, `patch`, `patch-fail`, `fail`, `crash`; the harness appends `app-server`.

## The six harnesses compared

| | `agent-harness` | `claude_code` | `pi` | `codex` | `grok` | `antigravity` |
|---|---|---|---|---|---|---|
| Who runs the loop | our graph (`InternalHarness`) | `claude -p --output-format stream-json` process | `pi --mode json` process | `codex app-server` process: JSON-RPC both ways on stdio | `grok agent stdio` process, over ACP (`AcpHarness`, `GROK_DIALECT`) | `agy acp` process, over ACP (`AcpHarness`, `ANTIGRAVITY_DIALECT`) |
| Who owns the tools | our tool runtime | the CLI's built-ins (`Bash`, `Read`, `Edit`, ... for a coding turn) plus ours over MCP (`mcp__agha__<tool>`) | the CLI's built-ins (`read`, `bash`, `edit`, ...) plus ours via the `pi_agha_mcp.ts` extension (Pi has no MCP) | the CLI's `shell` and `apply_patch` plus ours over MCP (`enabled_tools`: every offered tool of ours; approval stays server-side) | the agent's own tools plus ours over MCP (`agha`); we report them as signals. v1 gives it no client file or terminal methods | the agent's own tools plus ours over MCP (`agha`), as for `grok` |
| Sessions / history | our records; the graph holds the transcript; `suspend` and `resume` supported | one mapped session per Agent Harness timeline; `--resume` on the same absolute cwd. On a harness switch, the host compacts and hands off local history; same-session requests do not replay it | one mapped session per timeline via the persistent session dir and `--session`; missing or wrong-cwd state starts a new session with warm context | one mapped thread per timeline; account route resumes `thread/resume` in the selected Codex home, gateway route keeps its `CODEX_HOME` under app-private state. Switches send only the uncovered transcript range, compacted when necessary | ACP `session/load` resumes when the peer advertises `loadSession`; unsupported/missing load falls back to `session/new` with warm context (live verification pending) | as `grok`; `session/load` is still unconfirmed against a live Antigravity peer |
| Streaming | graph emits `model.delta` | partial messages (`--include-partial-messages`) become text and reasoning deltas | `text_delta`, `thinking_delta`, tool-call start events | `item/agentMessage/delta` and the reasoning deltas | `session/update` chunks become text and reasoning deltas | as `grok` |
| Input transport | n/a | stream-json frames on an open stdin (prompt and live steers) | one-shot string stdin; no `inputFrames` | JSON-RPC on stdio (`codex app-server`) | ACP `session/prompt` | ACP `session/prompt` |
| Approvals | `hold` | `hold` for our tools: `--permission-prompt-tool` asks us; `--allowedTools` lists what runs unasked; a PreToolUse hook on `Bash` enforces command rules. On the ambient route the person's own `~/.claude` settings also apply | `hold`: the extension blocks any tool the person did not approve, fails closed | `hold`: `approvalPolicy: on-request`; server requests go to `AiCliHost.approve` (a yes is `accept`, a refusal cancels the turn) | `hold`: `session/request_permission` is put to the person | `hold`: as `grok` |
| Model route | any model, our client | the person's own login when no model is named (ambient route); Anthropic on Bedrock natively; other Bedrock via gateway (`anthropic` codec); Ollama directly | Bedrock natively; Ollama via `models.json` | always the gateway (`openai-responses` codec) | Grok picks its own model; our model name is not forwarded; models come from ACP discovery | Antigravity picks its own model; not forwarded; ACP discovery |
| Auth route | none (our providers) | the person's own `claude auth login`; no token handling | the CLI's own provider config | the person's own `codex login` (pending live) or the gateway | `grok login` (`allowAmbientLogin: true`), or `apiKeySecret` (`secret:` reference, env only) | the person's own Google sign-in in `agy` (`allowAmbientLogin: true`); no API-key route |
| Recorded versions | n/a | `2.1.` (descriptor minimum `2.1.0`, recorded `2.1.263`) | `0.73.`, `1.3.` | `codex-cli 0.178.` | placeholder `0.1.0` (no vendor login was available) | placeholder `0.1.0` |
| Verified live | `tests/bdd/features/live/*` rows `own` on bedrock, ollama (and `scripted`) | same live features, rows `claude_code` on bedrock, ollama. **Pending**: a run on a person's own login | same live features, rows `pi` on bedrock, ollama | the real `codex app-server` against a **scripted** local model only (`CodexBinary.feature`; skipped where `codex` is not installed). **Pending**: a run with a person's own `codex login` | **Pending gate**: `tests/live/GrokLive.test.ts` (`AGH_LIVE_GROK=1`) | **Pending gate**: `tests/live/AntigravityLive.test.ts` (`AGH_LIVE_ANTIGRAVITY=1`) |
| Stubbed offline | scripted `fake` provider | `StubCli.ts` stub executable (`FullLoop/CliHarnesses.feature`) | `StubPi.ts` stub | `StubCodex.ts` app-server stub (`FullLoop/CodexHarness.feature`) | `StubGrok.ts` over `StubAcp.ts` (`Harnesses/Grok.feature`) | `StubAgy.ts` over `StubAcp.ts` (`Harnesses/Antigravity.feature`) |

How the sources back the table: capabilities in `Internal.ts` and `harnesses/src/index.ts`; session flags in `ClaudeCode.ts`,
`Pi.ts`, `codex/`; live rows were grepped from `tests/bdd/features/live/*.feature` (the suite runs only with `LIVE=1`, per
`tests/bdd/Live.bdd.test.ts`, and needs AWS credentials and Ollama).

The default built-in tool of ours is `bash` (docs/PLUGINS.md): a CLI harness is served it over the local MCP endpoint like any tool of ours, so it needs a yes in `call` every time (the read-only pass of the in-process loop does not apply there); a coding turn keeps the CLI's own shell as well, and the command rules screen both.

Approvals, in more detail (`cli/Host.ts`, `Host.ts`): a tool of ours that needs no approval, a read-only built-in (`READ_ONLY_BUILTINS`)
and a built-in the run explicitly allows (`options.allowed`, which a coding turn sets) run unasked; everything else makes the CLI
ask first, and the ask becomes an approval signal. A tool of ours that needs a yes is put to the person in `call` whatever the CLI
does, so the gate does not depend on a vendor default. On an **ambient** route (no `model`/`profile`) the CLI reads the person's own
settings, so a tool pre-allowed there runs without asking; only a route keeps the CLI to our approvals (`CliHarness` constructor doc).

## Steering and delivery across harnesses

**The shared contract.** Every harness declares a `SteerMode` in `HARNESS_STEER_MODES`: `inject` (into the running turn: built-in, Claude Code, Codex), `restart` (cancel and prompt again, dropping work in progress: Grok, Antigravity) or `next_turn` (Pi). A new `HarnessId` does not compile without one. `agent/src/harness/Steer.ts` owns delivery: `claimSteer` reserves the queued steer and marks the write, and the first settlement wins (`accepted`, `unused` stays queued, `uncertain` is held for the person and never resent by itself). An `inject` harness gives `coordinateSteers` an `ISteerPort` (`ready`, `send`, optional size and time limit); the coordinator does order, cancellation, deadline and exit. A `restart` harness uses `claimSteer` around its new prompt. `tests/agent/SteerContract.test.ts` states the rules.

The single capability gate is `steerCapability` (`sessions/src/Coding.ts`, read from `HARNESS_STEER_MODES` in `core/src/Harnesses.ts`), shared by direct `turns.steer` and `turns.queue.promote`: `live` for `agent-harness`, `claude_code`, `codex`, `antigravity` and `grok`; `next_turn` for `pi` (`unverified`) and an unknown harness (`unknown`). A direct steer to a `next_turn` harness becomes a next-turn queued message (or `not_steerable` with `when_idle: refuse`); promotion is refused with `not_steerable` and keeps the original row. Queue policy, edits, moves and the edit lease are in [AGENT_SESSIONS.md](AGENT_SESSIONS.md).

- **Native loop (`agent-harness`).** Inject is said before the next model call (after open tool results when non-interrupting); redirect closes open calls and restarts from the entry. A human interrupt during a foreground tool ends that call as interrupted, or with a job host moves it to a background job and interrupts unstarted queued calls; Stop closes open calls and rejects waiting steers; suspension rejects pending steers. `control.accepted` is announced and `control.applied` records the message once in order. Tests: `tests/agent/EngineSteering.test.ts`.
- **Codex.** Only interrupting corrections (`steer.interrupt`) are admitted while a turn is active, one `turn/steer` at a time with the active thread and expected turn ID. A matching reply's turn ID must persist `accepted` before `acknowledge`; mismatch, stale or lost reply, transport failure, exit or Stop after dispatch persists `uncertain` and never applies. Only JSON-RPC parse errors, invalid requests, missing methods and invalid parameters release the attempt as unused. Other RPC errors leave delivery uncertain. Neither outcome sends a follower. Reply waiting is bounded by 2 s (`STEER_SETTLE_MS`) or the remaining turn deadline; `turn/completed` freezes admission (an early matching late reply may still settle before the cutoff, a later one records `deadline`). A turn deadline interrupts with a 5 s grace (`INTERRUPT_GRACE_MS`). A non-interrupting background correction is deferred without reserve or send and blocks its follower; it remains queued for the normal next-turn fallback (or `when_idle: refuse` drops it). Tests: `tests/harnesses/CodexAppServer.test.ts` over `tests/harnesses/CodexAppServerStub.ts`.
- **ACP (`grok`, `antigravity`).** One prompt at a time in one session. A human correction sends one `session/cancel` (deduplicated), waits for the correlated stop and continues in the same session; `AcpClient` bounds an unconfirmed cancel by `cancelTimeoutMs` (default 10 s) and then closes and kills the child. Attribution is by correlated continuation outcome: updates with a known stale message ID from the previous prompt are filtered before mapping; unseen or missing message-ID output is preserved but never acknowledges; refused, cancelled, failed or lost continuations do not accept and hold the attempt `uncertain`. Background (`interrupt: false`) updates do not cancel, follow in order after the current prompt, and are not sent if that prompt is independently cancelled; a tool permission pending can be cancelled once and continued. Protocol: [ACP.md](ACP.md); tests: `tests/harnesses/AcpClient.test.ts`.
- **Pi (gated).** It stays one-shot and resolves `next_turn` as above. `tests/sessions/QueueEdit.test.ts` and `tests/harnesses/PiOneShot.test.ts` cover the capability and one-shot paths.
- **Durable delivery.** `JournalSteerDelivery` reserves the FIFO head steer of the turn before writing, requires the live owned turn/session and no other unresolved attempt, and persists attempts on the queued request: `none -> reserved -> awaiting -> accepted -> applied`; `reserved/awaiting -> none` only on proven-unused release; `reserved/awaiting/accepted -> uncertain -> resolved` on ambiguity or explicit resolution. A receipt is stored on `awaiting`/`accepted`; acceptance alone leaves the request queued until ordered `control.applied` applies it once and marks `applied`; duplicate or stale acknowledgements and later discard are ignored. Unresolved attempts (including `accepted` without committed `control.applied`) are held from drain, expiry, promotion, edit, move and withdrawal (`delivery_pending`). Recovery preserves committed `applied`; when a turn closes it marks unresolved attempts (including accepted corrections without a committed application) `uncertain` with `crash`, `deadline`, `terminal_exit` or `ambiguous_write`, keeping receipts and never replaying solely on a timer; malformed metadata fails closed. Tests: `tests/sessions/SteerDelivery.test.ts`, `tests/sessions/RequestAttempt.test.ts`, `tests/sessions/RequestAttemptGuards.test.ts`, `tests/sessions/SteerDeliveryOrdering.test.ts`.
- **Explicit resend or dismiss.** Only an `uncertain` queued steer is resolved through `turns.queue.resolve` (`POST /api/v1/harness/sessions/{session_id}/queue/{request_id}/resolve`) with matching session, request and attempt id. `dismissed` withdraws the original once; `resent` requires `acknowledge_duplicate_risk: true` (default false; otherwise `duplicate_risk_unacknowledged` and nothing changes), withdraws the original and creates one fresh ordinary queued next-turn message with preserved user options and no attempt/taken/promoted/edit metadata, waking the drain. Retry is idempotent; the opposite resolution is `attempt_already_resolved`; rollback leaves the original uncertain. The queue card hides normal actions on a held/uncertain row and offers **Dismiss** immediately and requires duplicate-risk confirmation for **Resend**; the demo backend mirrors it. See [APP.md](APP.md) and `tests/sessions/ResolveSteerDelivery.test.ts`.
- **Coverage and live checks.** On 2026-12-26, Codex 0.177.4 and Antigravity 1.6.1 each followed a mid-response correction and recorded it once in SQLite. These checks exercised the adapters. Desktop interaction, live Grok steering, and Claude Code and Pi streaming remain unverified. Scripted tests cover cancellation, lost replies and recovery. See [the steering plan](specs/2026-12-26-harness-steering.md).

## Claude Code on your own login (ambient route)

Naming `claude_code` for a session or an agent, with no model, runs the unmodified `claude` binary on the person's own login. This is a
route on purpose, so the plugin row needs no `allowAmbientLogin` (a row mounted for model routes that is asked for no model by another
harness still refuses; `pi` and `codex` keep the old rule). The router stays pick by id: an id that is not mounted is a
`HarnessRouteError`, never a fallback. Code: `plugin-harnesses/src/ClaudeCode.ts`, `Cli.ts`.

- **The rule.** The person signs in with `claude auth login` (or Settings > Harnesses > Sign in). agha handles and stores no token. It does
  not resell usage. The product name does not use "Claude Code" or "Anthropic".
- **No key is copied.** The child starts from `AMBIENT_LOGIN` (`cli/Environment.ts`): the runtime names (`PATH`, `HOME`, `USERPROFILE`, proxy and
  CA names ...) plus `CLAUDE_CONFIG_DIR`, where the CLI finds its own login. Never `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`,
  `ANTHROPIC_MODEL`, `CLAUDE_CODE_USE_BEDROCK` or `_VERTEX`, `AWS_*`, or `OPENAI_API_KEY`, so a key in the host cannot replace the login the person
  chose. A caller's own `env`, or a route's launch (an API-key or cloud route), still wins.
- **Signed out.** The probe of "Availability and probe" runs `claude auth status` (cached 30 s). When it says `signed_out`, the turn ends
  `failed` with `cli_signed_out` and a message that names the Sign in button of Settings > Harnesses. A probe that cannot tell is not a refusal.
  A row with a `command` (a stub) is not probed.
- **Truthful capabilities.** `CLAUDE_CODE_CAPABILITIES` (`harnesses/src/index.ts`): approvals are held for our tools, and it needs `cli` and
  `filesystem`. The person's own `~/.claude` settings apply, so a built-in they pre-allowed runs without asking; the capability shape cannot
  say that, so do not read `approvals: "hold"` as a promise about it. Only a model route keeps the CLI to our approvals.

## Versions

Every CLI has a **minimum** version and no maximum: `minimumVersion` on its descriptor (Pi: `PI_MINIMUM_VERSION`). Any newer version runs; there is no list
of allowed versions. An older one is `outdated` in Settings and ends a turn with `cli_version_unsupported`. `recordedVersion` is the last one tried, for
information only. A newer CLI that changes its protocol shows up as a failed turn, not as a refusal.

## Attachments

One rule for every CLI harness (`agent/src/harness/cli/Attachments.ts`): a file on the current message or on a steer is delivered, or the prompt says it
was not. Every binding declares `imageInput`: `native` (Claude Code, Codex), `file` (Pi) or `none`; ACP harnesses follow the agent's `image` prompt
capability. PNG, JPEG, WebP and GIF are delivered as images. Text files are inlined. Anything else (PDF, audio, video, other images) becomes a line naming
the file and its type. Earlier messages are replayed as text only.

## Availability and probe

Which subscription harnesses can run on this machine: `claude_code`, `codex`, `grok`, `antigravity` (`HarnessId` in `core/src/Harnesses.ts`).
Code: `packages/harnesses/src/availability/`. This is detection only; grok and antigravity run turns over ACP (sections "The grok harness" and "The antigravity harness").

One state per harness (`HarnessAvailability`, a discriminated union on `kind` with `probeId` and the data of that state):

| State | Data | Means | Derived flag |
|---|---|---|---|
| `missing` | `installHint` | the executable is not on PATH, or its version command failed or timed out | `canInstall` |
| `outdated` | `found`, `minimum` | the version is below `minimumVersion`, or has no readable version | `canInstall` |
| `signed_out` | `version` | the auth-status command exited nonzero | `canSignIn` |
| `ready` | `version` | version ok and not signed out | `canStart` |

Before the first probe the state is `unprobed` (the app shows "checking"). `reduceAvailability(state, event)` is the only place a state
changes. Events: `probe_result` (any state to the finding), `login_finished` (only from `signed_out`), `install_finished` (only from
`missing`). A result whose `probeId` is older than the newest applied is ignored (the same object comes back). `canStart`, `canSignIn`
and `canInstall` come from `availabilityFlags(state)`; they are never stored.

The descriptor table `HARNESS_DESCRIPTORS` has one row per harness: `id`, `displayName`, `executable` and `windowsNames` (the `.cmd`
shims), `versionArgv`, `minimumVersion`, `recordedVersion` (last tried), `loginArgv`,
`installHint`, `authStatusArgv` and `docsUrl`. `claude` uses `auth status` and `codex` uses `login status`. `grok` and `agy` have
`authStatusArgv: null`: the status command is not known, so the probe cannot tell and treats a working version as `ready`. Their
versions are placeholders (no vendor login was available); a live check settles them.

**Finding a CLI.** One module, `cliRuntime(name)` (`availability/CliRuntime.ts`), finds Claude Code, Codex, Grok, Antigravity and Pi and builds the environment each runs with. It is read at run time, never captured at build time, so a later install or move is seen. The desktop engine starts without a PATH: on Windows the PATH is rebuilt from the registry, then the installers' folders are searched (`~/.local/bin`, `~/.grok/bin`, `~/.gemini/bin`, the npm global folder, the WinGet links folder). An npm `.cmd` shim that starts a native program is run as that program. The probe, model discovery, turns, the sign-in and install terminals and Pi's helper lookup (`rg`, `fd`) all use it (`claudeCliRuntime`, `codexRuntime`, `antigravityRuntime` are thin names for it). The environment is an allow list: runtime variables plus the folders that hold the CLI's login (`CODEX_HOME`, `CLAUDE_CONFIG_DIR`, ...); no API key or token is copied (`tests/harnesses/CliRuntime.test.ts`).

**The session's model and reasoning.** `applyTurnSettings` (`harnesses/src/TurnSettings.ts`) is the one way Claude Code, Codex and the ACP harnesses validate the settings, adapt the reasoning level and report an error. Under Claude Code a catalogue choice (`provider:model`) is refused with an error that says to pick one of the CLI's models or use the built-in loop; it is never silently replaced by the CLI default.

**Command rules.** With command deny rules, Claude Code runs `CommandsHook.ts` as a PreToolUse hook. It is a registered file (`WORKERS`, id `commands_hook`): a script bundle ships `CommandsHook.js` beside the engine and the hook runs with the engine's `bun`; `AGENT_HARNESS_WORKER_COMMANDS_HOOK` overrides the place. Only a compiled executable, where the file is embedded, cannot run it; there `Bash` is turned off.

**Install and update.** A `missing` Claude Code runs Anthropic's own installer (`install.ps1` on Windows, `install.sh` elsewhere; no
Node needed). An `outdated` one runs `claude update` (`updateArgv`). Codex keeps `npm install -g`.

`HarnessProbe.probe(id)` follows bundle-safety rules: it finds the executable on PATH (with `.cmd` shims on Windows), runs the version
argv and then the auth-status argv with `Bun.spawn`, `windowsHide`, captured stdout and stderr, a 10 s timeout and a kill of the whole
tree on timeout (`taskkill /T /F /PID` on Windows). The child env is an allow list (PATH, system root, home and app-data folders,
temp, locale): never `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`. A timeout in the auth command says nothing about the login, so it counts
as `ready`. The probe id grows per harness and the last state is cached. Tests pass `path`, `resolve` and `spawn` to use stub executables.

### Sign in and the availability event

`harnesses.sign_in` (`POST /api/v1/harness/harnesses/{harness_id}/sign_in`, scope `terminals:run`, catalogue 4.31) is the Sign in button of Settings. Code: `hostHarnessesSignIn` and `HarnessesState` in `packages/host/src/methods/Harnesses.ts`.
It runs a shell, so it has the gate of `terminals.create`: the host option `terminals.enabled` (else `terminals_not_configured`) and an operator (else `session_forbidden`).

| Event | From | To | Result |
|---|---|---|---|
| `harnesses.sign_in` | `signed_out` | `signed_out` | opens one terminal titled "<Name> sign in", types `<executable> <loginArgv>; exit` (`& exit` in cmd), answers `{ harness_id, terminal_id, command }` |
| `harnesses.sign_in`, a login terminal is already open | `signed_out` | `signed_out` | answers the same `terminal_id`: one login per harness |
| `harnesses.sign_in` | `ready`, `missing`, `outdated`, `unsupported_version` | no change | `harness_not_signed_out` (409) |
| `harnesses.sign_in`, no login command (Antigravity: `loginArgv` is empty, it signs in on first run) | any | no change | `harness_no_login_command` (422); the app shows the text and no button |
| the login terminal exits or is closed | `signed_out` | the probe's finding (`login_finished`) | the host probes again; a stale probe id is ignored by the reducer |
| the host stops | any | no change | the watchers end without a probe |

A closed login terminal with the state still `signed_out` changes nothing and publishes nothing: the row stays `signed_out` and the button stays (retry is the same call). A first probe of a harness whose state kind differs from the last one announced (a harness never announced counts as `previous_state: null`), from `harnesses.status` or from the re-probe after a login, publishes one fact event `harness.availability_changed` (`EventType.HarnessAvailabilityChanged`, docs/EVENT_BUS.md) with `harness_id`, `state`, `previous_state` and `probe_id`; the Settings page refreshes from it. The login runs the vendor CLI in the person's own shell: the host copies no token, and no `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` is given to it by this feature. Tests: `tests/api/HarnessSignIn.test.ts` (a scripted pty and a fake-spawn probe), the scenario in `tests/bdd/plugins/Harnesses/HarnessSignIn.feature` (a stub CLI that is signed out until its `login` ran).

## The grok harness

`grok` is an ACP agent, not a `CliHarness`: the plugin `plugin-harnesses/Grok` builds an `AcpHarness` (`packages/harnesses/src/acp/`) with
`GROK_DIALECT`. It starts `grok agent stdio` and speaks ACP to it (docs/ACP.md): `initialize`, `authenticate`, `session/new` (or
`session/load` to resume), `session/prompt`, and `session/cancel` (a notification). The loop is Grok's; we report what it does as
signals, and a `session/request_permission` is held for a person (`approvals: "hold"`, `needs` `cli` and `filesystem`; not
`CLI_CAPABILITIES`). When nobody can approve and the agent could write, the turn fails with `cli_approval_unavailable` before the process starts.

- **Login.** The person's own: `grok login` (device auth), cached by the CLI. The row needs `allowAmbientLogin: true` for it, because
  that login is the ambient route. Without it, and without `apiKeySecret`, the harness refuses to be built. The agent's model is not
  forwarded: Grok picks its own. One login per harness.
- **API key.** Only by reference: `apiKeySecret: "secret:env:XAI_API_KEY"` on the row. It is resolved through the secrets service
  (or the process environment for `secret:env:`) when a turn starts, set as `XAI_API_KEY` in the child's environment only, never in
  argv, never logged, and forgotten when the turn ends. A reference that names nothing ends the turn `secret_not_found`.
- **Environment.** The child gets an allow list (runtime variables plus the folders that hold the login cache). `ANTHROPIC_API_KEY` and
  `OPENAI_API_KEY` are never copied. The process runs with `windowsHide`, captured stderr and a `taskkill /T /F` tree kill; a `.cmd`
  shim is found through `WindowsShim`. `command` on the row replaces the executable (the BDD stub).
- **v1 uses no client file or terminal methods.** `initialize` advertises neither capability and a call of one is answered "method
  not found". The agent works on the folder itself.
- **UNCONFIRMED until the live gate** (`tests/live/GrokLive.test.ts`, a pending gate, run by a person with `AGH_LIVE_GROK=1` and a real login):
  the version to record (the descriptor's is a placeholder), that `initialize` offers the auth method `cached_token`, that a write is asked
  with `session/request_permission` first, and that `session/load` resumes.

The plugin is bundled (`BUNDLED_MODULES`) and has a row in `apps/agent-harness-api/resources/plugins.desktop.yaml`, off (`enabled: false`) because it is experimental and needs
the person's own `grok` install. Turn it on there, or add the row of `config/plugins.experimental.yaml` to your own file.

### Models per harness

`harnesses.models` answers, per harness, the models its CLI takes by name (`--model`): `{ id, name, is_default }`. This is not `models.list` (gateway rows keyed `provider:model`). Code: `availability/Models.ts`.

- Native choices come from the active profile. Codex uses app-server model/list, Claude Code uses the models in the stream-json initialize response, and Antigravity uses ACP session/new. Claude descriptor rows supply token limits only for matching listed IDs. An unavailable or empty list offers no native models.
- `harnessModels(id, state, discovered)` is pure. Only a `ready` harness lists models; any other state answers `[]` with its state.
- `HarnessModelCache` shares one discovery per harness and probe ID. A stale completion reads the newer entry. Native delegate validation refreshes the probe so a profile switch replaces the previous choices.
- The host option `harnesses.discover` can supply a model list for a custom probe. Discovery errors leave native choices empty.
- The composer lists these models under the harness in the Model Selector: see [APP.md](APP.md#the-composers-harness-selector-and-models-per-harness).

## The antigravity harness

**Full access and read-only agents are independent.** Full access controls approval
prompts; it does not lift an agent's `tools.access: read` or
`shell_profile: read_only` ceiling. The shipped Orchestrator is read-only and
delegates implementation to Builder. ACP keeps such an agent in `default` mode,
even when its session selected Full access, and the same rule applies in progressive
sessions: only the read-only ceiling, not progressive disclosure, keeps a turn in
`default` mode. Both `grok` and `antigravity` recognise hosted Agha MCP calls by their
`agha` server envelope (`ServerName`, `ToolName`, `Arguments`), relay them under the
real tool name, and apply the host's permission. Its execute requests are classified
from `CommandLine` (Antigravity), `command_line`, or the existing command fields;
unreadable, unknown or writing commands remain blocked. A CLI may describe a
policy rejection as "user denied permission" even when no person was asked.

`antigravity` is an ACP agent like `grok`: the plugin `plugin-harnesses/Antigravity` builds an `AcpHarness` with `ANTIGRAVITY_DIALECT` (`packages/harnesses/src/acp/AntigravityDialect.ts`).
It starts `agy acp` and speaks ACP to it (docs/ACP.md). The loop is Antigravity's; a `session/request_permission` is held for a person
(`approvals: "hold"`, `needs` `cli` and `filesystem`). When nobody can approve and the agent could write, the turn fails with
`cli_approval_unavailable` before the process starts.

- **Sign-in.** Only the person's own cached Google sign-in: `agy` signs in interactively once (or `agy acp --login`), and `agy acp` reuses it.
  There is no API-key route and no `apiKeySecret`. The row needs `allowAmbientLogin: true`, because that sign-in is the ambient route;
  without it the harness refuses to be built. The agent's model is not forwarded. No `authenticate` call is made (`authenticateMethodId` is
  `null`). `harnesses.sign_in` returns `harness_no_login_command`: there is no login argv, and the sign-in happens in a terminal running `agy`.
- **`--gemini-dir`.** Decision: an OPTIONAL row option, OFF by default. `geminiDir: <path>` adds `--gemini-dir <path>` to the argv of `agy acp`. It
  is a path, never a secret. Without it the flag is not passed and `agy` uses its own home.
- **Version gates.** After `initialize` the dialect reads `agentInfo.version` and refuses a version below the descriptor minimum with a clear
  message (the turn ends failed). Known quirks are a small table keyed by version range (`ANTIGRAVITY_VERSION_GATES`), empty until a live check records one.
- **Environment.** An allow list, as for grok. `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` and `GOOGLE_API_KEY` are never copied.
  The process runs with `windowsHide`, captured stderr and a `taskkill /T /F` tree kill. `command` on the row replaces the executable (the BDD stub).
- **v1 uses no client file or terminal methods**, as for grok.
- **UNCONFIRMED until the live gate** (`tests/live/AntigravityLive.test.ts`, a pending gate, run by a person with `AGH_LIVE_ANTIGRAVITY=1` and a
  real sign-in): the version to record (the descriptor's `0.1.0` is a placeholder), the `authMethods` ids, that a write is asked with
  `session/request_permission` first, whether `session/load` resumes, what `--gemini-dir` does exactly, and any version quirk.

The plugin is bundled and has a row in `apps/agent-harness-api/resources/plugins.desktop.yaml`, off (`enabled: false`), like grok. Tests: `tests/bdd/plugins/Harnesses/Antigravity.feature`
(a stub `agy`, `StubAgy.ts` over the shared `StubAcp.ts`), `tests/harnesses/AntigravityDialect.test.ts`. The shared client tests (`tests/harnesses/AcpClient.test.ts`) are the
common contract suite; there is no separate per-harness contract suite.

## Adding a harness as a plugin

There are two routes. Pick by what the CLI speaks.

- **ACP dialect route** (the CLI has an ACP server mode, as `grok agent stdio` and `agy acp` do): no binding. Add an `AcpDialect` (`packages/harnesses/src/acp/Dialect.ts`: the harness id, executable and argv, the `authenticate` method id or `null`, the child env allow list, version gates) and a plugin that builds an `AcpHarness` with it (`plugin-harnesses/src/Grok.ts` and `Antigravity.ts` are the models). Test it with a stub that extends `tests/bdd/plugins/Harnesses/StubAcp.ts`.
- **`CliHarness` binding route** (the CLI prints its own JSON lines, as `claude`, `pi` and `codex exec` do): the steps below. (`codex` itself is a `CliHarness` subclass over `codex app-server`.)

For either route, a **subscription harness** also needs these (the plan, "Parts"):

1. A row in `HARNESS_DESCRIPTORS` (`availability/Descriptors.ts`) and the id in `HarnessId` (`core/src/Harnesses.ts`): executable, `.cmd` shims, version argv, minimum and recorded version, login argv, install hint, auth-status argv, docs link, models. The probe, `harnesses.status` and the Settings page read it; no literal lives elsewhere.
2. The plugin in `BUNDLED_MODULES` (`apps/agent-harness-api/src/Modules.ts`) and a row in `apps/agent-harness-api/resources/plugins.desktop.yaml` (bundle-safety: a plugin missing there works in dev and fails in the packaged app), and a row in `config/plugins.experimental.yaml` while it is experimental.
3. Child process rules: `windowsHide`, a minimal allow-list env (never `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` unless an API-key route was chosen), captured stderr, `taskkill /T /F` on Windows, a key only by `secret:` reference and never in argv.
4. Truthful `capabilities` (not `CLI_CAPABILITIES` by default), and the error `cli_approval_unavailable` when nobody can approve and the agent could write.
5. Docs: a row in the comparison table above, in [EXPERIMENTAL.md](EXPERIMENTAL.md) and in [SUBSCRIPTION_HARNESSES.md](SUBSCRIPTION_HARNESSES.md); a pending live gate under `tests/live/` for a login no agent has.

For another **coding CLI** on the binding route (extends `docs/MODEL_GATEWAY.md` "How to add another CLI"):

1. **Binding**: `packages/harnesses/src/bindings/<Cli>.ts` implementing `IAiCliBinding` (`cli/Harness.ts`): `name`, `executable`,
   `recordedAgainst`, `versionArgv`/`versionEnv`, `argv`, `route`, `hostArgv`, `hostEnv`, `prompt`
   (use `conversationPrompt`), optional `inputFrames` (newline-delimited writable stdin; omitted => one-shot string stdin),
   `parse(line)`, plus the `IAiCliNaming` members (`server`, `callIdKey`, `cliTool`, `plain`). If the
   CLI can only talk one vendor API, return `modelEndpoint: true` from `route` and implement `startModelEndpoint`
   (`IAiCliModelEndpointBinding`), starting `startModelGateway`; add a codec only for a wire we do not have.
2. **Export it** from `bindings/index.ts`, and add `[Binding, description]` to `CLIS` in `packages/harnesses/src/index.ts` (this
   feeds `registerHarnesses` and `registerHarnessNames`). Give it `codingTools` (the factory reads `binding.codingTools`).
3. **Plugin**: `plugins/harnesses/src/<Cli>.ts`, same shape as `Codex.ts`:
   ```ts
   export default harnessPlugin({
     name: new MyBinding().name,
     description: "...",
     capabilities: CLI_CAPABILITIES,   // or a truer set, see limits
     build: (options, plugin) => cliHarness(new MyBinding(), options, plugin),
   });
   ```
   Export it from `plugin-harnesses/src/index.ts`. `harnessPlugin` injects `harnesses` and registers the entry; the plugin's
   `command` option overrides the executable (that is how tests point at a stub).
4. **Record before you parse**: run the CLI against a scripted local server, keep the output lines as fixtures, put the version
   prefix in `RECORDED_AGAINST` (an unrecorded version is refused).
5. **Tests**: a stub executable in `tests/bdd/plugins/Harnesses/`, a scenario in `tests/bdd/plugins/FullLoop/` (modelled on
   `CodexHarness.feature`), and, where the binary can be installed, a skipped-when-absent scenario like `CodexBinary.feature`.

For a **non-CLI** harness (an in-process SDK, say): extend `AiSignalHarness`, write `signals()` yielding `AiHarnessSignal`s, set
honest `capabilities`, implement `stop()` if it owns anything that runs, and register it with `harnessPlugin({ ..., build })`.
`Host.ts` says its host is shared by "a coding CLI and an in-process agent SDK alike".

## Known limits

All from code or `docs/MODEL_GATEWAY.md`.

- **`model.requested` is our request, not the CLI's.** The CLI sends its own system prompt, tools and compaction. Temperature,
  top-p, stop sequences and `maxOutputTokens` do not reach the model on a CLI harness (index header). Codex account turns forward the selected native reasoning effort; other CLI routes retain their existing behavior.
- **No graph, routing or forced tool choice** on CLI harnesses; step budget is judged when the CLI's model call starts (Claude
  also gets `--max-turns`; Pi has no equivalent); `maxCostUsd` counts priced tokens only, the vendor's cost is information.
- **Results are text**: an image or blob a CLI returns becomes a string; a failed turn keeps the error message, not stderr.
- **Context and native sessions**: the database maps each Agent Harness session/timeline/harness to its native id, cwd and covered-message marker; private CLI state is under app data, not a workspace. Same-harness requests resume without replay. Switching harnesses (including switching back) replays only missing transcript, compacted when needed, regardless of the `replay_history` default (`false`); the option enables replay for other newly opened native sessions. If an ACP peer cannot load sessions, it starts a new one and receives warm context instead. Skill tools become available over MCP from the turn after a skill is loaded, because the host fixes its tool list when it opens.
- **Safe use**: give CLI harnesses only agents with someone to approve; a CLI that could write is not started without one.
- **Capabilities.** `claude_code` has `CLAUDE_CODE_CAPABILITIES` and `pi` has `CLI_CAPABILITIES` (both `approvals: "hold"`); Codex has its own, `CODEX_CAPABILITIES` (approvals `hold`, over its app-server requests).
- **Codex**: `codex-cli 0.178.` and the installed `0.177.4` are recorded; a real account turn on 0.177.4 passed through the managed engine bundle ([report](specs/reports/2026-12-18-codex-account-runtime.md)). The desktop mounts Codex with `allowAmbientLogin: true`, keeps its selected runtime/home references and discovers native models through `account/read` and `model/list`. Account turns use the native model settings hook on `IAiHarness`, bypassing the gateway catalogue; explicit gateway routes keep their `CODEX_HOME` under the session's app-private native-state directory and refresh its local gateway config per turn. The turn's usage is attached to its last message; one process serves one turn, with the thread on disk. A call of our tools over MCP by real Codex was run against a scripted model (`tests/agent/CodexMcpTools.test.ts`). The `item/tool/call`, `item/tool/requestUserInput`, `mcpServer/elicitation/request`, token refresh and legacy approval requests are answered "method not found". `turn/interrupt` is sent when time runs out; cancellation kills the tree. Live account approval, cancellation and resume remain unverified.
- **Gateway**: reasoning from a model is sent to Codex as a summary and dropped when Codex sends it back, so a model that needs
  its own reasoning replayed loses it on that route; `store`, `previous_response_id`, `background` and WebSocket transport
  are not served; some OpenAI error and Chat streaming shapes were not run against a real client (doc, "Not verified").
- **Claude Code**: repository config is deliberately kept out (`--setting-sources user`): do not relax it. The run on a person's own login (ambient route) was run only against stubs here (`StubCli.ts`); a live run is a **pending** gate. The desktop engine mounts it (row `claude`, `allowAmbientLogin: true`): `ClaudeCodeHarness` passes the session's model and reasoning as `--model` and `--effort`. With command deny rules, the desktop engine bundle ships the hook (see "Command rules"); only a compiled executable turns `Bash` off. Its input stays one-shot string stdin: the writable stream-json path is opt-in and gated on a trusted exact CLI version plus session mode evidence; production evidence is empty, so live steering is not enabled (see "Opt-in writable stdin").
- **Grok**: the version to record is a placeholder (`0.1.0`); the auth method (`cached_token`), the permission request, `session/load` and the model list are **UNCONFIRMED** until `tests/live/GrokLive.test.ts` runs with a real login. `grok` has no auth-status command known, so the probe cannot tell signed out from ready (a working version is `ready`). No client file or terminal methods in v1. The desktop row is off.
- **Antigravity**: as Grok (`tests/live/AntigravityLive.test.ts`); no login command (it signs in on first run, so `harnesses.sign_in` answers `harness_no_login_command`); no API-key route; the version gate table is empty until a live run records a quirk; `--gemini-dir` is off by default and its exact effect is unconfirmed.
- **ACP harnesses** (`grok`, `antigravity`): our model name is not forwarded (the agent picks its model); our tools are not served over MCP to them; a hung process is killed as a tree after a cancel timeout, and a stale `session/update` after close is dropped.
- **Pi**: no MCP and no permission prompts of its own, so approvals depend on the extension; `grep`/`find` are offered only if
  `rg`/`fd` are on PATH. Its input stays one-shot string stdin: the binding has no `inputFrames` contract.
- **Unrecognised lines** are kept only on the harness object. Live scenarios need `LIVE=1`, AWS credentials and Ollama.

## The CLI's folder per turn

A CLI harness runs in the `cwd` of the turn's harness options (`cliHarness` reads it per turn; left out, the working directory), so the host can run a session bound to a project in the project's folder. A CLI keeps its session under the absolute cwd it was started in (Claude Code resumes only there), so a `resume` id is passed together with `resumeCwd`, the cwd that session started in: when the turn's absolute cwd differs, `resume` is dropped and the CLI starts a fresh session (no stale id). Without `resumeCwd` the id is used as before.
