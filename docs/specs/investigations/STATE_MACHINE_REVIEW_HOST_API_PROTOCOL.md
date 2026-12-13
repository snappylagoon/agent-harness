Status: Review, read-only, nothing changed in code. Area: host, API server, protocol, client SDK, CLI. Based on main 5ff82bc.

# State-machine review: host, API, protocol, SDK, CLI

The question: does the architecture follow state-machine patterns (enum states, `switch`, no rogue booleans)? This report covers `packages/host/src`, `apps/agent-harness-api/src`, `packages/protocol/src`, `apps/agent-harness-client-sdk/src` and `apps/agent-harness-cli/src` (117 files, about 15.3 k lines, tests excluded). Paths are from the repository root. Counts come from a Bun regex script and from ripgrep (section 7 says how far to trust them).

## TOP 5 findings

| # | Finding | Where | Severity | Effort |
|---|---|---|---|---|
| 1 | The SDK subscription `Run` is a state machine spread over 2 booleans (`over`, `stopped`) and 6 nullable or queue fields (`sub`, `wake`, `waiter`, `failure`, `lastCursor`, `cancelSleep`). One real bug sits in it: `attempt = 0` is reset as soon as the subscribe request is answered, so a server that accepts and then drops every connection never reaches `maxAttempts`. The loop retries forever at the first delay (250 ms) | `apps/agent-harness-client-sdk/src/Socket.ts:323-534` (reset at :499) | bug risk now | M |
| 2 | The server WebSocket connection's whole lifecycle is `caller: ApiCaller \| null` (null = "not authenticated yet"). Consequences: two frames sent during the `auth.hello` await both run `hello`, so a double `auth.ok` is possible. `subscribe` checks `maxSubscriptions` before its `await` and registers the sub after it, so the limit can be exceeded and a socket that closes during the await leaks a pump until the next event. A token is checked once at hello and never again. There is no state for "closing" | `apps/agent-harness-api/src/Ws.ts:43, 88-125, 176-191, 206-209` | bug risk now | M |
| 3 | The host lifecycle is `started` + `disposed` booleans. Missing: a Disposing state. A second concurrent `dispose()` returns before the first finishes. Nothing refuses work after dispose: `withEnv`, `unit()` (recreates `kept` on a disposed kernel), `detach` and `ChangeSource.subscribe` all run. `start()` after dispose is a silent no-op. Compare `ApiServer.stop`, which memoises one promise (`stopping ??=`) and is the right shape | `packages/host/src/Host.ts:739-741, 836-843, 1095, 1329-1355`; `packages/host/src/methods/Changes.ts:95-100` | bug risk now (shutdown races) | M |
| 4 | Wire-level states are strings that have drifted. `host.events` declares `loop: enum[embedding, files, recovery, turns]`, but the host reports `loop: "turn"` and `"changes"` (`Host.ts:1537, 1611`; `methods/Sessions.ts:108`), and `hostEvents` skips `wireEvent` validation. `CLOSED_REASONS` lists `unsubscribed` and `access_lost`, which no server code emits. `Goodbye.reason`, `MethodDef.scope`, `MethodDef.errors`, `ApiError.code` and `stream.replay` (prose) are all `string` | `packages/protocol/src/methods/Subscriptions.ts` (hostEvent), `ws/Messages.ts:78, 91`, `Method.ts:56-63`, `apps/agent-harness-api/src/Streams.ts:14-49` | maintainability, one contract bug | M |
| 5 | Exhaustiveness is practised in 2 places and nowhere else. Only 8 of 16 `switch` statements end in `assertNever` (7 in `host/methods/Commands.ts` and `Export.ts`, 1 in `api/Adapters.ts`). SDK, CLI and protocol have 0 uses. 5 switches over protocol unions end in a swallowing `default` (`Ws.ts:224`, `Socket.ts:252, 271, 416`, `cli/Turn.ts:108`), and `cli/Exit.ts` classifies errors with a `startsWith`/`endsWith` ladder on code strings. `assertNever` exists twice with the same body: `packages/core/src/Never.ts` and `apps/agent-harness-app/src/lib/Never.ts` | see section 3 | maintainability | S to M |

Also worth fixing soon (section 4): `ChangeSource.read` advances `this.mark` before the rest of the poll succeeds, so one failed poll can lose session changes (`Changes.ts:210`). `startApiServer` runs `host.start()` before `Bun.serve`, so a port conflict leaks the started host (`Server.ts:71` vs `:108`).

## 1. Catalogue of state machines

Legend for "form": EXPLICIT = enum or union plus a transition function or exhaustive switch. SPREAD = booleans, nullable fields or strings. MIXED = a union exists but the lifecycle around it is not.

| Machine | States (real) | Where | Form |
|---|---|---|---|
| Host | Created, Started, Disposing, Disposed | `Host.ts:739-741, 1095-1147, 1329-1355` | SPREAD (2 booleans; Disposing is missing) |
| Host loop runner | Idle, Waiting, Ticking, Stopped | `Runner.ts:22-99` | SPREAD (`stopped` plus presence in `wakers`) |
| Host loop set | per loop: Off, Running | `Host.ts:1104-1146` (`running: string[]`) | SPREAD (list of names, parallel to `Runner.wakers`) |
| ChangeSource (poll loop) | Idle, Priming, Polling, Stopped | `methods/Changes.ts:60-100, 169-176` | SPREAD (`timer`/`primed` null pair; no Stopped state) |
| Command resolution | Resolved, Unknown, Disabled, Forbidden, InvalidArguments, NeedsConfirmation | `plugin-commands` `ResolutionKind`; used in `host/methods/Commands.ts:174-243, 284-307` | EXPLICIT, exhaustive |
| Command plan and run output | Prompt, Action, Client | `Commands.ts:166-169, 202-222` | EXPLICIT, exhaustive |
| Plugin status in `plugins.list` | Mounted, Failed, Disabled, Loading | `Commands.ts:367-389` | MIXED (const object, but mapped by a nested ternary with a swallowing fallback) |
| Session workspace | None, NotMade, Present | `Workspace.ts:20-32` + `Commands.ts:38-46` | SPREAD (`string \| null` plus `existsSync`) |
| API server | Starting, Listening, ShuttingDown, Stopped | `Server.ts:55-150` | SPREAD (`closingNow`, `stopping`, `inFlight`; no Starting state) |
| REST request | Routed, VersionChecked, Admitted, Parsed, Dispatched, Answered | `Rest.ts:270-344`, `Dispatcher.ts:126-155` | EXPLICIT as a pipeline of throws (no state value; fine) |
| WS connection | AwaitingHello, Authenticating, Authenticated, Closing, Closed | `Ws.ts:41-47, 206-209, 254-295` | SPREAD (`caller === null`, timers, `sockets` set) |
| Server subscription | Starting (primed), Live, Paused (backpressure), Lagged, Ended, Errored, Unsubscribed | `Ws.ts:128-191`, `Dispatcher.ts:157-218` | SPREAD (`subs` map entry, `abort.aborted`, a `false` return) |
| Feed event class | commit, observe, session, marker | `ws/Feed.ts:31, 179-198` | MIXED (`FeedClass` is a plain union; `EventSpec.kind` is `string`). The task text says "ephemeral"; the code calls that class `observe` |
| WS frame kind | request, response, notification, control | `ws/Messages.ts:113-133` | EXPLICIT (`frameKind`), but no server switch uses it exhaustively |
| SDK hub (one socket) | Disconnected, Connecting, Authenticated, Dropped | `Socket.ts:86-320` | SPREAD (`connecting`, `live`; local `authenticated`/`failed` in `open`) |
| SDK subscription run | Starting, Subscribed, Resuming, Sleeping, Lagged, Ended, Failed, Stopped | `Socket.ts:323-534` | MIXED (`Outcome` union exists; the lifecycle is booleans and nulls) |
| SDK in-process stream | Open, Done | `Client.ts:170-214` | SPREAD (`done`, `cursor`) |
| SDK request | Sent, Answered, Rejected, Dropped | `Socket.ts:126-141, 253-265` | EXPLICIT enough (`pending` map) |
| CLI run | Parse, Route, Settings, Connect, Run, Close, Report | `Main.ts:46-90` | EXPLICIT as straight-line code; `Exit.ts` maps errors to `ExitClass` (const object) |
| CLI turn follow | Queued, Following, Ended(state) | `Turn.ts:8-14, 60-104` | SPREAD (`queued`, `turnId`, `state` encode one state) |

### 1.1 Host

```mermaid
stateDiagram-v2
  [*] --> Created: createHost
  Created --> Started: start() (loops begin)
  Created --> Created: start() throws (heartbeat check)
  Started --> Started: start() (no-op)
  Created --> Disposed: dispose()
  Started --> Disposing: dispose() sets disposed=true at once
  Disposing --> Disposed: runner stopped, follows aborted, detached grace, kernel disposed
  Disposed --> Disposed: dispose() returns at once (even while Disposing)
  Disposed --> Started: unit(), withEnv, subscribe still work (illegal, not refused)
```

The code has no Disposing state. `disposed = true` is set at the top of `dispose()` (`Host.ts:1333`) and every later call returns at `:1330`. A second caller is therefore told "done" while the first is still waiting up to `DETACHED_GRACE_MS` for detached turns.

### 1.2 API server

```mermaid
stateDiagram-v2
  [*] --> HostStarting: host.start() (Server.ts:71)
  HostStarting --> Listening: Bun.serve
  HostStarting --> [*]: throws (host leaked if Bun.serve fails)
  Listening --> ShuttingDown: stop() (closingNow=true, goodbye, server.stop())
  ShuttingDown --> Draining: inFlight > 0 until drain deadline
  Draining --> Stopped: server.stop(true), host.dispose, onStopped, finished()
```

While ShuttingDown, `/healthz` (`meta.health`) answers `shutting_down` 503 (`Bindings.ts:150`). Non-public REST calls get `shutting_down` (`Rest.ts:296`). WS requests are not refused; sockets are closed by `goodbye()`. The public health route is the only place "starting" could show, and it cannot: the listener does not exist until the host has started.

### 1.3 WebSocket connection and subscription (server)

```mermaid
stateDiagram-v2
  [*] --> AwaitingHello: open (timers armed)
  AwaitingHello --> Authenticating: first frame (caller still null)
  Authenticating --> Authenticating: second frame (hello runs again: race)
  Authenticating --> Authenticated: ws.data.caller = caller, auth.ok
  Authenticating --> Closed: bad json, bad hello, no version, auth failed
  AwaitingHello --> Closed: auth timeout (4401)
  Authenticated --> Closed: heartbeat (4408), malformed (4400), goodbye (1001), client close
```

Per subscription (`s_n`): `subscribe`, then primed within 400 ms, then the `pump` loop, ending in one of `closed{ended|lagged|error}` or `unsubscribed`. A subscription's state is only "is the id in `ws.data.subs`". `writable()` returns one `false` for two different causes (abort and lag).

### 1.4 SDK subscription run (the most state-heavy object)

```mermaid
stateDiagram-v2
  [*] --> Requesting: loop(): wake=settled, hub.request
  Requesting --> Subscribed: onResult sets sub, listen
  Requesting --> Backoff: request throws (retryable)
  Subscribed --> Ended: feed.end or closed(ended, unsubscribed, other)
  Subscribed --> Lagged: closed(lagged, cursor)
  Lagged --> Requesting: lastCursor = cursor
  Subscribed --> Backoff: onDrop (socket dropped)
  Backoff --> Requesting: sleep(delay(attempt))
  Backoff --> Failed: not retryable or ++attempt > maxAttempts
  Subscribed --> Failed: closed(error, access_lost)
  Requesting --> Stopped: close()
  Subscribed --> Stopped: close()
  Backoff --> Stopped: cancelSleep
  Ended --> [*]
  Failed --> [*]
  Stopped --> [*]
```

Today this graph is not in the code as a value. It is reconstructed from `over`, `stopped`, `sub`, `wake`, `cancelSleep`, `failure`, and the local `outcome` variable.

## 2. Rogue boolean and nullable-field clusters

Real lifecycle flags: I read every `let x = false` and `private x = false` in the area (13 sites, 10 of them lifecycle).

| Site | Flags | States really encoded | Impossible combinations the type allows | Proposed type |
|---|---|---|---|---|
| `Host.ts:739-741` | `started`, `disposed` (+ ctor `owned`) | Created, Started, Disposing, Disposed | Disposing is not representable; `disposed=true` is also what a half-finished dispose looks like | `HostPhase = { Created, Started, Disposing, Disposed } as const`; `dispose` stores a promise (like `ApiServer.stopping`); `assertOpen()` throws `host_disposed` |
| `Runner.ts:22` | `stopped` + `wakers` map + `loops[]` | Idle, Waiting, Ticking, Stopped | `start()` after `stop()` creates a loop that exits at once and is never reported | `RunnerPhase = { Running, Stopped }`; `start` throws in Stopped; per loop `{ phase: Waiting \| Ticking }` instead of "key present in wakers" |
| `Host.ts` `running: string[]` | loop names pushed at start | which loops are on | the list can disagree with `Runner.has(name)`; loop names are free strings (`"embedding"`, `"files"`, `"recovery"`, `"turns"`, plus `"turn"` and `"changes"` reported elsewhere) | `HostLoop` const object and union, used by `Runner`, `HostEvent.loop` and the protocol enum |
| `Changes.ts:60-62` | `timer`, `primed` (both null or both set) | Idle, Active; "stopped for good" is only a comment (`:95`) | `subscribe()` after `stop()` restarts the timer on a disposed host | `ChangePhase = { Idle, Active, Stopped }`; `subscribe` throws in Stopped |
| `Server.ts:55-69` | `closingNow`, `stopping`, `inFlight`, `closed` promise | Listening, ShuttingDown, Draining, Stopped | `closingNow=true` with `stopping=null` cannot happen today, but nothing says so | `ServerPhase`; `stop()` stays one memoised promise |
| `Ws.ts:43` | `caller: ApiCaller \| null` | AwaitingHello, Authenticating, Authenticated | during the `authenticate` await `caller` is still null, so a second hello runs; after the socket closes mid-hello, `ws.data.caller` is still set | `WsData.phase`: `{ kind: "awaiting_hello" } \| { kind: "authenticating" } \| { kind: "ready", caller } \| { kind: "closing" }`; `message()` switches on `phase.kind` with `assertNever` |
| `Ws.ts:41-47` `subs: Map<string, AbortController>` | map membership is the sub state | Live, Lagged, Ended, Unsubscribed | subscribe registers after its `await` (`:183-186`); teardown may already have run | `Map<string, { state: SubState, abort }>`; reserve the slot before the `await` and mark it |
| `Socket.ts:327-328` (`Run`) | `over`, `stopped` | Running, Stopping (consumer drains), Over | `over=true, stopped=false` (ended by the server) and `stopped=true, over=false` (constructor with an aborted signal) are different states with different meanings, never named | `RunPhase = { Starting, Subscribed, Backoff, Over }` with `Over` carrying `{ reason: "ended" \| "stopped" \| "failed", error? }` |
| `Socket.ts:324-332` (`Run`) | `sub`, `lastCursor`, `wake`, `cancelSleep`, `waiter`, `failure`, `resumable` | which phase the loop is in and what the consumer waits for | `wake !== null` and `cancelSleep !== null` at once; `failure !== null` while `over=false`; `sub !== null` while in backoff | fold into `RunPhase` payloads (`Subscribed { sub }`, `Backoff { cancel }`), keep `lastCursor` as data |
| `Socket.ts:87-88` (`SocketHub`) | `connecting`, `live` | Disconnected, Connecting, Authenticated | `connecting` stays set (a resolved promise) after success; correctness depends on `dropped` clearing both | `HubState = { Disconnected } \| { Connecting, promise } \| { Authenticated, live }` |
| `Socket.ts:176-177` (`open`) | `authenticated`, `failed` | Pending, Authenticated, Failed | `failed=true` then `auth.ok` arrives: the message handler (`:209-218`) does not check `failed`, so `this.live = live` can be set for a promise already rejected (the `ws.close()` that follows undoes it) | `let phase: "pending" \| "authenticated" \| "failed"` and a switch |
| `Client.ts:172-173` (`rawStreamOf`) | `done`, `cursor` | Open, Done | none (small), but it duplicates `Run`'s idea with different names | share one `StreamPhase` type with `Run` |
| `Io.ts:31` | `ended` | Reading, Ended | none | leave (local, 2 states) |
| `Turn.ts:8-14` (`TurnResult`) | `queued`, `turnId \| null`, `state \| null` | Queued, Ended(state) | `queued=true` with a `turnId`; `queued=false` with `turnId=null`; `state` is a bare `string` | `TurnResult = { kind: "queued", sessionId } \| { kind: "ended", sessionId, turnId, state: TurnState }` |
| `Commands.ts:88-114` (`CommandListed`) | `enabled`, `disabledReason`, `allowed`, `confirm`, `override` | Active, Off(reason), Forbidden | `enabled=true` with a non-null `disabledReason` (derived from one value at `:134-135`, but the type allows both) | `status: { kind: "on" } \| { kind: "off", reason: DisabledReason }`; keep `allowed` as its own field (a different axis: the caller, not the command) |
| `Commands.ts:168` (`Action` run output) | `ok`, `effects` (empty when not ok) | Done, Refused | `ok=false` with effects (code forces `[]` at `:216`) | `{ ok: true, effects } \| { ok: false, message }` |

Not state machines, only option or fact bags (left alone): `HostOptions` (`Host.ts:212`), `IDoctorSecrets`, `IDoctorInput`, `ModelOffering`, `Command` (`client`, `raw`). My counter flags them (section 6.3); that is its false-positive population.

## 3. String-typed states, ladders, swallowing defaults

### 3.1 Numbers

| Count | host | api | protocol | sdk | cli | total |
|---|---|---|---|---|---|---|
| files / lines | 28 / 4731 | 20 / 2472 | 34 / 4275 | 9 / 1439 | 26 / 2385 | 117 / 15302 |
| `switch` statements | 7 | 2 | 1 | 3 | 3 | 16 |
| ...ending in `assertNever` | 7 | 1 | 0 | 0 | 0 | 8 |
| ...with a non-throwing `default:` | 0 | 1 | 1 | 3 | 2 | 7 |
| ...with no default at all | 0 | 0 | 0 | 0 | 1 | 1 |
| `assertNever(` calls | 7 | 1 | 0 | 0 | 0 | 8 |
| `if / else if` chains (3+ branches, same subject) | 0 | 0 | 0 | 0 | 0 | 0 |
| sequential `if (x.kind === ...)` ladders, 3+ branches on a state-like subject | 2 | 1 | 1 | 1 | 1 | 6 |
| comparisons `<state-like> ===/!== "literal"` | 10 | 11 | 3 | 8 | 15 | 47 |
| `new ApiError("<literal code>")` sites (16 distinct codes) | - | 40 | - | - | - | 40 |
| `ctl: "..."` literals in senders and handlers | - | 14 | - | 4 | - | 18 |
| `"pending"` turn-state literal compares (a `TurnState` enum exists) | 5 | 0 | 0 | 0 | 0 | 5 |
| lifecycle-named flags (`let`/`private` = false/true, 10 of 13 real) | 3 | 1 | 0 | 5 | 1 | 10 |
| nullable "not yet" fields (`let`/`private` = null) | 2 | 3 | 0 | 6 | 2 | 13 |
| error codes in two groups of `ERROR_TABLE` (later group overwrites) | - | - | 9 of 224 | - | - | 9 |

There are no `else if` chains: the code style is early-return `if` ladders, which is why the chain counter is 0 and the ladder counter is what matters. The `switch` count (16) includes `Socket.ts:252`, which the counting script missed because of nested parentheses; ripgrep gave 3 for that file. The per-area rows above were corrected by hand for it.

### 3.2 The switches

| Site | Subject | Ends in | Verdict |
|---|---|---|---|
| `host/methods/Commands.ts:65, 175, 202, 231, 284, 289`; `Export.ts:41` | `CommandRequires`, `ResolutionKind` (x3), `CommandKind` (x2), export format | `assertNever` | model |
| `api/Adapters.ts:173` | `out.kind` | `assertNever` | model; but the case labels are `"prompt"`, `"action"`, `"client"` literals, not `CommandKind.*` |
| `api/Ws.ts:224` | `frame["ctl"]` | `default: return` | swallows every ctl the server does not handle (`goodbye`, `auth.*`, a client sending `closed`). The subject is `unknown`, so TS cannot check it; parse with `ClientControl.safeParse` and switch on the typed result |
| `sdk/Socket.ts:271` | `frame.ctl` | `default: return` | swallows `unsubscribed`, `goodbye`, `auth.error` after auth. `goodbye` is never acted on (the SDK waits for the close event) |
| `sdk/Socket.ts:416` | `frame.reason` | `default: wake(ended)` | `unsubscribed` and any future reason end the stream as "ended" silently; typed `string`, not `ClosedReason` |
| `sdk/Socket.ts:252` | `frameKind(frame)` | `default: return` | a `request` frame from the server and `null` are ignored (acceptable, but it should be a visible decision) |
| `cli/Turn.ts:108` | `event.kind: string` | `default: return undefined` | intended (a client ignores unknown kinds, `Feed.ts:13`), but indistinguishable from forgetting a kind |
| `cli/commands/Commands.ts:42` | `result.kind` | no default | exhaustive only because the callback must return `string`; fine, no runtime guard |
| `cli/Completion.ts:85`, `protocol/case/Case.ts:70` | shell name, zod `def.type` | `default` | fine (open domains) |

### 3.3 Ladders and magic values

| Site | What | Fix |
|---|---|---|
| `cli/Exit.ts:47-76` | `classOfError`: 6 steps on error-code strings (`startsWith("auth_")`, `endsWith("_not_found")`, `startsWith("invalid_")`), then an HTTP-status map | key by `ERROR_TABLE[code].group` (already `not_found`, `forbidden`, `conflict`, `refused`, `protocol`, ...); keep prefixes only as a fallback. `shutting_down` (503) maps to `failure` today |
| `host/methods/Commands.ts:388` | nested ternary on `plugin.status` strings, fallback `Loading` | `switch` over the kernel's status union with `assertNever`; a new status would currently show as "loading" |
| `host/methods/Turns.ts:128, 168, 177, 185`; `Host.ts:1607` | `state === "pending"` | use the `TurnState` enum (the CLI already does for `final_answer`, `Feed.ts:60`) |
| `api/Watches.ts:70-134` | 5 `change.kind !==` tests over `DomainChange` | `switch (change.kind)` with `assertNever`; `DomainChange` is a real union (`Changes.ts:31`) |
| `sdk/Socket.ts:505-523` | 4 `outcome.kind` tests over the `Outcome` union | `switch (outcome.kind)` with `assertNever` (the union exists, it is just not used as one) |
| `protocol/ws/Feed.ts:31-36, 167-175` | `FeedClass` is a bare union; `EventSpec.kind: string`; "48 loop events" is a comment, not a type | `AiAgentEventKind` and `SessionEventKind` are the single home (AGENTS.md); type `kind` as their union so a new kind fails to compile here |
| `protocol/Method.ts:6-11, 56-65` | `Transport`, `HostStatus` unions; `scope: string`; `errors: string[]`; `idempotent: boolean`; `stream.replay: string` (prose) | `scope: ScopeName`; `errors: ErrorCode[]`; replace `replay` with `{ resumable: boolean, cursor: "seq" \| "opaque" }`; the SDK re-derives resumability from zod internals today (`Socket.ts:341`, `"after" in shape`) |
| `protocol/ws/Messages.ts:78, 91` | `CLOSED_REASONS` has 5; the server emits 3 (`ended`, `lagged`, `error`); `Goodbye.reason: z.string()` | emit or drop `unsubscribed` and `access_lost`; make `Goodbye.reason` an enum (`shutting_down`) and use it instead of the literal at `Ws.ts:256, 300` |
| `protocol/wire/Errors.ts:121-135` | `build()` lets later groups overwrite earlier ones; 9 codes live in two groups (`auth_invalid`, `auth_required`, `token_*`, `forbidden_scope`, `file_not_found`, `unresolvable_settings`) | the comment says it is intended; make it a checked rule (a test, or a build step that throws on an unlisted duplicate) |
| `api/Errors.ts:19-21` | `ApiError.code: string`; 40 literal sites; `statusOfCode(string)` | `ApiError` takes an `ErrorCode`; export the union type from `ERROR_TABLE` |
| `sdk/AgentError.ts:5-18` | `CLIENT_ERROR_CODES` is a good const object, but `AgentError.code` is `string` and `Exit.ts` indexes a `Record<string, ExitClass>` | `code: ErrorCode \| ClientErrorCode` |

## 4. Illegal transitions, races, idempotence

| # | Race or hole | Evidence | Effect | Fix |
|---|---|---|---|---|
| R1 | Two frames during `auth.hello` | `Ws.ts:206-209`: `caller === null` routes any frame to `hello`; `hello` awaits `authenticate` and `meta.info` (`:107, 112`) | double `auth.ok`; two authentications of the same socket | `phase` value (section 2); a frame while `authenticating` closes with 4400 |
| R2 | `hello` finishing after the socket closed | `Ws.ts:116-117` sets `caller` and sends after the awaits, with no `closed` check | work for a dead socket; `send` returns 0 | check the phase after each await |
| R3 | subscribe vs close | `Ws.ts:183-187`: `ws.data.subs.set(sub, abort)` after `await dispatch.subscribe`; `teardown` (`:77-86`) may already have run | an un-aborted pump and host listener stay until the next event (an idle `host.events` or `memory.watch` can hold it for a long time) | register the abort controller before the await; re-check the phase after it and abort |
| R4 | `maxSubscriptions` | `Ws.ts:177` checks the size, adds the entry 8 lines later | N concurrent subscribes pass the check | reserve a slot synchronously |
| R5 | Auth refresh and revocation on WS | `Ws.ts:107` authenticates once; `ws.data.caller` is never revalidated; `token_expired` and `token_revoked` exist in the table | a revoked or expired token keeps its subscriptions and requests until the socket drops; the SDK re-reads its token only on reconnect (`Socket.ts:172`) | `Authenticated { caller, validUntil }`; close with 4401 at expiry; emit `closed{access_lost}` (the reason exists, nothing sends it) |
| R6 | Shutdown vs in-flight WS requests | `Server.ts:125-146`: `goodbye()` closes sockets, then waits only for HTTP `inFlight`; WS `dispatch` calls are not counted | results of in-flight WS calls are dropped; side effects still happen; `host.dispose` can start while they run | count WS requests in `inFlight`, or refuse when `closing()` at `Ws.ts:202` |
| R7 | Startup failure leaks the host | `Server.ts:71` `host.start()`, then `Bun.serve` at `:108` (a port in use throws) | loops of an owned host keep running; the process may not exit | `try/catch` that disposes the host when `ownHost` |
| R8 | `void stop()` ignores a rejection | `Server.ts:84` (`setTimeout(() => void stop())`), `Serve.ts:115-116`, `bin.ts:9` | an error in `host.dispose` becomes an unhandled rejection | `stop().catch(log)` |
| R9 | Host: second `dispose()` returns early | `Host.ts:1330-1333` | caller 2 proceeds (closes a file, exits) while the first still disposes | store the dispose promise |
| R10 | Host: work after dispose | `withEnv` (`:870`), `unit()` (`:836-843` recreates `kept`), `detach` (`:1445-1451`), `ChangeSource.subscribe`; `runDetached` checks `disposed` only between turns (`:1603`) | opaque store errors instead of a coded `host_disposed`; a unit opened on a closed store | one `assertOpen()` in those four doors |
| R11 | Host: `start()` after `dispose()` is silent | `Host.ts:1095` returns | the caller believes loops run | throw `host_disposed` |
| R12 | Dispose vs loops | `Host.ts:1334-1339`: runner stopped first, then `closing.abort()`, then a grace for detached turns, then the unit and kernel | the order is right; the grace is a race that ends in "a unit used after its store is closed fails" (the code's own comment) | log what was abandoned after the grace |
| R13 | ChangeSource advances before it delivers | `Changes.ts:210, 223, 236`: `this.mark`, `this.running`, `this.pending` are assigned inside `withEnv`, then more reads follow | if a later read throws, `withEnv` rolls back and the poll's `out` is lost, but `mark` already moved: those session changes are never delivered by the poll (replay by `changesSince` still works) | compute the next marks into locals and assign after `withEnv` resolves |
| R14 | SDK backoff reset | `Socket.ts:499` | a server that answers `subscribe` and then drops never exhausts `maxAttempts`; infinite 250 ms retry loop | reset `attempt` only after the first notification, or after a stable interval |
| R15 | SDK `open()` after timeout | `Socket.ts:190, 209-218`: `failed` is not tested in the message handler | `this.live` set for a rejected connect; relies on `ws.close()` to clean up | phase variable |
| R16 | SDK reconnect vs close | `Run.close()` (`:383-396`) while `hub.request` is in flight: `sub` is set later by `onResult`; `loop` then sees `stopped` and unsubscribes (`:526-529`) | correct today, but only by ordering; no test names it | table-driven test (6.2) |
| R17 | SDK dedup | `onNotification` (`:402-407`) drops repeats only for numeric cursors; `sessions.watch` cursors are `iso\|id` | after a reconnect a watch replay can duplicate (the `replayed` flag is in the schema, unused by the SDK) | a per-method cursor comparator, or surface `replayed` |
| R18 | SDK `lagged` | `Socket.ts:516-519` resumes at the server's cursor | right; no attempt count and no backoff, so a permanently slow consumer loops | count laggeds per window |
| R19 | Non-resumable streams | `Socket.ts:341, 489`: no `after` param means a reconnect restarts the stream | `host.events` loses events across a reconnect silently | give the consumer a `gap` signal when a non-resumable run resubscribes |
| R20 | Idempotency | server: `Rest.ts:310-316` merges `Idempotency-Key` into `idempotency_key`; SDK: `Rest.ts:104-126` sends it only when the caller gives one; "no call is retried behind your back" (`Rest.ts:259`) | consistent; a caller that retries `turns.start` without a key duplicates. No auto-key | optional `retry` that generates a key for methods with `idempotent: true` and a key param |
| R21 | Frame cap | `Ws.ts:23` says the runtime closes with 1009; `WsCloseCode.FrameTooLarge` is 4413 and is not used | the table and the runtime differ | align or document |

## 5. Good examples to copy

| Where | Why |
|---|---|
| `packages/host/src/methods/Commands.ts:174-243, 284-307` | The model: the resolver returns a discriminated union; `refusalOf` takes `Exclude<Resolution, Resolved>`; one `switch` per union, each ending in `assertNever`; a nested switch on the plan. The file header says so |
| `packages/host/src/methods/Commands.ts:367-368` | `PluginListStatus` as an `as const` object plus a derived union (the naming convention to use everywhere) |
| `apps/agent-harness-api/src/Server.ts:125-146` | `stopping ??= (async () => {...})()`: stop is one memoised promise, idempotent under SIGINT, stdin close and `/v1/shutdown` at once |
| `apps/agent-harness-client-sdk/src/Socket.ts:60-65` | `Outcome` is a discriminated union of loop results (`ended`, `stopped`, `lagged`, `drop`, `fail`); extend the idea to the whole run |
| `apps/agent-harness-client-sdk/src/AgentError.ts:5-18` | `CLIENT_ERROR_CODES` const object |
| `apps/agent-harness-cli/src/Exit.ts:7-31` | `EXIT` const object with `ExitClass = keyof typeof EXIT` |
| `apps/agent-harness-cli/src/Feed.ts:1-31` | Feed kinds are derived from the protocol catalogue at load, so a rename fails fast |
| `packages/protocol/src/ws/Messages.ts:94-111` | `ClientControl` and `ServerControl` as `z.discriminatedUnion("ctl")`: the typed form the server and SDK should parse into before switching |
| `packages/protocol/src/Scopes.ts:11-31` | `Scope` const object and `ScopeName` union (not yet used by `MethodDef.scope`) |
| `packages/host/src/Runner.ts:35-91` | a small supervised loop with one reason to stop, failures reported as events, not thrown |

## 6. Prioritised refactor list

Naming convention: states are `as const` objects with a derived union, as `PluginListStatus` already does: `export const HostPhase = { Created: "created", Started: "started", Disposing: "disposing", Disposed: "disposed" } as const; export type HostPhase = (typeof HostPhase)[keyof typeof HostPhase];`. A phase with a payload is a discriminated union on `kind` whose tags come from that object. Wire values stay snake_case (AGENTS.md).

### 6.1 Shared helper

`assertNever` is defined twice (`packages/core/src/Never.ts` and `apps/agent-harness-app/src/lib/Never.ts`; same body, different comment). The SDK and protocol cannot import core (the SDK depends on protocol and zod only; protocol on zod only), which is why the SDK has no uses. Unify: keep the core one, export it from a zero-dependency place the SDK can reach (the protocol package is the natural one, since both already depend on it), make core and the app re-export it, and delete the copy. At wire boundaries a thrown `assertNever` is wrong for a client that must tolerate a newer server (`Feed.ts:13`: "a client that does not know a kind ignores it"). Add a sibling `ignoreUnknown(value: never): void` that checks exhaustiveness at compile time and does nothing at run time; then `default: return ignoreUnknown(x)` is visibly deliberate.

### 6.2 Ranked work

| P | Item | Severity | Effort | Test that pins it |
|---|---|---|---|---|
| 1 | SDK `Run` to a `RunPhase` union plus a pure `step(phase, event)`; fix the backoff reset (R14); share the phase type with `rawStreamOf` | bug risk now | M | table `phase x event -> phase` (Starting+response, Subscribed+closed(lagged), Subscribed+drop, Backoff+cancel, Starting+close, ...); one test that a server which accepts and drops N times fails with `network_error` |
| 2 | WS connection `phase` (AwaitingHello, Authenticating, Ready, Closing); reserve subscription slots before the await; re-check after awaits (R1-R4) | bug risk now | M | table over frames in each phase (hello, request, ping, unsubscribe, second hello) giving the expected close code or reply; a test with a delayed `authenticate` and two frames; a test closing the socket during `subscribe` that asserts the host listener count returns to 0 |
| 3 | `HostPhase`, memoised dispose promise, `assertOpen()` at `withEnv`, `unit`, `detach`, `ChangeSource.subscribe`; `start()` after dispose throws (R9-R11) | bug risk now | M | table method x phase -> ok or `host_disposed`; `dispose()` twice concurrently resolves both only after the kernel is disposed |
| 4 | `Runner` and `ChangeSource` phase-based (`Stopped` refuses `start` and `subscribe`); fix R13 | bug risk (R13), maintainability | S | table phase x call; a test where `jobs.running` throws once and the session change still arrives on the next poll |
| 5 | `HostLoop` const object used by `Runner`, `HostEvent.loop` and the protocol `hostEvent` enum; route `host.events` through `wireEvent`; align `CLOSED_REASONS` and `Goodbye.reason`; type `MethodDef.scope`, `errors`, `ApiError.code`, `EventSpec.kind`; replace `stream.replay` prose (section 3.3) | bug risk (contract), maintainability | M | contract test: every `HostEvent.loop` the host can emit parses against `hostEvent`; every `ClosedReason` is emitted or removed |
| 6 | Server lifecycle: `ServerPhase`, count WS requests in the drain, dispose the host when `Bun.serve` throws, `stop().catch` (R6-R8); optional Starting state for `/healthz` | bug risk (R7) | S to M | port-in-use test asserts the host is disposed; shutdown test with a slow in-flight WS request |
| 7 | Exhaustive switches in the SDK and API: `Outcome`, `DomainChange`, parsed `ClientControl`/`ServerControl`; `Exit.ts` by `ERROR_TABLE` group; `TurnState` for the five `"pending"` compares; `PluginListStatus` mapping | maintainability | S | `Exit.test.ts` becomes a table over every `ErrorGroup` plus the SDK codes; a test that every `ERROR_TABLE` code maps to some `ExitClass` |
| 8 | `TurnResult` and `CommandListed` as discriminated unions | maintainability | S | type-level tests (`satisfies`) plus the existing CLI tests |
| 9 | WS auth refresh and expiry (R5), a gap signal for non-resumable streams (R19), optional auto idempotency key (R20) | feature gap | M to L | table token validity x time -> close or keep |

### 6.3 Opt-in guard (`tests/guards`)

Three rules, reporting through the existing ratchet (`ratchet-exceptions.json`, may only shrink), opt-in by directory list like the other guards. False-positive rates are from running my counting script over the five areas on this tree.

| Rule | What it flags | Hits now | Real | False positives | Verdict |
|---|---|---|---|---|---|
| A. Lifecycle booleans by name | `let`/`private` fields initialised to `false`/`true` whose name matches `^(closed\|closing\w*\|started\|disposed\|stopped\|stopping\|over\|done\|ended\|connected\|ready\|authenticated\|failed\|resuming\|finished)$`; two or more in one class or closure | 10 | 10 | 0 of 10 (by my reading) | make this one failing. Misses: `wrote` (`Turn.ts:75`), flags with other names |
| A2. Null pairs | two `: T \| null = null` fields in one class (`timer`+`primed`, `connecting`+`live`, `sub`+`wake`+...) | 4 clusters | 4 | 0 | add to A |
| B. Boolean-field count per shape | class, interface or object type with N or more `boolean` members | N>=2: 8 shapes. N>=3: 3 shapes | N>=2: 2 to 3 (`Host`, `Run`, arguably `CommandListed`). N>=3: 2 (`Run`, `CommandListed`) plus `Host` after correcting my regex's over-count | N>=2: about 5 of 8 (about 65 to 75%): `HostOptions`, `IDoctorSecrets`, `IDoctorInput`, `ModelOffering`, `Command`. N>=3: about 1 of 3 (33%) | report-only list, not a failing guard |
| C. Switch without a never-default | `switch` on a subject ending `.kind`, `.ctl`, `.reason`, `.state`, `.status`, `.change` with neither `assertNever(` nor `ignoreUnknown(` in its default | 8 of 16 switches pass; 8 flagged | 4 real (`Ws.ts:224`, `Socket.ts:252, 271, 416`) + 1 deliberate (`Turn.ts:108`, would use `ignoreUnknown`) | 3 of 8 (38%): `Case.ts:70`, `Completion.ts:85`, `cli/commands/Commands.ts:42` (exhaustive through the return type) | useful; add an allow-marker comment for open domains. Restricted to `.kind`/`.ctl`/`.reason` and excluding return-type-exhaustive callbacks, false positives drop to 0 on this tree |

## 7. Honest limits

- Read in full or in the relevant ranges: `Host.ts` lifecycle parts (725-905, 1085-1150, 1315-1355, 1440-1455, 1590-1625), `Runner.ts`, `methods/Commands.ts`, `methods/Changes.ts` (60-253), `Workspace.ts`; `api/Server.ts`, `Ws.ts`, `Dispatcher.ts`, `Auth.ts`, `Streams.ts`, `Watches.ts`, parts of `Bindings.ts`, `Rest.ts`, `Serve.ts`, `Adapters.ts`; `protocol/ws/Messages.ts`, `ws/Feed.ts`, `wire/Errors.ts`, `Method.ts`, `Scopes.ts`, `methods/Subscriptions.ts`; the SDK `Socket.ts`, `Client.ts`, `AgentError.ts`, most of `Rest.ts`; the CLI `Main.ts`, `Exit.ts`, `Connect.ts`, `Turn.ts`, `Feed.ts`, `Command.ts`, `commands/Commands.ts`.
- Not read: the rest of `Host.ts` (about 1000 lines of delegating methods), `Explain.ts`, `Doctor.ts`, `Env.ts`, most of `host/methods/*` (Sessions, Turns, Memory, Files, Models, Config and others), so the per-method refusal ordering (which check comes first) was not audited; the bodies of the 100-odd `Bindings.ts` entries; the SDK `Local.ts` and `Types.ts`; the API `Local.ts`, `Modules.ts`, `Sidecar.ts`; the CLI commands other than `commands`; `protocol/wire/Views.ts` (754 lines of schemas), `generate/*`, `case/*`; the sibling packages the host calls (`sessions`, `plugin-commands`, `plugin-auth`, kernel). The command resolver union is judged by how the host consumes it, not by `plugin-commands` itself. The workspace resolver is judged from `Workspace.ts` and its one caller.
- CORS was only seen through `Rest.ts` (a preflight returns 204 when origins are configured); I did not trace origin matching.
- Nothing was run against a live server and no test was executed. Races R1-R4, R6, R9, R10, R13-R19 come from reading the code and none was reproduced; treat each as "needs a failing test first". R13 and R14 are the most certain from the code alone.
- Counting: a regex script, not the TypeScript compiler (the worktree has no `node_modules`; I did not use the main checkout's). Tests are excluded. It counts members at nesting depth 1 of `class`/`interface`/`type X = {`; it over-counts `Host` (5; the real class state is 2 flags plus the constructor's `owned`), missed one `switch` with nested parentheses (corrected by hand, section 3.1) and does not see object-literal state. Ladder and string-compare counts filter the subject by name (`state`, `status`, `kind`, `phase`, `mode`, `reason`, `outcome`, `change`, `class`, `cls`, `ctl`), so they are lower bounds for states with other names. The "10 of 13 lifecycle flags" split is my manual classification. The scratch scripts and log are outside the repository and not committed.
- Test coverage was only inventoried by title (`tests/api/Ws.test.ts` has 6 tests, `tests/client-sdk/Stream.test.ts` 10, `tests/host/Host.test.ts` touches `start`/`dispose` mainly for the heartbeat rule). I found no test for a double hello, a subscribe/close race, a double dispose or the flapping-server backoff, but I did not read every test file.
