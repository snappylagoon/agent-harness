# ACP (Agent Client Protocol)

Status: draft. Written in plan step a1 and finished in plan step a5 (`docs/specs/2026-12-17-subscription-harnesses-plan.md`). The shared base, the Grok and Antigravity clients, the adapter core and the host of `agha acp` are built. Facts below were checked against agentclientprotocol.com on 2026-12-17.

## What ACP is

ACP is a JSON-RPC 2.0 protocol between a client (an editor such as Zed or JetBrains) and an agent (a coding tool). The agent runs as a child process of the client. The two sides talk over the standard input and output of that process.

agha uses ACP in two directions:

- **agha as client.** The harnesses `grok` and `antigravity` speak ACP. Both are built (plan steps h4 and h5, below).
- **agha as agent.** `agha acp` (plan steps a2 to a5) lets an editor drive agha. The core, the host and the command are built.

Both directions share `packages/acp`. That package is built.

## Transport

- Only stdio is defined. Each message is one JSON object on one line. A message must not contain a raw newline.
- The agent may write log text to stderr. The client may capture it, forward it or ignore it.
- A remote transport (Streamable HTTP) is in a draft proposal. It is not used here.
- agha uses its own framing. `packages/acp` has no external dependency.

## Wire format

ACP fields are camelCase on the wire (`sessionId`, `stopReason`, `toolCallId`). Method names, update kinds and enum values are snake_case or lowercase with a slash. This is a third-party wire format. It is an exception to the snake_case wire rule, like the OpenRouter-shaped objects. TypeScript types in `packages/acp` keep the wire spelling.

`protocolVersion` is an integer (0 to 65535). The version agha speaks is 1 (`ACP_PROTOCOL_VERSION`).

## Method table

All strings are in `packages/acp/src/Methods.ts`. Import them. Do not write the literal.

### Agent methods (the client sends a request)

| Method | Use | Needs capability |
|---|---|---|
| `initialize` | Version and capability exchange | none |
| `authenticate` | Complete an auth method the agent listed | none |
| `session/new` | Create a session (`cwd`, `mcpServers`) | none |
| `session/prompt` | Run one turn. The response carries the stop reason | none |
| `session/load` | Load a stored session. The agent replays it as `session/update` | `loadSession` |
| `session/set_mode` | Set the mode (`sessionId`, `modeId`) | modes in `session/new` result |
| `session/set_config_option` | Set a config option | config options |
| `session/resume`, `session/list`, `session/close`, `session/delete`, `session/options`, `session/set_title` | Optional session management | `sessionCapabilities.*` |
| `auth/status`, `logout` | Optional auth management | `auth.status`, `auth.logout` |

### Agent notifications (the client sends)

| Method | Use |
|---|---|
| `session/cancel` | Cancel the open turn. It is a notification, not a request. The agent answers the open `session/prompt` with stop reason `cancelled`. The client answers any open permission request with outcome `cancelled`. |

### Client methods (the agent sends a request)

| Method | Use | Needs capability |
|---|---|---|
| `session/request_permission` | Ask the person to allow a tool call | none |
| `fs/read_text_file`, `fs/write_text_file` | Read or write a file through the editor | `fs.readTextFile`, `fs.writeTextFile` |
| `terminal/create`, `terminal/output`, `terminal/wait_for_exit`, `terminal/kill`, `terminal/release` | Run a command through the editor | `terminal` |
| `elicitation/create` | Ask the person for form or URL input | `elicitation` |

### Client notifications (the agent sends)

| Method | Use |
|---|---|
| `session/update` | Progress of a turn. The `sessionUpdate` field names the kind. |
| `elicitation/complete`, `auth/status_update` | Optional |

### Both sides

| Method | Use |
|---|---|
| `$/cancel_request` | Cancel a pending request by `requestId`. The receiver answers the original request with error -32800. |

### `session/update` kinds

`user_message_chunk`, `agent_message_chunk`, `agent_thought_chunk`, `tool_call`, `tool_call_update`, `plan`, `available_commands_update`, `current_mode_update`, `config_option_update`, `session_info_update`, `usage_update`. Newer kinds exist (`plan_update`, `plan_removed`, `notice`, `compaction_update`, `compaction_summary_chunk`, `subagent_update`, `session_message`, `session_message_chunk`). They need a client capability. `packages/acp` does not model them yet. A peer must ignore a kind it does not know.

There is no method for slash commands. They arrive as `available_commands_update`.

### Other enums

| Enum | Values |
|---|---|
| Stop reason | `end_turn`, `max_tokens`, `max_turn_requests`, `refusal`, `cancelled` |
| Permission option kind | `allow_once`, `allow_always`, `reject_once`, `reject_always` |
| Permission outcome | `selected` (with `optionId`), `cancelled` |
| Tool kind | `read`, `edit`, `delete`, `move`, `search`, `execute`, `think`, `fetch`, `switch_mode`, `other` |
| Tool call status | `pending`, `in_progress`, `completed`, `failed` |
| Tool call content | `content`, `diff` (`path`, `oldText`, `newText`), `terminal` (`terminalId`), `session` (`sessionId`, for a sub-agent) |
| Plan entry | `content`, `priority` (`high`, `medium`, `low`), `status` (`pending`, `in_progress`, `completed`) |
| Error codes | -32000 auth required, -32002 not found, -32602 invalid params, -32800 request cancelled |

### Capabilities in `initialize`

- Client: `fs.readTextFile`, `fs.writeTextFile`, `terminal`, `auth.terminal`, `elicitation`, `plan`, `session`, `subagents`. All default to false.
- Agent: `loadSession`, `promptCapabilities` (`image`, `audio`, `embeddedContext`), `mcpCapabilities` (`http`, `sse`), `sessionCapabilities`, `auth` (`logout`, `status`).
- Auth methods: type `agent` (call `authenticate`) or `terminal` (the client runs the agent program interactively; never pass it to `authenticate`).

## What `packages/acp` implements

Import `@agent-harness/acp`. The package has no other dependency.

- `Methods.ts`: the constants above as `as const` objects.
- `Types.ts`: the request, result and update types, and `parseAcpSessionUpdate`.
- `jsonrpc/`: the message types, `NdjsonFramer` (split frames, bad JSON and bad frames become typed events), `AcpDuplex` transports (in-memory pipe pair, Bun child, Node streams), and `AcpConnection` (requests, notifications, handlers, cancel, close).
- `testing/` (import `@agent-harness/acp/testing`): `ScriptedAcpPeer` and `replayJsonl`.

## Test with the fake peer

`ScriptedAcpPeer` plays one side from a script. It plays the agent for the harness client. It plays the client (an editor) for `agha acp`. The steps are `expect`, `reply`, `notify`, `request`, `delay` and `close`, built with `step`. `expect` matches params partially. A message that does not match is an error that `peer.done()` reports.

Agent role, to test a client:

```ts
const { peer, connection } = connectScriptedAcpPeer({
  role: AcpPeerRole.Agent,
  script: [
    step.expect(AcpAgentMethod.Initialize, { protocolVersion: ACP_PROTOCOL_VERSION }, { reply: { protocolVersion: 1, agentCapabilities: {} } }),
    step.expect(AcpAgentMethod.SessionNew, undefined, { reply: { sessionId: "s1" } }),
  ],
});
// drive `connection` as the client, then:
await peer.done();
```

Client role, to test an agent: use `role: AcpPeerRole.Client` and `step.request(AcpClientMethod.SessionRequestPermission, ...)` to ask a permission question.

`replayJsonl(lines, role)` turns a recorded transcript into steps. A line is either a tagged record (`{"direction":"in","message":{...}}`, direction seen from the scripted peer) or a raw JSON-RPC frame (the direction follows from the method and the role). Blank lines and lines that start with `#` are skipped. Only the method is matched, unless `matchParams` is true.

## Adapter core: packages/acp-agent

`packages/acp-agent` (plan step a2) is the pure core of `agha acp`: no I/O. The host (step a3, next section) wires it to the connection, `turns.follow` and `approvals.watch`. Tests: `tests/acp-agent/`.

- `Constants.ts`: the agha-side mapping strings (mode ids = the agha permission modes `manual`, `auto`, `bypass_permissions`, `autonomous`; the four permission options and what each means for `approvals.answer` `approved` and `duration`; the agha tool name to ACP tool kind table). ACP wire strings come from `packages/acp`.
- `StopReason.ts`: `stopReasonOf(AiTurnEnd)`.
- `Translate.ts`: `translateFeedEvent(event, ctx)`, pure; returns the updates and the next context (which tool call ids were announced).
- `Session.ts`: `reduceSession(state, event)`, one reducer returning `{ state, effects }`.

### Turn end to stop reason

| `AiTurnEnd` | Result |
|---|---|
| `completed` | stop `end_turn` |
| `canceled` | stop `cancelled` |
| `exhausted` by `tokens` | stop `max_tokens` |
| `exhausted` by `steps`, `cost` or `seconds` | stop `max_turn_requests` (ACP has no cost or time reason) |
| `failed` with a `content_filter` error | stop `refusal` |
| `failed`, any other error | error: the prompt is answered with a JSON-RPC error |
| `suspended` | not an end: the prompt stays open |

### Feed event to session update

| Feed event | Update |
|---|---|
| `model.delta` text | `agent_message_chunk` |
| `model.delta` reasoning | `agent_thought_chunk` |
| `tool.calls_requested`, `tool.approval_requested` | `tool_call` (`pending`) for each call not announced yet |
| `tool.started` | `tool_call` (`in_progress`) if not announced, else `tool_call_update` |
| `tool.result` | `tool_call` first if not announced, then `tool_call_update` (`completed` or `failed`) with the output text |
| every other kind | none |

There is no `plan` mapping: agha has no todo or plan tool or event yet.

### Session machine

States: `idle`, `prompting`, `waiting_permission`, `canceling`, `closed` (a discriminated union on `phase`; the turn id and request ids live in the state that needs them).

| From | Event | To | Effects |
|---|---|---|---|
| idle | prompt | prompting | start turn |
| prompting, waiting_permission, canceling | prompt | same | refuse the new prompt with an error |
| prompting | feed event | prompting | send updates |
| prompting | approval requested | waiting_permission | request permission |
| waiting_permission | client answer | prompting | answer approval |
| prompting, waiting_permission | cancel | canceling | cancel turn (and cancel the open permission request) |
| prompting, waiting_permission | turn ends | idle | answer prompt with the stop reason |
| canceling | turn ends (any status) | idle | answer prompt `cancelled` |
| any but closed | stdin closed | closed | cancel an open turn |

Stale events are dropped (no effect, same state): events of another turn than the current one, an answer to an ask that is not the pending one or was already answered, `session/cancel` in idle (it is a notification, so no error), feed, approval and answer events while canceling, and every event after `closed`. A turn that completes just as the cancel arrives is answered `cancelled`. A `suspended` end never closes the prompt.

## The client side: Grok and Antigravity

Code: `packages/harnesses/src/acp/`; the plugins are `plugin-harnesses/Grok` and `plugin-harnesses/Antigravity` (docs/HARNESSES.md, "The grok harness" and "The antigravity harness"). Both share `AcpClient`; a dialect holds what differs. `AcpClient` starts `grok agent stdio`
(`windowsHide`, allow-list environment, bounded stderr, tree kill) and runs one session through the reducer `reduceAcpSession`.

| From | Event | To |
|---|---|---|
| starting | initialize answered | initialized |
| initialized | authenticate accepted | authenticated |
| initialized | authenticate refused | closed (`auth_required`, process killed) |
| authenticated | session/new (or session/load) answered | idle |
| idle | prompt sent | prompting |
| prompting | cancel requested (the `session/cancel` notification) | prompting, cancel requested |
| prompting | stop reason, or cancel confirmed | idle |
| prompting | no cancel confirmation in time | closing (process killed) |
| any live phase | process exit | closed (a turn in flight is lost) |

The full table, with effects, is the header of `packages/harnesses/src/acp/AcpSession.ts`; `tests/harnesses/AcpSession.test.ts` holds it as a test.

`GROK_DIALECT` holds what is Grok's: the arguments (`agent stdio`), the auth method `cached_token`, the key variable `XAI_API_KEY`
and the environment allow list. `initialize` advertises protocol 1 and no file or terminal capability (agha v1 does not use ACP
client file or terminal methods). Corrections to the plan's method table, from the real spec: `session/cancel` is a notification, not a
request; `authenticate` exists and takes a method id from the `initialize` result; commands arrive as `available_commands_update`.
UNCONFIRMED until the live gate (`tests/live/GrokLive.test.ts`): that the real Grok offers `cached_token` and asks permission before a write.

`ANTIGRAVITY_DIALECT` (`AntigravityDialect.ts`) holds what is Antigravity's. Checked 2026-12-17 against antigravity.google/docs/cli/acp:
`agy acp [flags]` starts the agent (JSON-RPC on stdin and stdout), and sign-in is the person's own cached Google sign-in, so there is no API-key
route and the dialect calls no `authenticate` (`authenticateMethodId` is `null`). `--gemini-dir <path>` is an optional row option, off by default.
`versionGate` reads `agentInfo.version` from `initialize` and refuses one below the minimum; quirk gates are a table keyed by version (empty).
UNCONFIRMED until the live gate (`tests/live/AntigravityLive.test.ts`): the `authMethods` ids, how a write is asked (`session/request_permission` is the
ACP standard), `loadSession` support, what `--gemini-dir` does, any version quirk. The IDE ACP guide answered 404 when fetched.

## Agent side: the host (plan step a3)

`packages/acp-agent/src/Host.ts` is the runtime of `agha acp`: `runAcpAgent(options)` returns the exit code and never rejects. It owns one `AcpConnection` and, for each ACP session, one `reduceSession` state. The host only turns inputs into `SessionEvent`s and runs the `SessionEffect`s. It decides no transition. The CLI command (`apps/agent-harness-cli`, same step) builds the options: the `AgentClient` (`--local` or `--url`), a duplex over stdin and stdout, the process `cwd` and `env`, an abort signal and a `note` that writes to standard error. Standard output carries frames only. The package has no node import: the stdio duplex is the command's job.

### Method mapping in use

| ACP | agha call |
|---|---|
| `initialize` | `meta.info` for the version (the option `version` when it fails). Answers protocol version 1 |
| `authenticate` | no agha call: the connection is already resolved. Only the listed method id `agha_profile` (type `agent`) is accepted; any other id is an invalid params error |
| `session/new` | `projects.add({ path: cwd })`, then `sessions.create({ sessionType: "chat", project })`. The ACP session id is the agha session id |
| `session/load` | `sessions.get`, `sessions.transcript` (all pages), `sessions.settings.get`; see "Load, modes and commands" |
| `session/set_mode` | `sessions.settings.update` (merge of `agent.permissions.mode`) |
| available commands (after `session/new` and `session/load`) | `commands.list`, `skills.list` |
| `session/prompt` | `turns.start`, then `turns.follow`. A feed that ends with no `turn.ended` is settled with `turns.get`; a turn that still waits is followed again from the last cursor |
| `session/update` (sent) | `translateFeedEvent` of each feed event, in feed order |
| `session/cancel` | `turns.cancel` (kept if it arrives before `turns.start` answered) |
| `session/request_permission` (sent) | see below |
| stream closed, abort signal | the `StdinClosed` event for every session: `turns.cancel` of each open turn, then exit code 0 |

### Which call answers a permission

There are two kinds of ask (docs/specs/PROTOCOL_CATALOGUE.md, section on approvals).

- A turn's own ask is the feed event `tool.approval_requested` (`askId`). The answer is `turns.answer({ sessionId, turnId, askId, approved, duration })`. `approvals.answer` does not serve it: the ask is not a stored row.
- A sub-agent's ask is a stored row at the root session. The host opens `approvals.watch({ sessionId })` for the open turn and takes the `raised` items that carry an `approval`. The answer is `approvals.answer({ sessionId, askId, raisedSessionId, approved, duration })`. The `turn` form of a watch item is skipped (the feed already has it).

The client gets the four options of `PERMISSION_OPTIONS`. The outcome maps with `permissionAnswerOf`: `allow_once` is approved once, `allow_always` approved for the session, `reject_once` and `reject_always` are refusals; a cancelled outcome is a refusal, once. One ask waits at a time: a second one is held until the first is answered. A question (`ask.requested`) cannot be shown through ACP in v1: the turn waits until the client cancels it.

### Capabilities and decisions

- `initialize` advertises `loadSession` (a4; see "Load, modes and commands"), no image, audio or embedded context in prompts (text, text resources and links are read), MCP over stdio and http but not sse (see "Client MCP servers and the depth guard"). The prompt text is the text blocks, the text of embedded resources and the URIs of links, one per line.
- v1 does not call the client's `fs/*` or `terminal/*` methods. agha uses its own tools on the `cwd`.
- Client MCP servers in `session/new` and `session/load` are attached to the session (a4; see "Client MCP servers and the depth guard").
- The project of a session is the one `projects.add` makes for the request `cwd` (the same folder gives the same project). No workspace is derived in v1: the session works in the project root. When `projects.add` fails, the session is made with no project and the host logs why.
- A second `session/prompt` while one is open is answered with an invalid request error (`a prompt is already open in this session`); the first goes on.
- A `turns.start` that fails, or that queues the message behind a turn in flight, answers the prompt with a JSON-RPC error. It goes through the reducer as a synthetic turn (`START_FAILED_TURN`) that starts and fails at once.
- An error of the client SDK is a JSON-RPC internal error with the `AgentError` message (and `data.code`). A handler never crashes the host.
- Depth guard: the environment variable `AGENT_HARNESS_ACP_DEPTH` (`ACP_DEPTH_ENV`, defined in `packages/acp`) counts the `agha acp` processes above this one. Above 2 (`ACP_MAX_DEPTH`) the host refuses to start: it logs a note and returns exit code 1. The host sets nothing in the environment: the process that starts a child `agha acp` adds 1.
- `$/cancel_request` on an open `session/prompt` acts like `session/cancel`.

Tests: `tests/acp-agent/Host.test.ts` (a plain `AcpConnection` plays the editor, `createFakeLocal` plays the server).

### Load, modes and commands (plan step a4)

**a4 spec check** (agentclientprotocol.com, session-setup, session-modes and slash-commands pages). `session/load` takes `sessionId`, `cwd` and `mcpServers`, and a client may call it only when `agentCapabilities.loadSession` is true. The agent MUST replay the whole conversation as `session/update` notifications before it answers; the result is `{}` and may carry the initial mode state. The page shows `user_message_chunk` and `agent_message_chunk`; the tool and thought kinds are the same updates as live delivery. Live-only notices are not replayed. `SessionModeState` is `{ currentModeId, availableModes: [{ id, name, description? }] }` in the setup result. `session/set_mode` takes `sessionId` and `modeId` (one of the listed ids); the result is empty and the agent may send `current_mode_update { currentModeId }`. `available_commands_update` carries `availableCommands: [{ name, description, input?: { hint } }]`. The `name` has no slash: a command runs as ordinary prompt text that starts with `/`. The plan table matched all of this; it only lacked the settings key and the paging, now in the plan and here.

**`session/load`.** The host checks `sessionId` and `cwd` (invalid params when missing), calls `sessions.get` (`session_not_found` is invalid params), reads every page of `sessions.transcript` (limit 200, following `next_cursor` until it is null) and reads the mode. It then sends the updates of `transcriptToUpdates` (`Replay.ts`, pure) in order, and answers `{ modes }`. So the replay always finishes before the answer, and a loaded session needs no new phase: it is `idle` and takes `session/prompt` at once. The replay reuses `translateFeedEvent` through synthetic feed events, so a replayed turn and a live one give the same updates (the tool kind mapping is the same). It shows the person's text (a skill body or a command expansion, which only the model reads, is left out; the typed `command_line` is shown), assistant text, reasoning, and each tool call with its result (`completed`, or `failed` for an error result or a stored state other than `succeeded`). A call with no result message that was denied, canceled or failed is closed as `failed`. A system message and the turn separators are not shown. A load for a session already live replays again and keeps the live entry. A load while that session has an open prompt (any phase but `idle`, also one that opened while the pages were read) is refused with an invalid request error: the replay would mix with the live updates. This is a guarded check in the host, not a reducer event, because it changes no state.

**Modes.** The modes are the agha permission modes, one to one: `manual`, `auto`, `bypass_permissions`, `autonomous` (`AcpModeId`, names and descriptions in `Constants.ts`). `session/new` and `session/load` answer `modes` with the current one, read from `sessions.settings.get` (`settings.effective.agent.permissions.mode`; the older `autonomous: true` reads as `autonomous`; unset or a failed read is `manual`, with a note). `session/set_mode` with an unknown id is invalid params; otherwise the host calls `sessions.settings.update` with `config: { agent: { permissions: { mode } } }` (merged over the session's own layer), answers `{}` and then sends `current_mode_update`. The new mode applies from the next turn: the open turn keeps the one it started with. A write the server refuses (for example `session_settings_forbidden`, a mode wider than the session type allows to a caller that is not an operator) is a JSON-RPC error and no update is sent.

**Commands.** After the `session/new` and `session/load` answers are written, the host sends one `available_commands_update` built by `commandsToAvailable` from `commands.list` and `skills.list` (scope any, for the session): the names are `cmd:<name>` and `skill:<name>` (the editor adds the slash), with the description and, when the command has arguments or a hint, an input hint (`<a> <b>`). A disabled or not allowed command is left out. A failing list is a note on standard error and an empty part of the list, never a failed `session/new`. A prompt that starts with a slash is sent to `turns.start` as plain text: the agha composer resolves `/cmd:` and `/skill:` itself.

Tests: `tests/acp-agent/Replay.test.ts` (tables for the transcript, commands and modes), `tests/acp-agent/Host.test.ts` (load, modes and commands over the fake client) and the scenarios of `tests/bdd/features/fake/acp_agent.feature`.

## Starting it from an editor

`agha acp` ([CLI.md](CLI.md)) is the command an editor starts as a child process. It reads frames on standard input and writes frames, and nothing else, on standard output. Notes go to standard error. Closing standard input ends it with exit 0.

- In process: `agha --local --plugins config/plugins.yaml acp`.
- Against a server: `agha --url http://127.0.0.1:8787 acp`. Give the token through the environment (`AGENT_HARNESS_TOKEN`) or a profile (`--profile`, `--token-file`). Never put it in the argument list: other processes can read it.

A Zed settings snippet (`agent_servers`):

```json
{
  "agent_servers": {
    "agha": { "command": "agha", "args": ["--local", "--plugins", "config/plugins.yaml", "acp"], "env": {} }
  }
}
```

Tests: `tests/cli/Acp.test.ts` (the command over a fake client, a scripted editor on the streams) and `tests/bdd/features/fake/acp_agent.feature`.

## Not built yet

- The ACP client for `antigravity` (plan step h5).
- The harness side (a5). The adapter core, the host, load, modes, commands, client MCP servers and the depth guard exist (above).
- The client-side file and terminal methods. v1 of `agha acp` does not use them.
- The newer update kinds in the list above.
- Live checks against real vendor CLIs and a real editor.

## See also

- [Plan: subscription harnesses and agha as an ACP agent](specs/2026-12-17-subscription-harnesses-plan.md)
- [HARNESSES.md](HARNESSES.md)

### Client MCP servers and the depth guard (plan step a4)

Built: a4. The editor's `mcpServers` in `session/new` and `session/load` are mounted for that one session.

- **What is mounted.** `mcpServersToAttach` (`packages/acp-agent/src/McpServers.ts`) turns the list into the params of `mcp.session_servers.attach` (scope `sessions:write`; see "Session servers" in [MCP.md](MCP.md)). A stdio server (no `type`, or `stdio`) keeps its command and args, and its `env` list becomes a name-to-value record. An http server keeps its url, and its `headers` list becomes a record. The host calls attach once per session, after `sessions.create` or after the replay of `session/load`, and only when the list holds a supported server.
- **sse is not supported.** `initialize` answers `mcpCapabilities: { http: true, sse: false }`. An sse server is skipped, with a note on standard error that names it. A server with no name, command or url is skipped the same way.
- **Failure is a note.** A failed attach, or a server that does not connect, is a line on standard error. `session/new` and `session/load` still answer. The notes carry the server id, the transport and the status, never an env or header value.
- **When they are removed.** A second `session/load` of the same session first calls `mcp.session_servers.detach`, then attaches the new list. When standard input closes, or the signal aborts, the host calls detach for every session that attached, and waits for it before it exits. The server also removes them when the session is deleted.
- **Files and terminals.** v1 does not use the editor's file or terminal methods: the servers are the only thing of the editor's machine that agha uses.
- **Depth guard.** `AGENT_HARNESS_ACP_DEPTH` counts the `agha acp` processes above a process. The harness side gives every ACP child process the depth of its own environment plus 1 (`acpChildEnv` in `packages/harnesses/src/acp/AcpProcess.ts`, with `nextAcpDepthEnv` from `packages/acp`), so a loop agha, harness, `agha acp`, harness is refused by `agha acp` at depth 3 with exit code 1 and nothing on standard output.
