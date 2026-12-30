# Documentation

What is built and how to use it. Each page describes the code as it is and is kept true by `bun run docs:check` (broken links and paths, and code blocks that import a non-public path).

Plans, decision records, investigations and dated reports are not here: they live in [specs/](specs/README.md).

## Start here

| Page | What it covers |
|---|---|
| [STREAMING_MARKDOWN.md](STREAMING_MARKDOWN.md) | Streamdown integration, custom Markdown styling, theme tokens, streaming and completed-text behavior |
| [ACCOUNT_USAGE.md](ACCOUNT_USAGE.md) | Codex subscription windows, DeepSeek and OpenRouter balances, credentials, refresh and supported sources |
| [AUTOMATION.md](AUTOMATION.md) | Session-owned immutable automation source catalogue, access/revision behavior and the currently unavailable managed execution gate |
| [BROWSER.md](BROWSER.md) | Windows native Browser navigation, workspace profiles, typed agent control with real DeepSeek debug acceptance, file/permission decisions and verified activation/isolation limits |
| [COMPUTER.md](COMPUTER.md) | Computer use (slices c0 to c8): activation, the eight `computer_*` tools, consent, the gate, the host port, the native Windows engine, the stop control, application profiles, the skill, agent and tool group, where the code lives, how to prove it and what a person must still do |
| [GETTING_STARTED.md](GETTING_STARTED.md) | Build a program on the host only: the shortest path from nothing to a running agent |
| [CONFIGURATION.md](CONFIGURATION.md) | Where a setting comes from: the four layers, `explain` and `doctor`; the one `operations.<aspect>` shape (six aspects, eleven operations) |
| [DECISION_MODELS.md](DECISION_MODELS.md) | Decision, rerank and extractions kinds: the wire, the backends, the executor chain and cascade rules (shadow mode, never an allow on failure), the operation mappings, recorded features, agreement and calibration, the evaluation script, promoting a shadow entry |
| [PUBLIC_API.md](PUBLIC_API.md) | The public entry of each package, how to add one, how a consumer reads the changelog |
| [PACKAGES.md](PACKAGES.md) | The packages, what a consumer imports, the exports convention |

## How it works

| Page | What it covers |
|---|---|
| [LOCAL_EXTENSIONS.md](LOCAL_EXTENSIONS.md) | The ignored `local/` folder: profiles, plugin code and scripts for a few PCs only; `bun run local`; the build-time profile rule |
| [LOCALIZATION.md](LOCALIZATION.md) | Shared Lingui engine, typed ICU catalogs, language preferences, formatting and migration boundaries |
| [AGENT_LOOP.md](AGENT_LOOP.md) | How one turn runs: graph, nodes, tools, approvals |
| [COMPACTION.md](COMPACTION.md) | Compaction: the `Compact` node, turn summaries, the compact block, outcomes and settings |
| [HARNESSES.md](HARNESSES.md) | Who runs the loop: the own loop and the five CLI and ACP harnesses (`claude_code`, `pi`, `codex`, `grok`, `antigravity`), the probe, how to add one |
| [SUBSCRIPTION_HARNESSES.md](SUBSCRIPTION_HARNESSES.md) | The four subscription harnesses on the person's own login: ids, login commands, Sign in from Settings, the policy rules, picking a harness, models, troubleshooting, pending live gates |
| [ACP.md](ACP.md) | Agent Client Protocol: the verified method table, how `agha acp` works, editor settings for Zed and JetBrains, test with the fake peer |
| [AGENT_SESSIONS.md](AGENT_SESSIONS.md) | Sessions, timelines, turns, branching, regenerate, feedback, tenancy |
| [SESSION_TRACE_CLEANUP.md](SESSION_TRACE_CLEANUP.md) | Deferred session JSONL cleanup, durable ownership, retry bounds and the disabled automatic purge gate |
| [TIMERS.md](TIMERS.md) | Stored timers (`at`, `every`, `cron`) that wake a session with the variables of `agent_wake` |
| [APP_REBUILD.md](APP_REBUILD.md) | "Rebuild the app" in the command palette: a detached runner builds `dev` in a second slot, then swaps the running app |
| [JOBS_AND_SUBAGENT_SESSIONS.md](JOBS_AND_SUBAGENT_SESSIONS.md) | Background jobs, and sub-agents that run in sessions of their own |
| [COUNCIL.md](COUNCIL.md) | Background `/council` runs, presets, members, and answers in chat |
| [EVENT_BUS.md](EVENT_BUS.md) | The event bus package: envelope, topics, `Bus`, `MemoryBus`, durable consumers (phase E0), `StoredBus` (E1), what the host publishes and the watches over the bus (E2), the desktop app on the bus (E4), and the test that proves each review problem and done-when item (E7) |
| [NOTIFICATIONS.md](NOTIFICATIONS.md) | The `notifications` package: the rules table, channels (inbox, OS, webhook), preferences, de-duplication and coalescing, presence and the one-client OS notice, `notifications.*` and `presence.set`, the app inbox and badge |
| [WEBHOOKS.md](WEBHOOKS.md) | Webhooks, both ways: outbound subscriptions (the signed request, how to verify it, the retry table, the delivery log, auto-disable, the SSRF rules) and inbound hooks (`POST /api/v1/hooks/<name>`, the signature and 5 minute window, the seen-id table, status codes, `external.<name>.received`) |
| [MEMORY.md](MEMORY.md) | Facts, history search, the embedding drain, the vector index |
| [BROWSER_PROFILES.md](BROWSER_PROFILES.md) | Browser access profiles: a named allow list or deny list of domain patterns, host-wide, versioned; attached to a session type, an agent or a session; enforced at open, navigate and redirect; `browser_profiles.*`, `agha browser-profiles`, the `browser_profiles` table, the Settings editor |
| [TOOL_GROUPS.md](TOOL_GROUPS.md) | Tool groups: a name and members (tool names or patterns) resolved against the live registry; derived groups per plugin, MCP server and access, custom groups host-wide; `tool_groups.*`, `agha tool-groups`, the `tool_groups` table |
| [MODELS.md](MODELS.md) | Cards, offerings and providers; adding, removing or overriding a model; pricing |
| [PRICING.md](PRICING.md) | What a call cost: price lists and usage |
| [MODEL_GATEWAY.md](MODEL_GATEWAY.md) | The gateway and its codecs (experimental) |
| [COMMANDS.md](COMMANDS.md) | Commands (`/name`): the `commands` registry and its entry, the resolver as a state machine, command files and the directory plugin, the built-in domains, the working folder's commands, `commands.list` and `commands.run`, the message gate (`expand_commands`) and how a prompt command is stored, the settings and the widening rule, the demo backend |
| [SYSTEM_PROMPT.md](SYSTEM_PROMPT.md) | The model's system prompt as files: `config/system_prompt.md` shipped, a person's `system_prompt.md` that replaces it and `system_prompt.append.md` that adds to it, read again every turn; where each lives in the desktop app |
| [CACHING.md](CACHING.md) | Prompt caching: where the cache points go, what moves the start of the request and what does not, the settings `cachePrefixPoints` and `cacheTtl`, the hit rate in the app and the `model.cache_miss_suspected` event, the baseline script |
| [MCP.md](MCP.md) | MCP servers: declared in the plugins file, connected by a person (Settings, `/mcp:*`, `mcp.servers.*`) or shipped by a bundle; tools as `<server>___<tool>`, secrets by reference, approvals, policy, what was tested against, what is not built |
| [AGENTS.md](AGENTS.md) | Agents: shareable definitions (instructions, skills, MCP server names, tools, limits) as an `.agent.yaml` file: the format, the rules of what a file may carry, the revision, `requires`, the pure module in `core` (what is built: the definition; binding and catalog are not yet) |
| [MARKETPLACE.md](MARKETPLACE.md) | Plugin bundles (skills and commands in one folder, in the layout of a Claude Code plugin) and the marketplace that installs them: the manifest, catalogue and sources, install state and scopes, the `/plugin:*` commands, trust, pinning and policy, what is not built |
| [HOOKS.md](HOOKS.md) | Hooks: the 33 events and their status, observe and gate hooks, the decision, the dispatcher, `agent.onHook` and `agent.gate`, `createHost({ hooks })`, how to add an event |
| [OPENROUTER_API.md](OPENROUTER_API.md) | The OpenRouter API package: the vendored, pruned OpenAPI spec and the Zod 4 schemas generated from it (pinned generator), `z.input` and `z.infer`, updating and regenerating, the policy (open enums on responses, strict requests, nullable, stream events by discriminator), the guards; `core` consumes it in `converters/` (CONVERTERS.md) |
| [CONVERTERS.md](CONVERTERS.md) | The provider converter foundation in `core/src/converters/`: the `ProviderConverter` contract over the OpenRouter chat shape, the unsupported-parameter policy (pass, emulate, drop, refuse), usage arithmetic, the stored transcript to `ChatRequest` and `ChatResult` to `AiTurn` pair, the `ChunkAssembler`, the converters (Ollama, OpenAI and OpenRouter, Anthropic, Gemini, Bedrock Converse: model tables, thinking, replay, cache, usage, streams, errors, what is not yet checked live), the protocol registry and the shared test support |
| [PROJECTS.md](PROJECTS.md) | The projects base: what a project is (one or many repos, a folder of its own), the projects folder setting, repos by path and by url, git detection and forge recognition, binding to sessions, workspaces and worktrees, people and access, and its methods, CLI commands and app screen |
| [FORGES.md](FORGES.md) | Forges, pull requests and issues: the provider interfaces (transport, change request provider, issue tracker, registry, capabilities, error codes, cursor paging), admission of `gh` children (forge class, priority, abort and kill), the cache, the watcher, the `forge.*` events, the read-only issues (`git.issues.*`, Start session, `issue:` pill), the client state, and how to add GitLab, Linear or Jira with the conformance suite |
| [ISSUES.md](ISSUES.md) | Issues (the app's tasks): the tables, the states and the transition table, boards as queries, compare-and-set, access, and the `issues.*` methods |
| [storage-inventory/README.md](storage-inventory/README.md) | Bounded read-only storage inventory, producer registry, path-free Settings summaries and SDK contract |
| [storage-inventory/UI.md](storage-inventory/UI.md) | Settings Storage & Cleanup preview, request lifecycle, localization and Astra verification handoff |
| [HOST.md](HOST.md) | `createHost`, the seams, the supervised loops |
| [PROTOCOL.md](PROTOCOL.md) | The protocol package: the 301 methods as zod schemas, the wire rules and the error table, the WebSocket messages and the feed, the case mapping, scopes, the generated OpenAPI and JSON Schema, how to add a method |
| [LOGGING.md](LOGGING.md) | The host log (`<data>/logs/host.log`): the kinds and thresholds, the vitals (loop lag, memory, slow requests), crash handlers, the sidecar console and stderr files, the app's `client.log` reports |
| [COMPILED_BUILD.md](COMPILED_BUILD.md) | The host in one executable (`bun build --compile`): the `modules` and `workerUrl` options, the extractor worker entry, `scripts/BuildSidecar.ts`, the check |
| [COMPILED_DACL_PROBE.md](COMPILED_DACL_PROBE.md) | Opt-in Windows compiled embedded DACL asset probe: in-memory descriptors, Unicode stdin, process bounds and verification limits |
| [BUNDLE_CONTRACT.md](BUNDLE_CONTRACT.md) | The rules for code that runs in the packaged app (executable or script bundle): module map, loader-safe options, the worker registry, child processes, how to prove it in a bundle; the guards |
| [SCRIPT_RUNNER.md](SCRIPT_RUNNER.md) | The script runner (`@agent-harness/script-runner`): the three runtimes and how each is found, `runtime_missing`, the stdin/stdout contract, limits, the environment allow-list, the run states |
| [DICTATION.md](DICTATION.md) | Dictation: the path from the microphone to text through the transcription client, the local binding and the bundled engine, the pinned model, the destination and consent states, remote addresses, errors, platforms, the device gates still open and the live proof |
| [CLIENT_SDK.md](CLIENT_SDK.md) | The TypeScript client: `createClient` (REST and WebSocket) and `createLocalClient(dispatch)` with one `AgentClient` type, typed errors, uploads and downloads, streams that reconnect and resume, the fake dispatch for tests |
| [API_SERVER.md](API_SERVER.md) | The API server app: `createDispatcher(host)`, the `HOST_BINDINGS` table, REST routes from the catalogue, the WebSocket and `turns.follow` resume, auth and scopes at the door, limits, lifecycle (stdin close, `POST /api/v1/harness/shutdown`) |
| [AI_API.md](AI_API.md) | The stateless model API under `/api/v1/ai`: the categories, the table of every kind (path, scope, stream, async, implemented or reserved), async jobs, the `ai:<category>` scopes, the `501 kind_not_implemented` rule, `GET /api/v1/ai/capabilities`, `session_id` and `X-Generation-Id`, pointing an OpenRouter client at it |
| [CLI.md](CLI.md) | The command line (`agha`, `agent-harness`): the commands, connecting by flags, environment, profiles or `--local`, human output and `--json`, exit codes by error class, approvals in the terminal, secrets, completion scripts, the compiled binary and its limit |
| [BRANCHES.md](BRANCHES.md) | The git branches of the folders a session reaches: `sessions.branches.list` and `sessions.branches.switch` (the refusals, the guards), the `session.branch_switched` event, and the `folder_added` and `branch_changed` separators. |
| [CHANGES.md](CHANGES.md) | What each turn did to the session folder: the per-turn snapshot service, the `sessions.turn_changes.*` feed and its scopes, the `turn_changes` watch kind, undo and its conflicts, the Changes pane and turn chip, and the `bash:inside_folder` allow rule for bash (`bash:inside_folder`); what is verified and what is unrun |
| [THEME_TOKENS.md](THEME_TOKENS.md) | Base shadcn theme ownership, semantic colors, extension defaults and actual consumers |
| [EDITOR.md](EDITOR.md) | The editor core (one CodeMirror view in a React component, shaped by a profile), the composer and markdown profiles, the attachment pills (`[Image #N]` tokens), and the experimental CodeMirror message box behind a setting |
| [AI_ICONS.md](AI_ICONS.md) | The lab, provider and model icons: the models.dev and OpenRouter sources, `bun run icons:sync`, the manifest, the lookup rule, the missing list and the licence caveat |
| [APP.md](APP.md) | The desktop app (Tauri v2 shell, React UI on the SDK): the three modes (Tauri sidecar, browser, demo), the source layout and how to add a screen, the sessions and chat screens (approvals are answered inline), untrusted-text rules, the sidecar lifecycle, and what was not run (the Rust shell was not compiled) |
| [SECRETS.md](SECRETS.md) | Secret references (`secret:env:`, `secret:file:`), the `secrets` seam and its providers, the redactor and what it does not catch, config fields that refuse plaintext, `doctor` output, adding a provider |
| [FILES.md](FILES.md) | The file store port and its adapters (local, S3, memory), the attach/list/read/delete services, the blob lifecycle and collector, files in messages, and ingestion of documents into search (text units, vectors, the tools) |
| [SECRETS_STORE.md](SECRETS_STORE.md) | The encrypted secret store (`secret:db:`): tables, AES-256-GCM and wrapped data keys, scope rules, the write-only API, the key rotation runbook |
| [EXTRACTION.md](EXTRACTION.md) | The extractor port, the units, the text, Office and PDF extractors, the limits and safety rules, the PDF spike, how to add an extractor |

## Plugins and storage

| Page | What it covers |
|---|---|
| [CORDIS_PLUGIN_SYSTEM.md](CORDIS_PLUGIN_SYSTEM.md) | The plugin kernel in one read |
| [PLUGINS.md](PLUGINS.md) | The kernel, seams and registries, boot, config, and how to write a plugin |
| [PLUGIN_DATA.md](PLUGIN_DATA.md) | Plugin data: collection manifest, name rules, lifecycle and JSON Schema check (what is built: the pure module in `core`, storage, `ctx.data`, change events, files and the public REST and WebSocket methods `plugin_data.*`; vectors, the table tier and the plugin `data` declaration; reactions and SSE are planned) |
| [PLUGIN_CAPABILITIES.md](PLUGIN_CAPABILITIES.md) | Plugin capabilities: the capability enum and parser, trust tiers, the grant lifecycle and `capability_denied` (what is built: types, parser, tier table, reducer, the registry and `ctx` gates, the host grant service, `plugins.grants.*` and the `plugins.list` fields) |
| [UI_PLUGINS.md](UI_PLUGINS.md) | UI plugins the agent builds and a person approves: folder layout, statuses, the `ui_plugin_read` and `ui_plugin_write` tools, the install gate, safe mode and history |
| [WEBVIEW2_TESTS.md](WEBVIEW2_TESTS.md) | The WebView2 proofs of the UI plugins (composer replacement, draggable pomodoro, right-sidebar file explorer, the loop): prerequisites, build, `bun run test:webview2`, cleanup and STALE rules |
| [SELF_EDIT.md](SELF_EDIT.md) | The agent edits the harness core in its own worktree and proves it in a candidate instance: the candidate, process and log tools, the build id, the protected paths hook, the `core-builder` agent, the skill `agha-edit-core`, the loop, the handover (drain, client rebinding, swap and rollback), the proof bundle, the approval policy and lock, the app bundle (T2) and the desktop updater (T4), calibration of the live tests, and what is not built or still a pending live gate (idempotent consumers, the Rust parts, the live runs) |
| [CODE_REVIEW.md](CODE_REVIEW.md) | Code review: the plugin `code-review` (reviews, files and findings as plugin data), the three state machines, the file gates, line anchoring and dedupe, the tool `review` and its ops, and the public API; the reviewer agent, the review operations and the PR poster are not built |
| [CODE_GRAPH.md](CODE_GRAPH.md) | Code graph: the plugin `code-graph` (per-family `bun:sqlite` WAL + FTS5 store, `--git-common-dir` worktree blob sharing, `surface_sha` early cutoff), the three state machines, and the read-only tool `code_graph` (`explore`, `impact`, `outline`, `status`) |
| [SCRIPT_TOOLS.md](SCRIPT_TOOLS.md) | Script tools: what they are, scopes, the manifest, the run contract with one example per interpreter, runtimes per platform, approval and trust, hot reload and groups, the pair with skills, the shared runner and the honest limits |
| [SETTINGS_TOOLS.md](SETTINGS_TOOLS.md) | `settings_read` and `settings_write`: which settings an agent can change from a chat, what always asks and what is refused |
| [RELOAD.md](RELOAD.md) | Hot reload and sweep on Bun |
| [AUTH.md](AUTH.md) | The `auth` seam: the token format (`agha_<id>_<secret>`), the keyed hash and the pepper, the database, static and launch authenticators, scopes, failure counting and lockout, audit events, the `api_tokens` table and the host methods (`authenticate`, `createApiToken`, `listApiTokens`, `revokeApiToken`) |
| [STORAGE.md](STORAGE.md) | MikroORM over libSQL, SQLite or PostgreSQL: layout, what is pluggable, the conformance scenarios |
| [PROMPT_SNAPSHOTS.md](PROMPT_SNAPSHOTS.md) | Prompt snapshots: the system parts and tool definitions each model call was sent, stored once per digest (`session_prompt_snapshots`, `session_message_context.prompt_digest`), how they are recorded, deleted and kept private |
| [SQLITE.md](SQLITE.md) | How SQLite and libSQL connections may be used |

## Working on the repository

| Page | What it covers |
|---|---|
| [TESTING.md](TESTING.md) | Where the tests are, which are kept and why, adding a test, hunting a flake |
| [GOLDEN.md](GOLDEN.md) | The golden tests that gate a merge: the tiers, how to run them, the lanes, the report, the pending owner gates |
| [STRESS.md](STRESS.md) | `bun run stress`, `stress:ramp`, `stress:soak`, `stress:app` (the full desktop): one isolated mock-model host driven by personas, the run lock, the arguments, the result file, the scenarios R1 to R12, the budgets, the breaking-point search, the report and the `STALE:` lines |
| [LESSONS_LEARNED.md](LESSONS_LEARNED.md) | Faults that came back: the symptom, the cause, the fix and the rule that stops it |
| [FREEZE.md](FREEZE.md) | The turn-boundary freeze: how to read `lease_held` in `host.log` and how to run the freeze probe |
| [REVIEW_GUIDE.md](REVIEW_GUIDE.md) | Review the sessions services, the drain and the tools plugin in a day |
| [RELEASING.md](RELEASING.md) | Tags, what breaks a consumer, the changelog, taking an update, coordinated SDK releases, the compatibility manifest and offline prerequisites |
| [EXPERIMENTAL.md](EXPERIMENTAL.md) | What is experimental, what that promises, how to opt in |

## Documentation or spec?

- **Documentation (here):** describes what exists now and how to use it. If the code changes, the page changes with it.
- **Spec (`specs/`):** a plan, a decision record, an investigation, a dated report, or research. It says what was decided or found and why. When a plan is built, the how-it-works content moves into a page here and the spec's status line says what was built.
