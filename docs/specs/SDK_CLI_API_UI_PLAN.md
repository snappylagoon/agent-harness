# SDK, API, CLI and desktop UI: plan

Status: built (Dec 2026): the protocol (`packages/protocol`), the API server, the SDK, the CLI and the desktop app (`apps/*`) with all 82 methods, and a conformance suite; the Tauri Rust shell is written but was never compiled (no Rust toolchain was available), the compiled sidecar entry is tracked in docs/COMPILED_BUILD.md, and a host serves one tenant. The text below is the plan as written. Goal: a person can use the core systems (sessions, turns, approvals, files, memory and search, models, configuration) through four front doors that share one contract:

> Routes: the `/v1` and `/v1/ws` strings below are the plan's spelling; as built, the REST routes are under `/api/v1/harness` and the WebSocket is `/api/v1/harness/ws` ([API_SHAPE_PLAN.md](API_SHAPE_PLAN.md)).

1. a **protocol** (the operations, their inputs and outputs, errors and streams, as data),
2. an **API server** that exposes it over **REST** (request and response, and file bytes) and a **WebSocket** (subscriptions and push),
3. an **SDK** (TypeScript client) that speaks it, in process or over the network,
4. a **CLI** and a **Tauri desktop app** built only on the SDK.

The rules of the repository still apply: `AGENTS.md` (naming, short tests, visible commands), the host-only principle of `docs/HOST.md` (consumers use the host, never the services), the public-surface rules of `docs/PUBLIC_API.md`, and the tenant and visibility model of `docs/AGENT_SESSIONS.md`.

## What exists today

| Piece | State |
|---|---|
| Host handle | `createHost` with `createSession`, `generate`, `attach`/`listFiles`/`readFile`/`deleteFile`, `deleteSession`, `addMemory`, `searchHistory`, `searchMemory`, `readHistory`, `drain`, `start`, `onEvent`, `describe`, `explain`, `doctor`, `dispose` |
| Streaming | `followTurn` yields feed lines (`{ v, c, e }`), resumable (`after`, `through`), ends with `feed.end` carrying the turn's final state |
| Services without a host method | list, get and update sessions; start a turn and follow it separately from `generate`; cancel; list and answer approvals; regenerate, edit-and-regenerate, branch from a message; feedback; memory admin; jobs; traces |
| Auth model | an `AiCaller` per call, a tenant per session, an `access` seam (owner-only by default), `visibility` joined in the database |
| Errors | stable codes (`AiErrorCode`, session refusal classes) |
| CLIs and servers | a few examples (`minimal-cli`, `LiveSearchCli`, `doctor`); no HTTP server, no SDK, no desktop app |
| Binaries | Bun 1.4.5; libSQL is a native addon; the extractor worker loads by module URL; `unpdf` pdf.js |

## Principles

- **The protocol is the source of truth.** Every operation is declared once, with zod schemas. The server routes, the SDK methods, the CLI commands, the OpenAPI document and the docs are all derived from that catalogue, so they cannot drift.
- **One interface, two transports.** `createLocalClient(dispatch)` and `createClient({ baseUrl, token })` have the same type. The CLI and the UI do not know which they have, so the whole UI can be developed and tested against an in-process host with scripted models.
- **The server calls the host, never the services.** If an operation a UI needs has no host method, the host gets one first (thin, over the services). This keeps the host the one assembly point.
- **Auth maps to the existing model.** A token resolves to an `AiCaller` and a tenant; the `access` seam and the database visibility joins do the rest. The server adds no second permission system.
- **Small and optional.** The server is a package a program opts into, built from route modules per domain (sessions, turns, files, memory, approvals, admin) that can be mounted independently.
- **Nothing hides in the UI.** Anything the UI can do, the CLI and SDK can do.

## Architecture

```mermaid
flowchart LR
  UI["apps/agent-harness-app (Tauri)"] --> SDK
  CLI["agent CLI"] --> SDK
  SDK["apps/agent-harness-client-sdk: local or remote client"] -->|REST + WebSocket| SRV["apps/agent-harness-api (Bun.serve)"]
  SDK -->|in process: dispatch| SRV
  SRV --> HOST["host handle"]
  HOST --> CORE["sessions, memory, files, models, kernel"]
  PROTO["packages/protocol: operations, schemas, errors, streams"] -.-> SRV
  PROTO -.-> SDK
  PROTO -.-> CLI
```

Layout (decided: the three deployables live under a new top-level `apps/` folder, as the owner asked; the shared library stays in `packages/`):

| Where | Name | Holds |
|---|---|---|
| `apps/agent-harness-api` | `@agent-harness/api` | The API server: the REST routes and the WebSocket generated from the catalogue, auth, uploads, `createDispatcher(host)` (the in-process entry that both transports call), the `agent-harness-api` binary (`bun build --compile`), and a kernel plugin row so a host can mount it |
| `apps/agent-harness-client-sdk` | `@agent-harness/client-sdk` | The TypeScript client: `createClient({ baseUrl, token })` over REST and the WebSocket, `createLocalClient(dispatch)`, typed methods, async-iterator streams with resume, upload helpers, typed errors. Browser-safe: it depends on the protocol package and nothing server-side |
| `apps/agent-harness-app` | `@agent-harness/app` | The Tauri v2 desktop app: a small Rust shell and a TypeScript web UI, bundling the compiled API as a sidecar |
| `packages/protocol` | `@agent-harness/protocol` | Shared by the three: the operation catalogue (zod), the error model, the message and stream types, the protocol version, the OpenAPI and JSON Schema generators. A library, not an app; it depends on core types only |
| `apps/agent-harness-cli` | `@agent-harness/cli` | The command line, built only on the SDK; one binary named `agent-harness` (`bun build --compile`) with the short name `agha` (two `bin` entries, one program); every command is written `agha <command>`. Its `serve` command runs the API app through that app's public entry, so one binary can also be the server |

Rules that follow from the layout:

- **Apps are consumers.** An app imports a package, or another app, only through its public entry: strict from day one, enforced by the public-surface guard, which is extended to scan `apps/`. Packages never import an app.
- **The SDK carries no server code.** It imports no host, storage or server module, so it bundles for a webview. The in-process client takes a `dispatch` function, and the API app provides it (`createDispatcher(host)`), so tests and UI development run the whole protocol with no network.
- **The API app is the only place that touches the host for the protocol.** Routes and socket handlers call the host handle, never the services.
- **Workspaces and guards.** The root workspaces gain `apps/*`; the literal, duplication and import guards scan `apps/*/src` too; `docs/PACKAGES.md` gets an "Apps" section; `tsconfig.base.json` maps the new names.

## The protocol

**Transport: REST for request and response, WebSocket for anything with a lifetime** (decided: some methods are REST, others WebSocket). The wire is specified in [PROTOCOL_CATALOGUE.md](PROTOCOL_CATALOGUE.md), which marks the transport of every method; the rule is:

| Transport | Used for | Why |
|---|---|---|
| **REST** (HTTP, JSON) | every stateless operation: create, get, list, update and delete of sessions, files, facts; searches and reads; starting a turn; cancelling; answering an approval; configuration, doctor, explain, models, cost, traces; **file upload and download** | scriptable with curl, cacheable, easy to retry, the natural fit for the CLI, and a raw body or stream is the right way to move bytes |
| **WebSocket** | **subscriptions and push**: following a turn's feed, watching a session or the session list, pending approvals as they are raised, host and job events | a stream has a lifetime, an ordering, a cursor and flow control, and the server must push without being asked |

Both share one contract: the same method names, the same zod schemas, the same error codes, the same auth. A method is `rest`, `ws` or both in the catalogue; a client can move a method to the other transport only by changing the catalogue, not the code.

- **REST shape.** Resource-style routes under `/v1` (`GET /v1/sessions`, `POST /v1/sessions`, `GET /v1/sessions/{id}`, `POST /v1/sessions/{id}/turns`, `POST /v1/sessions/{id}/branch`), JSON bodies, an envelope `{ ok: true, data } | { ok: false, error: { code, message, details } }`, and an HTTP status mapped from the error code. Cursor pagination, one shape for every list. Each route names its logical method (`sessions.create`), which is what the SDK, the CLI and the WebSocket use.
- **WebSocket shape.** One endpoint, `/v1/ws`; JSON text frames of four kinds: a **subscribe request** `{ id, method, params }`, its **response** `{ id, result }` or `{ id, error }` (carrying a subscription id), **notifications** `{ sub, event }` pushed for a subscription, and **control** messages (ping, unsubscribe, close); resuming is a new subscribe with `after`. Many subscriptions share one socket.
- **Streams resume.** A feed notification carries a cursor; after a reconnect the client subscribes again with `after` and misses nothing; `feed.end` closes the subscription. Start-then-follow is race free: `turns.start` (REST) returns the turn id and `turns.follow` (WebSocket) reads from cursor 0 or from `after`.
- **Bytes** move over REST: an upload is a raw-body `POST` (a new file row each time; streamed, with the size limits of the files settings), a download streams with `Range` support. No base64 on the file path.
- **Flow control and liveness.** The server watches the socket's buffered amount and pauses a feed for a slow client; heartbeats (ping and pong) detect a dead peer on both sides; the SDK reconnects with backoff and resumes every subscription.
- **Auth, one token, two doors.** REST takes `Authorization: Bearer <token>`. The WebSocket authenticates with a first message `auth.hello` (the token and the protocol version range), because a browser cannot set headers on a socket and a token must never sit in a URL; a socket that does not authenticate within a few seconds is closed. Both resolve to the same caller, tenant and access rules.
- **Errors** are the existing stable codes (`AiErrorCode`, session refusals), identical on both transports.
- **Idempotency and cancel:** a turn start takes an optional idempotency key; cancel is a method (REST), not a dropped connection. A dropped socket never cancels a turn; it only ends the subscription.
- **Versioning:** a protocol version header on REST, negotiated in `auth.hello` on the socket; the server refuses a client outside its range with a clear error; `GET /v1/meta` reports version, features (embedding, files, extractors) and the doctor summary. An OpenAPI document (REST) and a JSON Schema bundle (WebSocket messages) are generated from the catalogue and checked in.
- **Supervision:** `GET /healthz` (liveness and version) is plain REST so the Tauri shell, a service manager or a container can check the process without a token or a socket.

### Operation catalogue (first version)

The summary below is by domain; the full method list, with parameters, results, errors, access rules and the transport of each, is [PROTOCOL_CATALOGUE.md](PROTOCOL_CATALOGUE.md).

| Domain | Operations |
|---|---|
| Sessions | create, get, list, update, delete; branch from message; regenerate; edit and regenerate |
| Turns | start, follow (stream), cancel, get; feedback |
| Approvals | list pending, answer |
| Files | attach (upload), list, read (download), delete; ingest state |
| Search and memory | search history, read history, search memory, add, list, edit, remove facts |
| Models and cost | list models and offerings with prices; usage and cost per session |
| Configuration | describe, explain, doctor |
| Traces | read a turn's trace (the builder exists) |
| Meta | version, features, who am I (caller and tenant) |

## What the core still needs (track P0)

The host handle must gain methods for what has none today, each thin over the services and tested through the host: sessions list, get and update; `startTurn` and `follow` and `cancel` separate from the blocking `generate`; approvals (list, answer); regenerate, edit-and-regenerate and branch; feedback; memory admin (list, edit, remove); trace read; usage and cost. Per-call caller and tenant are parameters. The doctor and explain output already exist. This is also where a long-standing gap closes: a host-level way to follow a turn's stream.

## The server

- `Bun.serve`, one process, routes generated from the catalogue; a route module per domain.
- **Auth:** bearer tokens that resolve to a caller (id, tenant) from a small config (`tokens:` rows) or, for the desktop sidecar, a single random per-launch token passed in the environment. OIDC or other schemes can plug in later behind the same resolver. Binds to `127.0.0.1` by default. CORS is closed unless an origin is configured.
- **Lifecycle:** it owns `host.start()` and `host.dispose()`, shuts down gracefully, and on start runs stale-turn recovery so a killed process does not leave turns hanging.
- **Limits:** request size, upload size (the files settings), concurrent streams, a timeout per non-stream request.
- **Observability:** request log with the caller id and operation, never bodies; the host's events remain the place for domain events.

## The SDK

`createClient({ baseUrl, token })` and `createLocalClient(dispatch)` return the same `AgentClient` type: one method per operation, typed from the catalogue; `turns.follow` returns an async iterator that reconnects and resumes; `files.attach` accepts bytes, a `Blob` or a stream; errors are typed by code; no hidden retries on non-idempotent calls. A **conformance suite** runs every operation through both clients (in-process and over a real server on a random port) with scripted models, so the two cannot diverge.

## The CLI

`agha` (the `agent-harness` binary's short name) on the SDK, human output by default and `--json` everywhere, exit codes by error class, `--local` (in-process, using the config files) or `--url/--token`.

| Command | What |
|---|---|
| `agha serve` | start the API server (the API app's public entry; the standalone `agent-harness-api` binary does the same) |
| `agha run "prompt"` / `agha chat` | one turn with streamed output, or an interactive session; approvals asked in the terminal |
| `agha sessions ls/show/rm/branch` | list and manage sessions |
| `agha attach FILE` / `agha files ls/read/rm` | attachments, ingest state |
| `agha search QUERY` / `agha memory ...` | history and memory search and admin |
| `agha approvals ls/answer` | pending approvals |
| `agha models`, `agha doctor`, `agha explain KEY`, `agha config` | configuration and health |

It compiles with `bun build --compile` to one binary. The compile has real risks (below), so a spike comes first.

## The desktop app (Tauri v2)

- **Shape.** A small Rust shell and a web frontend. The shell starts the compiled `agent-harness-api` binary as a **sidecar** on a random `127.0.0.1` port with a per-launch token, waits for health, hands the URL and token to the webview, and stops it on exit. The frontend uses the SDK over REST and one WebSocket. Alternatives considered and set aside: stdio JSON-RPC to the sidecar (no real streaming ergonomics, nothing reusable by a remote UI) and a Rust reimplementation (no).
- **Native features** through Tauri: file dialogs and drag and drop for attachments, an OS keychain entry for credentials (the Bedrock profile or keys), notifications when an approval is waiting, a tray icon, deep links, auto-update, per-OS app data folders for the libSQL file and the file store.
- **Frontend.** React, Vite, TypeScript, TanStack Query on the SDK, a component kit such as shadcn/ui with Tailwind (a choice to confirm). Markdown rendering is sanitised: model and tool output is untrusted, and the existing data-tag escaping is not a substitute for HTML sanitising.
- **Screens, in build order:**
  1. Sessions list with search; new session with agent and model choice.
  2. Chat: streaming turns, tool calls collapsed with their inputs and outputs, status and final state, cancel, retry.
  3. Approvals inline (and as notifications), including approvals raised by sub-agents with their session linked.
  4. Attachments: drag and drop, previews, ingest state, citations that open the file at the page or slide.
  5. History and memory search with the five modes, hit cards that cite turn or file and page; memory browser (facts, edit, remove).
  6. Branching, regenerate, edit and regenerate on the timeline; sub-agent sessions as a tree.
  7. Models, prices and cost per session and per turn; usage.
  8. Settings with `explain` (where a value comes from), doctor, files and embedding setup, experimental toggles.
  9. Trace viewer for a turn (the trace builder and its provenance exist).
- **Development without a backend.** `createLocalClient` over the API app's dispatcher for a host with the fake provider and the memory store: Storybook-style screens, end-to-end UI tests (Playwright against the webview or the dev server) with scripted turns, no network and no cost.
- **Lifetime.** The sidecar lives with the app: closing the app disposes the host after cancelling or finishing turns; the next start recovers stale turns. A background service that outlives the window is a later option, not v1.

## Phasing

```mermaid
flowchart LR
  P0["P0 host completion + protocol catalogue"] --> P1["P1 server + SDK + conformance suite"]
  P0 --> P2a["P2a compile spike: bun build --compile"]
  P1 --> P2["P2 CLI"]
  P2a --> P2
  P1 --> P3["P3 Tauri shell + sidecar + UI skeleton"]
  P2a --> P3
  P3 --> P4["P4 UI features (screens 1 to 9)"]
  P4 --> P5["P5 packaging, signing, auto-update, remote mode"]
```

| Track | Scope | Rough effort with agents |
|---|---|---|
| P0 | Host methods for every missing operation, the operation catalogue (zod), error mapping, OpenAPI generation, a contract test per operation through the host | 4 to 5 days |
| P1 | Server (REST routes, the WebSocket, auth, uploads, limits, lifecycle), SDK (both clients), the conformance suite over both transports, docs | 5 to 6 days |
| P2a | Compile spike: libSQL native addon, the extractor worker, `unpdf`, `fflate` under `bun build --compile` on Windows; a hello-world sidecar the Tauri shell can start | 1 to 2 days, early |
| P2 | CLI on the SDK with `--json`, streaming chat, approvals in the terminal, the compiled binary | 3 to 4 days |
| P3 | Tauri project, sidecar lifecycle (port, token, health, restart), UI skeleton on the local client, first two screens, dev and test harness | 4 to 5 days |
| P4 | The remaining screens, each a track | 10 to 15 days, parallel |
| P5 | Installers, code signing, auto-update, a remote mode (point the UI at a server), crash reporting | 3 to 5 days |

P0 comes first, because everything depends on the catalogue and the host methods. P2a starts at once, in parallel, because it can invalidate the sidecar plan. The UI skeleton can start before P1 ends if it works against the local client.

## Decisions needed (with a recommendation)

1. **Protocol style: decided, hybrid.** REST for request and response (resource-style routes, JSON, raw-body file transfer) and a WebSocket for subscriptions and push, one contract for both, the transport marked per method in the catalogue. Open point: which methods besides the streams you want on the socket too (for example cancel and answer-approval from the chat connection); each is a one-line change in the catalogue.
2. **Frontend stack.** React, Vite, TypeScript, TanStack Query, Tailwind with shadcn/ui (recommended); Svelte or Solid are the alternatives. This is your call: it is the part you will live in.
3. **Desktop process model.** Sidecar over localhost HTTP with a per-launch token (recommended) versus stdio.
4. **Auth for a remote server.** Static bearer tokens mapped to callers first (recommended), OIDC later.
5. **Where it lives: decided.** A new `apps/` folder holding `agent-harness-api`, `client-sdk` and `agent-harness-app`. The CLI is a fourth app, `apps/agent-harness-cli` (decided). One point is left open, with a recommendation: the shared schemas in `packages/protocol`, so the SDK, the API and the app depend on one library and no app imports another app's internals.
6. **Platforms.** Windows first (this machine), macOS and Linux after the compile spike works on each (recommended).
7. **Tenancy in the UI v1.** One local user and the default tenant, with the tenant visible in settings (recommended); multi-tenant switching later.
8. **Names.** Packages `@agent-harness/api`, `@agent-harness/client-sdk`, `@agent-harness/app` and `@agent-harness/protocol`; the CLI binary is `agent-harness` with the alias `agha`, and the server binary is `agent-harness-api` (decided).

## Risks

- **`bun build --compile` and native code.** libSQL is a native addon, the extractor worker loads by module URL, and `unpdf` and `fflate` must bundle. If compile fails, the sidecar can ship as the Bun runtime plus the sources (larger, still one folder) and the CLI as `bunx`; the spike decides before any UI work depends on it.
- **WebSocket through the webview and a proxy.** Tauri's webview supports WebSocket; verify on WebView2 with long turns, large tool outputs and a sleeping laptop (reconnect and resume). Behind a reverse proxy the socket needs the upgrade and an idle timeout longer than the heartbeat.
- **Security of a local server.** Another local process could talk to the port: a random token per launch, loopback only, no wildcard CORS, token never in a URL or a log.
- **Untrusted content in the UI.** Model, tool and extracted document text is untrusted: sanitise rendered markdown, never inject HTML, open links through the shell with confirmation.
- **Credentials.** AWS profiles and keys stay in the OS keychain or the user's own AWS config, never in the repository or the app database; the sidecar gets them by environment at launch.
- **Long turns and app closing.** Defined in the lifetime rule above; recovery of stale turns at start is already built.
- **Protocol drift.** Prevented by deriving everything from the catalogue and running the conformance suite on both clients in CI.
- **Scope.** The UI is large. The first usable cut is screens 1 to 3 plus attachments; the rest follows.

## Not in the first version

A hosted multi-user service, OIDC, mobile apps, a plugin marketplace in the UI, real-time collaboration on one session, and offline sync. The remote mode (the same UI pointed at a server) is in P5; the rest comes after.

## Acceptance

One scripted flow that passes on both clients, from the CLI and from the app's end-to-end test: create a session, attach a PDF, send a message, stream the answer, approve a tool call, search for a sentence on page 3 and open the cited page, branch from the answer, and see the cost; then close the app, reopen it, and find the session, files and search index intact.
