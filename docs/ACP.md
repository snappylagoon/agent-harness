# ACP (Agent Client Protocol)

Status: draft. Written in plan step a1 and finished in plan step a5 (`docs/specs/2026-12-17-subscription-harnesses-plan.md`). The shared base and the Grok and Antigravity clients are built. `agha acp` is not built yet. Facts below were checked against agentclientprotocol.com on 2026-12-17.

## What ACP is

ACP is a JSON-RPC 2.0 protocol between a client (an editor such as Zed or JetBrains) and an agent (a coding tool). The agent runs as a child process of the client. The two sides talk over the standard input and output of that process.

agha uses ACP in two directions:

- **agha as client.** The harnesses `grok` and `antigravity` speak ACP. both are built (plan steps h4 and h5, below).
- **agha as agent.** `agha acp` (plan steps a2 to a5) will let an editor drive agha. Not built yet.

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

`packages/acp-agent` (plan step a2) is the pure core of `agha acp`: no host, no CLI, no I/O. The command (step a3) wires it to stdin, `turns.follow` and `approvals.watch`. Tests: `tests/acp-agent/`.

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

## Not built yet

- `agha acp` itself: the CLI command, `session/load`, modes, commands (plan steps a3 to a5). The adapter core exists (above).
- The client-side file and terminal methods. v1 of `agha acp` does not use them.
- The newer update kinds in the list above.
- Live checks against real vendor CLIs and a real editor.

## See also

- [Plan: subscription harnesses and agha as an ACP agent](specs/2026-12-17-subscription-harnesses-plan.md)
- [HARNESSES.md](HARNESSES.md)
