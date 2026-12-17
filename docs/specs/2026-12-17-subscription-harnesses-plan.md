# Subscription harnesses (claude-code, codex, grok, antigravity) and agha as an ACP agent

Status: Plan, 2026-12-17; part 1 steps h1 to h7 and part 2 steps a1 to a5 are built, except the manual editor run (Zed, JetBrains), which stays a pending gate: `packages/acp` (framing, types, fake peer; the ACP method names were checked against the spec, see `docs/ACP.md`), the availability probe, `harnesses.status`, `harnesses.sign_in`, `harnesses.models`, the session `harness` field, the Harness selector, `claude_code` on the person's own login, `codex app-server`, `grok` and `antigravity` over ACP, and `agha acp`. Step h8 is the docs (`docs/HARNESSES.md`, `docs/EXPERIMENTAL.md`, `docs/SUBSCRIPTION_HARNESSES.md`, the changelog) and the policy note in the Settings page; step h0 (the spike with real binaries) and the run in a real editor (step a5) are not done here. Still pending: the live gates with real CLIs and logins (`claude_code` own login, `codex` own login, `grok`, `antigravity`); every harness was built against scripted fake peers and stub executables. Part 1 is steps h0 to h8 (agha drives the vendor CLIs), part 2 is steps a0 to a5 (agha is an ACP agent), written against `dev` at `3f0206d9`. Based on four read-only investigations: t3code, orca, agent harness (this repo) and the vendor integration surfaces. Open facts are marked UNCONFIRMED and have a spike (step h0).

## Goal

A person with a Claude, ChatGPT, SuperGrok or Google AI plan can run a session in agha with the matching coding CLI as the harness. The person signs in with the vendor's own login. agha never reads or stores the vendor token.

Four harness ids: `claude_code`, `codex`, `grok`, `antigravity`.

## What exists today

- A harness runs the loop of one turn (`docs/HARNESSES.md:5`). The port is `IAiHarness` (`packages/agent/src/harness/Port.ts:43`). `AiSignalHarness` (`Port.ts:55`) lets a subclass yield signals, and `drive` turns them into events, records and spend.
- `claude_code` and `codex` (and `pi`) are one `CliHarness` plus a binding in `packages/harnesses/src/bindings/`. They are listed in `CLIS` (`packages/harnesses/src/index.ts:73`). Each has a plugin in `packages/plugin-harnesses/src/`.
- `claude_code` is supported. `codex` is experimental. `grok` and `antigravity` do not exist as harnesses. They exist only as a model family (`xai`) and a skill origin (`SkillOrigin.ts:5-14`).
- The CLI harnesses were built to route the CLI to our own model gateway. The "ambient" route (the CLI uses the person's own settings and login) exists but is the secondary case (`HARNESSES.md`, approvals section).
- `codex` uses `codex exec --json`. It has no resume, no approvals and no text deltas (`HARNESSES.md` known limits).
- The app has no harness chooser (`apps/agent-harness-app`: no `harness_id` control).
- The packaged app bundles only `AgentHarness` and `Router` from `plugin-harnesses` (`apps/agent-harness-api/src/Modules.ts:16-17,84-85`).

## What the other products do

| Topic | t3code | orca | Take for agha |
|---|---|---|---|
| Abstraction | `ProviderDriver` makes a `ProviderInstance` with a `ProviderAdapter`. Routing is by instance id, so two accounts of one driver stay apart. | One declarative config row per agent (detect command, prompt mode, trust preset). Two surfaces: terminal and structured chat. | One adapter port (we have it). A declarative row per harness for detect, login and install. |
| Claude Code | Agent SDK `query()` over stream-json. `canUseTool` for approvals. | Agent SDK over stream-json. Owns flags `--print`, `--output-format`, `--resume`, `--permission-mode`. | Keep `claude -p` stream-json. Own the same flags. |
| Codex | `codex app-server` JSON-RPC. | `codex app-server`, servers pooled per CLI version. | Move `codex` to `app-server`. |
| Grok | Cursor SDK worker (the old ACP adapter was retired). | ACP: `grok agent stdio`. | ACP (`grok agent stdio`). The vendor documents it. |
| Antigravity | ACP: `agy acp`, with version quirk gates. | ACP: `agy acp`, own home with `--gemini-dir`. | ACP (`agy acp`). |
| Auth | Shell out to the vendor login. Never touch tokens. | Same. Per-account config dir (`CLAUDE_CONFIG_DIR`, `GROK_HOME`). | Same. |
| Status | Snapshot probe per instance (`--version`, `auth status`). | Hooks plus OSC fallback. | Probe on demand. No hooks in v1. |
| Tests | Shared adapter contract suite plus fake backends. | Recorded JSONL transcripts plus scripted fake CLIs. | Both. We already use stub executables. |

## Vendor surfaces (as of 2026-12-17)

| Harness | Launch | Protocol | Login | Approvals | Resume | Cancel |
|---|---|---|---|---|---|---|
| `claude_code` | `claude -p --output-format stream-json` | stream-json (we have it) | `claude auth login` | `--permission-prompt-tool` (we have it) | `--resume` with `stateDir` (we have it) | kill tree (we have it) |
| `codex` | `codex app-server` | JSON-RPC, newline-delimited, over stdio, **no `jsonrpc` member** (VERIFIED against codex-cli 0.178.0: docs page, `generate-json-schema`, a run of the real binary) | `codex login` (UNCONFIRMED: account methods) | server requests `item/commandExecution/requestApproval`, `item/fileChange/requestApproval`, `item/permissions/requestApproval` (VERIFIED); answer `{decision}` with accept, acceptForSession, decline (turn continues), cancel (turn interrupted); permissions answer `{permissions, scope}` | `thread/resume` `{threadId}` (VERIFIED) | `turn/interrupt` `{threadId, turnId}` (VERIFIED) |
| `grok` | `grok agent stdio` | ACP | `grok login`, `grok login --device-auth`, or `XAI_API_KEY` | ACP `session/request_permission` (UNCONFIRMED exact calls) | ACP session load (UNCONFIRMED) | ACP `session/cancel` |
| `antigravity` | `agy acp` | ACP | `agy` interactive sign-in once | ACP `session/request_permission` | ACP session load | ACP `session/cancel` |

Sources: developers.openai.com/codex/app-server, docs.grok.com/build/cli/headless-scripting, zed.dev/acp/agent/grok-build, antigravity.google/docs/cli/acp, code.claude.com/docs/en/legal-and-compliance.

## Policy constraints (decide before building)

- **Anthropic.** A third-party app must not offer Claude.ai login or handle subscription credentials. The allowed path: the person signs in to the **unmodified** `claude` binary, and the app runs it. The app must not resell usage. It must not use "Claude Code" or "Anthropic" in the product name. The policy changed several times in 2026. Re-read the page in step h0 and again before release.
- **OpenAI, xAI, Google.** No explicit ban found. A Google forum reply says an unmodified `agy` run as a single-user process is fine, but it is not policy text. UNCONFIRMED for OpenAI and xAI.
- **Rule for all four.** agha spawns the vendor binary the person installed. agha does not patch it, proxy its traffic, store its tokens, or share one login between people.

## Design

### States and events

One lifecycle per harness, read by the app. Derived flags (`canStart`, `canSignIn`) come from the state.

```
HarnessAvailability = missing | outdated | signed_out | ready | unsupported_version
```

| From | Event | To |
|---|---|---|
| (start) | probe: binary not found | `missing` |
| (start) | probe: version below minimum, or above the newest recorded and not allowed | `outdated` or `unsupported_version` |
| (start) | probe: auth status says signed out | `signed_out` |
| (start) | probe: all good | `ready` |
| `signed_out` | login finished and probe ok | `ready` |
| `missing` | install finished and probe ok | next probe state |
| any | stale probe (older than a newer one) | ignored |

A turn keeps the existing `AiTurnEnd` states (`completed`, `exhausted`, `failed`, `canceled`, `suspended`). The ACP session adds one internal state:

```
AcpSession = starting | initialized | authenticated | idle | prompting | closing | closed
```

| From | Event | To |
|---|---|---|
| `starting` | process spawned | `initialized` after `initialize` reply |
| `initialized` | `authenticate` ok | `authenticated` |
| `initialized` | `authenticate` refused | `closed` with `AiErrorCode` for sign-in |
| `authenticated` | `session/new` or load ok | `idle` |
| `idle` | turn start | `prompting` |
| `prompting` | `session/update` | `prompting` (emit signal) |
| `prompting` | permission request | `prompting` (emit approval signal, wait for the answer) |
| `prompting` | stop reason end | `idle` |
| `prompting` | cancel | `idle` after the vendor confirms, else `closing` after a timeout |
| any | process exit | `closed` (turn ends `failed` unless already ended) |

A stale update (a `session/update` after `closed`, or for an older turn) is dropped.

### Parts

1. **Harness descriptor table** (one row per harness, in `packages/harnesses`): id, executable, detect command, version command, minimum and recorded version, login argv, install hint, auth-status argv, docs link. The app and the probe read it. No literal outside the table (ratchet guards).
2. **Probe** (`HarnessProbe`): runs the version and auth-status commands with `windowsHide`, a minimal env and a timeout. Returns `HarnessAvailability`. Result cached with a probe id so a stale result is ignored.
3. **ACP client** (`packages/harnesses/src/acp/`): JSON-RPC over stdio, the `AcpSession` machine, mapping of `session/update` to `AiHarnessSignal`, permission requests to `tool.approval_requested`. A small "dialect" per vendor for quirks (Antigravity version gates, Grok `authenticate` method `cached_token`).
4. **ACP harness**: an `AiSignalHarness` subclass (the non-CLI path in `HARNESSES.md`), with honest `capabilities`. Plugins `plugin-harnesses/src/Grok.ts` and `Antigravity.ts`.
5. **Codex app-server binding**: replace `codex exec --json` by `codex app-server` (initialize, `thread/start` or `resume`, `turn/start`, `turn/interrupt`, approvals as server requests). Generate the protocol types at build time from the installed CLI and record the version. Give `codex` true `approvals: "hold"` and resume.
6. **Claude Code ambient route**: make "use my own login" a first-class route. The CLI keeps its own settings and login. Our approvals still gate our own tools. Add an auth-status probe (`claude auth status`).
7. **Harness choice**: a harness field on the session and on the agent (the router already picks by id and never falls back). UI: a harness selector in the composer and in session settings, a Settings page that lists the four harnesses with `HarnessAvailability`, a Sign in button (runs the login argv in a terminal), and an install hint.
8. **Models**: each harness lists its own models (CLI or ACP discovery), shown in the model picker under the harness. Icons: add `grok` and `antigravity` rows to `AiIcons.ts` (`docs/AI_ICONS.md`).
9. **Packaging**: add the new plugins to `BUNDLED_MODULES` and `config/plugins.desktop.yaml`. Add a bundle check for each (`bundle-safety`).

### Safety rules

- Never pass a token in argv. A key (`XAI_API_KEY`) is passed by env only, from a `secret:` reference, never logged (redactor).
- Ambient env such as `ANTHROPIC_API_KEY` and `OPENAI_API_KEY` is **not** copied into the child env unless the person chose the API-key route. This stops a silent change of account (t3code pitfall).
- A harness that could write does not start without an approver (existing `cli_approval_unavailable`). Defaults are manual, not bypass (orca pitfall).
- `capabilities` must be true. If a vendor has no approval channel, say `none`. Do not use the shared `CLI_CAPABILITIES`.
- Windows: `.cmd` shims need a resolver. Kill the process tree (`taskkill /T /F`). `windowsHide: true`.

## Steps (vertical slices)

Each step ships one visible behaviour with tests and docs. Order matters.

| Step | Behaviour the person sees | Main work | Proof |
|---|---|---|---|
| h0 | Nothing visible. Answers open facts. | Spike with real binaries on this machine: Grok and `agy` ACP (initialize, authenticate, session/new, prompt, permission, cancel, load), Codex app-server login and resume, Claude `auth status`. Record JSONL transcripts as fixtures. Re-read the Anthropic, OpenAI, xAI and Google terms. Report in `docs/specs/reports/`. | Report exists. Decisions below closed or changed. |
| h1 | Settings lists the four harnesses with a state (missing, signed out, ready) | Descriptor table, `HarnessProbe`, availability reducer, `harnesses.status` method, Settings page, icons. | Reducer table test. Probe test with stub executables. |
| h2 | Sign in and install hint from Settings | Login argv in a terminal, re-probe on close, `EventType` for availability change through the bus. | BDD with a stub login. Event coverage guard updated. |
| h3 | A session can pick `claude_code` and use the person's own login | Ambient route first-class, auth-status probe, harness selector in session settings, env filter rule. | BDD with `StubCli`. Live: real `claude` (calibrated). |
| h4 | `grok` turns work | ACP client, `AcpSession` machine, Grok dialect, `Grok` plugin, bundle entry. | Scripted fake ACP agent fixtures. Machine table test. Live with real `grok` if installed (skip when absent). Built: h4 (plugin, stub agent BDD in `tests/bdd/plugins/Harnesses/Grok.feature`, live gate `tests/live/GrokLive.test.ts` pending). |
| h5 | `antigravity` turns work | Antigravity dialect, version gates, `Antigravity` plugin, `--gemini-dir` option decision. | Same as h4 with `agy`. Built: h5 (dialect and version gate, plugin `Antigravity` with no API-key route, stub agent BDD in `tests/bdd/plugins/Harnesses/Antigravity.feature`, live gate `tests/live/AntigravityLive.test.ts` pending). `--gemini-dir` decision: optional row option `geminiDir`, off by default. |
| h6 | `codex` has approvals, resume and streaming text | app-server binding, generated types, version record, truthful capabilities. Mark supported when the live run passes. | Stub app-server in BDD. Live with real `codex`. |
| h7 | Harness chooser in the composer, models per harness | Composer selector, model discovery, picker grouping. | App unit tests. Geometry check (`AGENTS.md`, chrome rules). |
| h8 | Docs and release gate | `docs/HARNESSES.md` rewrite (six harnesses), `docs/EXPERIMENTAL.md`, new page `docs/SUBSCRIPTION_HARNESSES.md`, indexes, golden steps, ToS note in the UI. | `bun run golden` fast and app tiers. `docs:check`, `test:guards`. Built: h8 (the docs above and the changelog; the ToS note in the Settings page was built by the ui-tos subtask). Golden: no new step: `scripts/golden/Steps.ts` already runs guards, `docs:check`, typecheck, unit, bdd and app in the fast tier, so `docs:check` and `test:guards` cover the new page; the live gates for real CLIs stay pending. |

h4 and h5 can run in parallel after h1 and the ACP client skeleton. h6 can run in parallel with h4 and h5.

## Part 2: agha as an ACP agent (`agha acp`)

The other direction. Zed, JetBrains, Orca or another agha start `agha acp` and talk ACP over stdio. agha is the agent. This part is an adapter on the public API. It does not change the core. Method names below were checked against the ACP spec (agentclientprotocol.com) in step a1; `docs/ACP.md` has the full verified table.

### Shape

`agha acp` is a CLI command written against `AgentClient` (`docs/CLIENT_SDK.md`), so it works with `--local` (in process) or `--url` (a server), like every other command (`docs/CLI.md`). The code lives in a new package `packages/acp-agent`. The shared JSON-RPC framing and ACP message types live in `packages/acp` and serve both parts of this plan (the client in step h4 and h5, the agent here).

### Mapping

| ACP | agha |
|---|---|
| `initialize` | `meta.info`; advertise only true capabilities |
| `authenticate` | the token or profile the CLI already resolves; answer only an auth method of type `agent` (the `initialize` result lists them) |
| `session/new` | `sessions.create`; `project` and `workspace` from the client's `cwd` and MCP servers |
| `session/load` | `sessions.get`, then every page of `sessions.transcript`, replayed as `session/update` before the answer `{ modes }` (a4 built; the spec check is in docs/ACP.md) |
| `session/prompt` | `turns.start`, then `turns.follow` until the turn ends |
| `session/update` (a notification the agent sends) | feed events (`model.delta`, `tool.*`, plan) mapped to the kinds `agent_message_chunk`, `agent_thought_chunk`, `tool_call`, `tool_call_update`, `plan` |
| `session/request_permission` (a request the agent sends to the client) | `approvals.watch` and `approvals.answer`; options use kinds `allow_once`, `allow_always`, `reject_once`, `reject_always` |
| `session/cancel` (a notification, no reply; the open `session/prompt` answers with stop reason `cancelled`) | `turns.cancel` |
| `session/set_mode` (`sessionId`, `modeId`; modes are advertised in the `session/new` result, changes back arrive as `current_mode_update`) | permission modes `manual`, `auto`, `bypass_permissions`, `autonomous`, read and written as `agent.permissions.mode` of the session settings |
| available commands (no method: the `available_commands_update` session update) | `commands.*` and `skills.list` (`/skill:`, `/cmd:`) |

### State machine

```
AcpAgentSession = idle | prompting | waiting_permission | canceling | closed
```

| From | Event | To |
|---|---|---|
| `idle` | `session/prompt` | `prompting` (call `turns.start`) |
| `prompting` | feed event | `prompting` (send `session/update`) |
| `prompting` | approval requested | `waiting_permission` (send `session/request_permission`) |
| `waiting_permission` | client answer | `prompting` (call `approvals.answer`) |
| `prompting` or `waiting_permission` | `session/cancel` | `canceling` (call `turns.cancel`) |
| `canceling` | turn ends `canceled` | `idle` (answer the prompt with stop reason cancelled) |
| `prompting` | turn ends | `idle` (answer with the stop reason from `AiTurnEnd`) |
| `idle` | `session/prompt` while another is open | refused with an error |
| any | stdin closed | `closed` (cancel an open turn) |

Stale events are dropped: a feed line of an older turn, an answer to a request that was already answered or canceled, and any message after `closed`. The `AiTurnEnd` to ACP stop reason table is one pure function with a test table.

### Decisions in this part

- **Client files and terminals** (`fs/read_text_file`, `fs/write_text_file`, `terminal/*`; the client offers them in `initialize`). v1 does not use the ACP client-side file and terminal methods. The agent uses its own tools on the `cwd`. Later, route `file_read`, `file_write` and `bash` through the client when it offers them (this gives unsaved editor buffers).
- **Client MCP servers.** Mount the servers from `session/new` through `plugin-mcp` for that session only, and remove them when the session closes.
- **Sub-agents.** A delegated child session is shown as nested tool-call updates of the parent. It is not a second ACP session.
- **Auth.** `agha acp --local` runs as the local user. With `--url`, the token comes from the profile. No token is sent in argv.
- **No loop through ourselves.** If the harness `agha` of part 1 starts `agha acp`, the inner agha must not start the outer one again. Pass a depth counter in the env and refuse above 2.

### Steps

| Step | Behaviour | Main work | Proof |
|---|---|---|---|
| a0 | Nothing visible. Closes open facts. | Read the ACP spec and schema. Decide: official TypeScript SDK or our own framing (the plan assumes our own, about 600 lines, no new dependency). Record transcripts of Zed or a scripted client against `grok agent stdio` as fixtures. Report in `docs/specs/reports/`. | Report exists. Method table above corrected. Note: the method table was checked in a1 against the spec (names were right; the corrections are marked in the table). The a0 report, the SDK decision (own framing) and the vendor fixtures are still open. |
| a1 | Nothing visible. A shared base. | `packages/acp`: JSON-RPC framing over stdio, ACP types, a scripted fake peer for tests. Used by h4 and h5 as well. If h4 started first, move its client code here. | Framing tests (split frames, bad JSON, id reuse). Built: `packages/acp` (`AcpConnection`, constants, types, `ScriptedAcpPeer`, `replayJsonl`), tests in `tests/acp`, page `docs/ACP.md`. Own framing, no dependency. |
| a2 | Nothing visible. The core of the adapter. | `packages/acp-agent`: feed event to ACP update translator (pure), `AiTurnEnd` to stop reason, `AcpAgentSession` machine. Wire strings in one constants file. | Table tests for translator, stop reasons and the machine, including stale events and cancel races. Built: package `@agent-harness/acp-agent` (`packages/acp-agent`: `Constants`, `StopReason`, `Translate`, `Session`), tests in `tests/acp-agent`, section "Adapter core" in `docs/ACP.md`. No plan mapping: agha has no todo or plan event. |
| a3 | `agha acp` runs a prompt and streams text, tools and approvals | CLI command, `initialize`, `authenticate`, `session/new`, `session/prompt`, `session/cancel`, permission round trip, `--local` and `--url`. | BDD with the fake peer and a scripted model (`fake:scripted`). Guard: CLI imports stay as in `tests/cli/Guards.test.ts`. |
| a4 | Load old sessions, modes, commands, MCP servers | `session/load` replay, `session/set_mode`, available commands, client MCP servers per session, depth guard. | BDD for each. Replay equals the stored transcript. Built: a4 (client MCP servers are attached per session, the depth variable is `AGENT_HARNESS_ACP_DEPTH`, set +1 for ACP children). |
| a5 | Works in a real editor. Docs. | Try with Zed (and JetBrains if available), write `docs/ACP.md` and add it to `docs/README.md`, CLI docs, bundle check if the desktop app exposes it, golden step. Loop test: part 1 `antigravity` or `grok` harness is not needed; test agha client against `agha acp`. | `bun run golden` fast tier. Manual editor run recorded in a report. Built: `docs/ACP.md` finished (how it works, mapping table, editor guide for Zed and JetBrains, troubleshooting), loop test `tests/acp-loop`, bundle check `tests/cli/AcpBundle.test.ts` (the desktop app does not expose `agha acp`), golden path-map rule. Manual editor run pending (no report written). |

a2 can start after a0. a3 needs a1 and a2. a4 and a5 follow a3. Part 2 does not depend on part 1 except for the shared `packages/acp` (a1), so the two parts can run in parallel with one person owning a1.

## Tests

- Unit tables: availability reducer, `AcpSession` machine, signal mapping per vendor.
- Replay: recorded JSONL transcripts into the ACP client and the Codex binding (orca idea).
- Shared contract suite: every harness plugin runs the same scenarios against a stub or fake (t3code idea): text, tool call, approval allow and deny, cancel, resume, crash.
- Live scenarios skip when the binary is absent and need a person's login. They do not run in the fast tier.
- Guards: wire strings go in the shared constants. `BundleGuards` for spawn rules. No new dependency if possible (ACP client is hand-written, about 600 lines). If an ACP library is used, record it in `dependencies-recorded.json`.
- Evidence gate: no agent-visible text changes. If a harness adds a note or tool text, write a benchmark report first.

## Risks

- Vendor protocols change. Pin and record versions. Refuse unrecorded versions with a clear message, as `CliHarness` does now.
- Policy risk for Claude Code. The unmodified-binary rule is the only safe path. A policy change can remove the feature. Keep the harness behind a setting.
- ACP approvals and resume are UNCONFIRMED for Grok. If `agy` or `grok` has no usable approval channel, the harness reports `none` and runs only read-only or with a person who accepts the risk.
- `read_only` shell profile is not enforced in CLI hosts today (`docs/AGENTS.md`). Say so in the UI for the new harnesses.
- Antigravity login and trust are complex (several credential modes, trust keyed on the exact path in orca). Start with the one cached Google sign-in mode.
- Size. t3code adapters grew to 11k and 18k lines. Keep vendor code in small dialect files and share the ACP client.

## Decisions to confirm

1. **Surface for Grok and Antigravity:** ACP (recommended) or a terminal-only fallback like orca's PTY mode? ACP gives structured events and approvals.
2. **Codex:** move to `app-server` (recommended) or keep `exec --json` and mark it limited?
3. **Terminal fallback:** build a PTY surface for each CLI in a later phase? (Out of scope here.)
4. **Claude Code route:** ambient login only (recommended for policy), or also keep the gateway route for own models?
5. **Accounts:** one login per harness in v1 (recommended), or several accounts per harness as t3code and orca do?
6. **Ship order:** is `claude_code`, `grok`, `antigravity`, `codex` right, or should `codex` come before the ACP harnesses?
7. **Part 2 scope:** ship `agha acp` without the ACP client-side file and terminal methods in v1 (recommended)?
8. **ACP library:** write our own framing in `packages/acp` (recommended, no dependency) or use the official TypeScript SDK?
9. **Order of the two parts:** start with part 2 (smaller, no vendor risk) or part 1 (what people asked for)?

## Step h6 notes: what was built and verified (2026-12-17)

- Code: `packages/harnesses/src/codex/` (`Protocol.ts` the verified wire table and `as const` names, `Turn.ts` the one reducer with its transition table, `Reader.ts` notification to `AiCliEvent`, `Approvals.ts` request and reply mapping, `Binding.ts` argv, route, gateway endpoint and MCP channel, `AppServerHarness.ts` `CodexAppServerHarness extends CliHarness`). The exec binding is deleted.
- Verified against **codex-cli 0.178.0** (`RECORDED_AGAINST` is `codex-cli 0.178.`; the plan's old 0.161 was not checked for app-server). Three sources: the app-server docs page (learn.chatgpt.com/docs/app-server), `codex app-server generate-json-schema`, and a run of the real binary against a scripted local gateway with no login (`tests/agent/CodexMcpTools.test.ts`, and a text turn through `CodexAppServerHarness`). The plan's table was right on method names. Corrections: frames carry no `jsonrpc` member; `approvalPolicy` has no `on-failure` any more; `fileChange.kind` is an object `{type}`; the server also sends `item/tool/call`, `item/tool/requestUserInput`, `mcpServer/elicitation/request` and the legacy `applyPatchApproval` / `execCommandApproval` (not handled: answered "method not found").
- `packages/acp` got an additive `omitJsonRpcHeader` connection option (send without the member, read frames without it; a wrong version is still refused).
- Decisions: the harness is a `CliHarness` subclass (route, gateway, version check, MCP endpoint, host, normaliser shared); it overrides `pump` (the process conversation) and `builtinsFor` (with an approver, `shell` and `apply_patch` are built-ins that ask, so a call waits for the person). The ambient route's environment is `RUNTIME` plus `CODEX_HOME`: no `OPENAI_API_KEY`, no `ANTHROPIC_API_KEY`. The host's verdict has no "for the session" flag, so a yes is always `accept`, never `acceptForSession`.
- Still pending (live gate): a turn on a person's own `codex login`, and a real approval request (needs a login that can run a model).
