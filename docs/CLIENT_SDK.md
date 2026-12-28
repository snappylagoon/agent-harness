# Client SDK

`@agent-harness/client-sdk` (`sdks/agent-harness-client-sdk`) is the TypeScript client of the API. It has one type, `AgentClient`, with a typed function per protocol method, and two ways to make one: over the network (`createClient`) or over an injected function (`createLocalClient`). A second client, `createAiClient`, covers the model API (see "AI client"). The CLI and the desktop app are written against `AgentClient` and do not know which they have ([specs/SDK_CLI_API_UI_PLAN.md](specs/SDK_CLI_API_UI_PLAN.md), "The SDK").

It is **browser-safe**: it imports only its own files, `@agent-harness/protocol` (from the root entry), the types of `@agent-harness/openrouter` and `zod`, and uses no Node or Bun global (`tests/client-sdk/Guards.test.ts`). It needs a `fetch` and, for streams, a `WebSocket`; both default to the globals and can be passed in.

## Making a client

Imported from `@agent-harness/client-sdk`:

```ts
const sdk = createClient({ baseUrl: "http://127.0.0.1:8787", token });

const { id } = await sdk.sessions.create({ sessionType: "chat", idempotencyKey: "k1" });
const turn = await sdk.turns.start({ sessionId: id, message: "Hello" });
for await (const line of sdk.turns.follow({ sessionId: id, turnId: turn.turnId })) {
  console.log(line.e); // ends after feed.end
}
```

| Option | Meaning |
|---|---|
| `baseUrl` | The server's origin (a path prefix is kept) |
| `token` | The bearer token, or a function returning the current one (called for every request and every socket connection) |
| `fetch`, `WebSocket` | Replace the globals (tests, a runtime without them) |
| `reconnect` | Backoff of the stream loop: `initialMs` 250, `factor` 2, `maxMs` 10000, `jitter` 0.2, `maxAttempts` 10 |
| `heartbeatMs` | Ping interval; default is the server's `limits.heartbeat_seconds`; 0 turns it off |
| `helloTimeoutMs` | How long to wait for `auth.ok` (10000) |

## The surface

A method `turns.queue.list` is `sdk.turns.queue.list(params, options?)`: the dotted name with camelCase segments (`sessions.branchFromMessage`). `sdk.call("turns.queue.list", params)` is the same function by wire name. The types come from the registry: `MethodParams<M>` and `MethodResult<M>` are the zod schemas of `packages/protocol` turned to camelCase by the `Camelize` type, which applies the rule `toWire` and `fromWire` apply at run time (open maps and the verbatim `settings` and feed line keep their keys). Params are validated against the method's schema before anything is sent; a mismatch is an `invalid_params` error.

| Method kind | Signature |
|---|---|
| Plain | `(params?, options?) => Promise<Result>` |
| `files.attach` (raw body) | `(params, body, { contentType?, ... }) => Promise<File>`; `body` is a `Blob`, `Uint8Array`, `ArrayBuffer`, string or `ReadableStream` |
| `files.read` (binary) | `(params, { range? }) => Promise<FileDownload>`: `status` (200 or 206), `contentType`, `contentLength`, `contentRange`, `body` (a stream), `bytes()`, `blob()`, `text()` |
| `traces.turn.read` (ndjson) | `(params) => AsyncIterable<line>` |
| Subscription (`turns.follow`, `sessions.watch`, `approvals.watch`, `jobs.watch`, `memory.watch`, `host.events`) | `(params, options?) => EventStream<Event>`: an async iterator with `cursor` and `close()` |

The projects are plain methods: `sdk.projects.create({ name, repos })`, `sdk.projects.add({ path })`, `sdk.projects.get({ projectId })`, `sdk.projects.list()`, `sdk.projects.summaries()` (each project's folders, chat counts and last activity in one call), `sdk.projects.folders.shared({ excludeProjectId })` (the folders two or more projects share, each with those projects), `sdk.projects.update({ projectId, name, kind, expectedUpdatedAt })`, `sdk.projects.remove({ projectId })` and `sdk.projects.repos.list`, `.add({ projectId, path | url, name })` (a `url` is cloned into the project), `.remove({ projectId, repoId, force })`, `.redetect`, `sdk.projects.people.list({ projectId })`, `.add({ projectId, person, role })` and `.remove({ projectId, person })` (roles `owner`, `editor`, `viewer`; the default is `viewer`), and `sdk.projects.workspaces.create({ projectId, name, repos, branch, base, includeFolders, setup })`, `.list({ projectId })`, `.recreate({ projectId, name })` (brings back a missing workspace), `.status({ projectId, name, refresh })` (the git state of the workspaces: branch, head, dirty count, ahead and behind the base, `freshness`), `.remove({ projectId, name, force })` for the workspaces (docs/PROJECTS.md). A project result holds its `repos`; an update over a stale `expectedUpdatedAt` fails with `project_conflict`. `sdk.sessions.create({ project, workspace })` binds the new session to a project (and a workspace in it) and `sdk.sessions.project.get({ sessionId })` reads the binding back as `{ project, workspace, writer }` (`project` is null when none; `writer` is the session that may write in the workspace); `sdk.sessions.project.unbind({ sessionId })` clears the workspace (the session works in the project root). A turn on a session whose workspace is gone fails with `task_folder_missing`. A write tool of a session that is not the writer of its workspace fails with the tool error `task_folder_writer_busy` (reads stay allowed).

The webhooks (docs/EVENT_BUS.md) are plain methods: `sdk.webhooks.create({ url, eventTypes, enabled })` answers `{ subscription, secret }` (the signing secret, once), `sdk.webhooks.list({})` `{ subscriptions }`, `sdk.webhooks.update({ id, url, eventTypes, enabled })`, `sdk.webhooks.delete({ id })`, `sdk.webhooks.test({ id })` `{ delivery }` and `sdk.webhooks.deliveries({ id, after, limit })` `{ deliveries, next }`. The inbound hooks are `sdk.webhooks.inboundCreate({ name, enabled })` (`{ hook, secret }`, the secret once), `sdk.webhooks.inboundList({})` (`{ hooks }`) and `sdk.webhooks.inboundDelete({ name })`; the deliveries themselves are plain signed HTTP POSTs to `/api/v1/hooks/<name>`, not SDK calls. A delivery's `status` is one of `WebhookDeliveryStatus` (`pending`, `delivered`, `failed`, `dead`).

The issues (docs/ISSUES.md) are plain methods: `sdk.issues.create({ title, body, projectId, sessionId, parentId, assignee, labels, position, externalRef })`, `sdk.issues.get({ issueId })` (an issue holds `labels` and `links`: the turns that made, worked on and reviewed it, `[]` for an old issue), `sdk.issues.list({ projectId, sessionId, state, assignee, label })`, `sdk.issues.update({ issueId, state, closeReason, assignee, labels, title, body, position, expectedUpdatedAt })`, `sdk.issues.comment({ issueId, text })` and `sdk.issues.events({ issueId })`. An update over a stale `expectedUpdatedAt` fails with `issue_conflict`, a move the transition table does not allow with `issue_transition_invalid`.

The plugin data group is generated like the others (`sdk.pluginData.list({ plugin, collection })`; the `data` of a record keeps its own key spelling). `sdk.pluginData.collection<T>(plugin, name)` is a typed helper over it: `schema`, `get`, `list`, `query`, `all` (an async iterator that follows the cursor), `create`, `update`, `delete` and `batch`, plus `putFile`, `getFile` (with `range`), `deleteFile` and `search` for files and vector search, `T` typing `data` (docs/PLUGIN_DATA.md, "SDK"). It calls only the generated functions.

`CallOptions`: `signal` (abort), `idempotencyKey`, `headers` (REST), `range`, `caller` (local client).

## Over REST

- A route is chosen from the registry: path placeholders are filled and encoded, the other params go in the JSON body of a `POST`, `PUT` or `PATCH` and in the query of a `GET` or `DELETE` (lists repeated, a `labels` map as repeated `label=key:value`); an alternative route is used when the first one's placeholders are not all given (`turns.cancel` without a turn id).
- Headers: `Authorization: Bearer`, `Protocol-Version`, and `Idempotency-Key` from the `idempotencyKey` param or option (never in the body).
- **No hidden retries.** A failed call fails once; the caller decides.
- `rest+ws` methods use REST; only `ws` methods open the socket.

### Errors

Every failure is an `AgentError` with `code`, `status` (HTTP, or null), `message`, `details` and `requestId` (the `X-Request-Id` of the response). A server error keeps its stable code from the protocol's error table. The SDK adds a few codes of its own (`CLIENT_ERROR_CODES`):

| Code | When |
|---|---|
| `network_error` | No answer: refused, reset, a socket that dropped and did not come back |
| `aborted` | The `signal` fired |
| `bad_response` | The answer is not the envelope (status kept) |
| `invalid_params` | The params do not match the schema; nothing was sent |
| `unsupported` | No `fetch` or `WebSocket`, or a local client without `subscribe` |
| `heartbeat_timeout` | The socket stayed silent past twice the heartbeat |

## Streams

One socket per client, opened by the first subscription and closed when the last ends. The token goes in `auth.hello` (never in the URL), with the protocol range. A dropped socket (a close, an error, a silent peer) reconnects with backoff; every live subscription is made again with `after` set to the last cursor it delivered, and a notification at or below that cursor is dropped, so a resume has no gap and no duplicate (for the turn feed the cursor is the event's `seq`). Only a positive integer cursor moves the resume point: an empty, zero or opaque cursor is delivered but never stored, and an empty `after` is never sent. Before the first event a resume starts after the head the subscribe answered (`result.cursor`), so an event committed between the subscribe and the drop is not lost. A `{ kind: "gap", floor, head }` item is never dropped as a duplicate, not even at a cursor already seen; after it the resume point is `head`. This holds for `events.subscribe`, the watches and `turns.follow` alike. `closed: lagged` (an old server) resubscribes from the cursor the server names, a server of the event bus sends a gap instead; `closed: ended` and `feed.end` end the stream (`feed.end` has the cursor of the last event, so it is not new by cursor, and is delivered all the same, over the socket as in process); `access_lost` and `error` throw. An error answer to the subscribe (`turn_not_found`) or `auth.error` is thrown and not retried; only `network_error` and `heartbeat_timeout` retry, up to `maxAttempts` in a row. A subscription is a phase union (`RunPhase`: `connecting`, `subscribed`, `backoff(attempt)`, `ended(reason)`) with one pure step function (`runStep`). The attempt counter resets only after a connection proved useful: it delivered an event, or stayed subscribed for 5 s (`STABLE_MS`). A server that answers the subscribe and then drops every socket therefore ends the stream with `network_error` after `maxAttempts` instead of retrying for ever. Leaving a `for await`, `close()` or the `signal` sends `unsubscribe` at once, also while backing off, and when the subscribe answer arrives after the abort. A peer that sends no frame for twice `heartbeatMs` is dropped like a closed socket and the subscription resumes. A dropped socket never cancels a turn.

Every watch takes `after` (the `seq` of an event, the stream's cursor), so a reconnect resumes after the last cursor and misses nothing; a `{ kind: "gap", floor, head }` event says events were lost (resync from a list call). `host.events` ticks are not stored: it is made again without a cursor.

Two options of a subscription call (`CallOptions`): `onReconnected({ head })` is called after every successful re-subscribe (never the first) with the head the subscribe answered (`null` when it is not a positive integer), so an app can refetch what it shows. `maxQueue` (default 1000) bounds the notifications queued for a slow consumer: past it the backlog is dropped and one `{ kind: "gap", floor, head }` item takes its place (floor is the last dropped cursor, head the newest), the resume point moves to the newest and the stream goes on; memory never grows without bound and nothing is lost silently. The gap passes the case mapping as it is, also for `turns.follow`, whose event type has no gap member: treat an object with `kind: "gap"` as "refetch". The in-process client follows the same cursor rule; its iterable is pulled by the consumer, so it has no queue to bound.

## Notifications and presence

The typed surface has `sdk.notifications.list({ includeSeen?, limit? })` (`{ items, unseenCount }`), `markSeen({ ids } | { all: true })`, `dismiss({ ids })`, `settings.get()`, `settings.set({ preferences })` and `sdk.presence.set({ clientId, visible, focusedSessionId, typing? })` (call it on a change and every 15 s while the client runs; `typing: true` lapses after 5 s) and the stream `sdk.presence.watch({ sessionId })` (a `snapshot` of the viewers of a session, then `changed` with the whole list; no replay). They come from the protocol registry like every method; the `notification.created` and `notification.seen` events are read with `events.subscribe` (`types: ["notification.*"]`).

## AI client

`createAiClient` is the second client, for the model API under `AI_PREFIX` (`/api/v1/ai`): the OpenRouter-shaped routes (`docs/OPENROUTER_API.md`). `createClient` talks to `HARNESS_PREFIX` (`/api/v1/harness`); the two are independent and take the same server origin.

```ts
const ai = createAiClient({ baseUrl: "http://127.0.0.1:8787", token });

const { data, generationId } = await ai.chat.completions.create({ model: "acme/big", messages: [{ role: "user", content: "Hi" }] });
const stream = await ai.chat.completions.stream({ model: "acme/big", messages });
for await (const chunk of stream) {
  process.stdout.write(chunk.choices[0]?.delta?.content ?? "");
}
const job = await ai.videos.create({ model: "acme/video", prompt: "a cat" });
const done = await ai.videos.wait(job.data.id, { intervalMs: 2000, timeoutMs: 300_000, signal });
const { data: video } = await ai.videos.content(job.data.id); // { bytes, contentType }
```

Options are `baseUrl`, `token` (a string or a function called for every request) and `fetch`; every method also takes `{ signal, headers }` as its last argument. Request and result types come from the generated OpenRouter schemas of `@agent-harness/openrouter` (`z.input` for requests, `z.infer` for results); only the types are imported, so the SDK stays browser-safe. Images, videos, speech and transcriptions have no generated schema yet and use loose types (`model` and `prompt` or `input`, other fields free). The path suffixes are in `src/AiPaths.ts`, which `tests/client-sdk/Ai.test.ts` keeps equal to the kinds table of `packages/core`.

| Method | Route |
|---|---|
| `chat.completions.create`, `.stream` | `POST chat/completions` |
| `responses.create`, `.stream` | `POST responses` |
| `messages.create`, `.stream` | `POST messages` |
| `embeddings.create`, `.models` | `POST embeddings`, `GET embeddings/models` |
| `rerank.create`, `.models` | `POST rerank`, `GET rerank/models` |
| `decisions.create`, `systemone.create` | `POST decisions`, `POST systemone` |
| `extractions.create` | `POST extractions` |
| `images.create`, `.models` | `POST images`, `GET images/models` |
| `images.jobs.create`, `.get`, `.wait` | `POST images/jobs`, `GET images/jobs/{id}` |
| `videos.create`, `.get`, `.wait`, `.content`, `.models` | `POST videos`, `GET videos/{id}`, `GET videos/{id}/content`, `GET videos/models` |
| `speech.create`, `.models` | `POST audio/speech` (bytes), `GET audio/speech/models` |
| `transcriptions.create`, `.models` | `POST audio/transcriptions` (JSON, or multipart for an upload), `GET audio/transcriptions/models` |
| `models.list({ outputModalities })`, `models.endpoints(author, slug)` | `GET models?output_modalities=`, `GET models/{author}/{slug}/endpoints` | Each model reports `decision` (`native`, `structured`, `plain` or `none`): read it, never recompute it.
| `capabilities.get` | `GET capabilities` |
| `generation.get(id)`, `generation.content(id)` | `GET generation?id=`, `GET generation/content?id=` |

**Results.** Every call resolves to `{ data, generationId, requestId }`: the parsed body, the `X-Generation-Id` header (read the record back with `generation.get`) and the `X-Request-Id` header, each null when absent. Bytes (`speech.create`, `videos.content`) are `data: { bytes, contentType }`.

**Uploads.** `transcriptions.create` takes the loose JSON request (`{ model, ... }`, sent as JSON) or a `TranscriptionUpload`: `{ model, file, filename?, contentType?, ...fields }`, where `file` is a `Blob`, `Uint8Array` or `ArrayBuffer`. An upload goes as `multipart/form-data`: the `file` part (named `filename`, default `audio`), `model`, and every other field as text (numbers and booleans as strings, an array as repeated `name[]` parts, an object such as `provider` as a JSON string). The client does not set `Content-Type`: `fetch` adds it with the boundary. The server refuses a file over its upload limit with 413.

**Streaming.** `stream()` sends `stream: true` and resolves, once the headers are in, to an async iterable of the parsed `data:` frames (comment lines are skipped, `[DONE]` ends it) with `generationId` and `requestId` on it. A failure after the stream began arrives as one more chunk of the spec's error shape; leaving the loop or the `signal` closes the connection.

**Polling.** `images.jobs.wait` and `videos.wait` call `GET` every `intervalMs` (2000) until `status` is `completed`, `succeeded`, `failed`, `cancelled`, `expired` or `error`, and resolve with the last answer (a failed job resolves: read `status`). After `timeoutMs` (600000) they throw `poll_timeout`; the `signal` aborts the sleep and the request (`aborted`).

**Errors.** A non-2xx answer throws `AgentError` from OpenRouter's envelope `{ error: { code, message, metadata } }`: `code` is `metadata.reason` when present (a reserved kind answers `501` with `kind_not_implemented`), else `metadata.error_type` (such as `rate_limit_exceeded`), else the status; `status`, `message`, `details` (the metadata) and `requestId` are set. The client codes (`network_error`, `aborted`, `bad_response`, `unsupported`) are the same as `createClient`'s, plus `poll_timeout`.

## Speech (dictation)

The generic client carries the speech methods too (`sdk.speech.*`, from the protocol registry): `status`, `download`, `downloadCancel`, `modelRemove`, `consent`, `start`, `audio`, `stop` and `follow`. `start` takes the session options by their camelCase names, among them `vad` (`energy` or `adaptive`) and `early` (`auto` or `off`; absent means `auto`; early transcription is for local models only, its behaviour is in [DICTATION.md](DICTATION.md)). `audio` is a socket-only request: one call per 100 ms frame of PCM16 audio, base64 in `pcmB64`. `follow` is an `EventStream`; every event carries `run`, so an event of an old run is easy to drop. The `partial` event (`text`, `phraseSeq`) is a draft of the open phrase, sent about once a second for local models only; the next `phrase` replaces it, and a client must not treat it as final text. The coded refusals are `speech_consent_required` (a remote model without consent), `speech_not_available` and `speech_model_missing`. The routes, scopes and events are in [API_SERVER.md](API_SERVER.md), section "Speech".

## Without a network

```ts
const sdk = createLocalClient(dispatch, { subscribe, caller });
```

`dispatch({ method, params, caller?, body?, contentType?, range?, signal? })` is the same contract as the REST door: params in wire spelling, and it answers the method's `data`, an error envelope `{ ok: false, error }` (or `{ ok: true, data }`). A binary method answers `{ body, contentType?, status?, contentLength?, contentRange? }`, an ndjson one an array or async iterable of lines. `subscribe({ method, params, caller?, signal? })` returns an async iterable of `{ cursor, event }` in wire spelling, from `params.after`. The API app provides both: `localTransport(createDispatcher(host), caller)` (`@agent-harness/api`) answers in this contract (a download as `{ body, ... }`, an ndjson answer as its lines, a subscription ended at once by the client's `return()`), so `createLocalClient(t.dispatch, { subscribe: t.subscribe })` runs the whole SDK on a host with no network. `createDispatcher(host)` itself answers `{ ok, status, data }`, which is the server's own form, not this one.

## Test helpers

`@agent-harness/client-sdk/testing` has `createFakeLocal(script, streams?, options?)`, an in-memory server for developing the CLI and the UI with no server or model: `script` maps a method to an answer in the SDK's camelCase (a value, a function of the params, or `fail(code, message, details)`), `streams` maps a subscription to its notifications (replayed after `after`), and an unscripted method answers `not_scripted`. It returns `{ client, dispatch, subscribe, calls }`; `validate: true` checks each answer against the result schema.

## Release and installation

`bun run build:sdks --out <dist-dir>` (or `bun run build:client-sdk`, `bun scripts/ClientSdkRelease.ts [out]`) writes the
installable package to `dist/sdks/client-sdk` by default: explicit `exports` for `.` and `./testing` with `types` and
`default`, `zod` as its only dependency, browser-safe ESM bundles (`index.js`, `testing/index.js`, `chunks/`) and complete
declarations inlined under `_vendor/`. It carries no `@agent-harness/*` dependency, no `workspace:` range and no source
wildcard. The same run writes `dist/manifests/compatibility.json` with the coordinated SDK version (`0.1.0`), the host
contract (name, version, protocol range from `packages/protocol/src/wire/Version.ts`, UI contract) and this SDK's
`compatibility.host.protocol`, dependency `zod`, exports, file sizes, SHA-256 hashes and aggregate `sha256:` integrity
(docs/RELEASING.md, "SDK releases").

Releasing is offline: it needs Bun and the checkout's installed dependencies (including `typescript` for the plugin SDK
declarations and the UI SDK build CLI; never `bun x`, downloads or installs). A consumer installing the released folder needs
Bun, `zod` and the folder; it resolves no workspace package and no TypeScript source path. Check the compatibility manifest
before installing (coordinated version, host version and protocol range, `zod` range, per-file SHA-256 and aggregate
integrity), and upgrade by rebuilding both sides together while the SDKs share one version (docs/RELEASING.md). A clean
external consumer run of the released client SDK is still a pending gate, not claimed complete. The legacy
`bun run build:plugin-sdk` writes only the plugin SDK (`dist/plugin-sdk`) and does not touch this release.

## Tests

`tests/client-sdk`: the AI client (one request per method, auth and error envelope, SSE, job polling); REST requests and each error class against a stub `fetch`, uploads, downloads, ndjson and abort; stream resume after a dropped socket against a fake `WebSocket` (no gap, no duplicate), heartbeat, `lagged`, failures; `Notifications.test.ts`: the notification methods and the case rule; `Resume.test.ts`: a fault-injecting fake socket per subscription (sessions, approvals, jobs, turns, events) for exactly-once resume, gap survival, the cursor rule, `onReconnected`, the bounded queue, abort and a silent peer; the local client against the same stub server as REST (same calls, same results and codes), and the fake dispatch. Run them with `bun test tests/client-sdk`.
