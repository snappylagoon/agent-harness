# @agent-harness/client-sdk

The browser-safe TypeScript client of the Agent Harness API. One `AgentClient` type has a typed
function per protocol method, over the network (`createClient`) or over an injected dispatch
(`createLocalClient`); a second client, `createAiClient`, covers the model API. The full API guide
is [docs/CLIENT_SDK.md](../../docs/CLIENT_SDK.md).

It imports no React, Node or Bun runtime, no engine source and no private workspace package. It
needs only `fetch` (and `WebSocket` for streams), `@agent-harness/protocol` and the types of
`@agent-harness/openrouter` at source time, and `zod` at runtime. Both workspace packages are
inlined into the release, so an installed package resolves nothing else of this repository.

## Entrypoints

Every explicit entry is installable browser-safe ESM with complete declarations:

| Export | Runtime | Purpose |
|---|---|---|
| `.` | browser-safe | `createClient` (REST and WebSocket), `createLocalClient` (injected or in-process dispatch), `createAiClient`, `AgentError`, the protocol constants and helpers the client re-exports, and the `AgentClient`, `MethodParams`, `MethodResult`, `ChatRequest`, `ChatResult` and stream types. |
| `./testing` | browser-safe | `createFakeLocal(script, streams?, options?)`, `fail`, `Failure` and the fake dispatch types for tests and demo mode with no server or model. |

```ts
import { createClient, createLocalClient, type AgentClient } from "@agent-harness/client-sdk";
import { createFakeLocal } from "@agent-harness/client-sdk/testing";

const sdk: AgentClient = createClient({ baseUrl: "http://127.0.0.1:8787", token });
const local = createLocalClient(async () => ({ ok: true, data: { items: [], next_cursor: null } }));
const fake = createFakeLocal({ "projects.list": { items: [], next_cursor: null } });
```

The source package's `./*` `repo` export is for in-repository development only; the released
manifest exposes `.` and `./testing` and nothing else.

## Release

`bun scripts/ClientSdkRelease.ts [out]` (or `export async function releaseClientSdk(out)` in
`scripts/ClientSdkRelease.ts`) writes the installable package to `dist/sdks/client-sdk` by default:

| Path | Purpose |
|---|---|
| `package.json` | `type: "module"`, explicit `exports` for `.` and `./testing` (`types` + `default`), dependency `zod` only. No `@agent-harness/*` dependency, no `workspace:` range and no `./*` wildcard. |
| `index.js`, `testing/index.js`, `chunks/` | The minified browser-safe ESM bundles. Protocol is inlined; `zod` is the only runtime external and is declared as a dependency. No React, Bun, Node or server runtime imports remain. |
| `index.d.ts`, `testing/index.d.ts`, `*.d.ts`, `_vendor/` | Complete portable declarations. Protocol and OpenRouter declarations are inlined under `_vendor/` and relative specifiers point at shipped sibling files, so consumers typecheck with no `repo` condition, `paths` mapping or workspace package. |
| `README.md` | This guide. |

The producer verifies the Bun build metafile and the written result: only client SDK, protocol and
type-only OpenRouter sources may be bundled, only declared published packages may stay external,
every runtime export of `.` and `./testing` must remain, and no unpublished import, React, Bun/Node
runtime or engine source may appear. `tests/scripts/ClientSdkRelease.test.ts` installs the release
into an isolated consumer outside the repository with only `zod` and checks both TypeScript
resolution and local, remote and fake runtime calls.

## Rules

- Import through `.` or `./testing`; do not rely on the source-only `repo` wildcard in a consumer.
- Keep the client browser-safe: no React, Bun, Node builtins, ORM or engine source.
- Treat the protocol and OpenRouter shapes as inlined into the release; do not add them as runtime
  dependencies of the installed package.

## Wave 11B lifecycle

The network transport imports the explicit browser-safe protocol transport entry.
A connection moves idle → opening → ready; close ends it permanently. Endpoint
replacement cancels an opening attempt and fences late frames from the old socket.
A shared socket keeps sibling streams alive when one setup is cancelled. Pending
setup requests have a bounded response wait and send `{ctl:"cancel",id}` on abort
or timeout. Closing an admitted stream sends unsubscribe and releases its owner.
After access loss the stream drops queued events and reports the server error.
Reconnect keeps existing bounded backoff and resumes after the received cursor;
queue overflow retains the existing gap marker, which requires consumer refetch.
These are transport cursors, not Wave 11A durable permission-bound storage cursors.

Focused offline checks for Astra, from the Harness root:

```sh
bun test apps/agent-harness-api/tests/Wave11BWebSocket.test.ts sdks/agent-harness-client-sdk/tests/Wave11BWebSocket.test.ts
```

Abort signals are cooperative. They do not roll back completed business writes.
Host machine credentials, tenant admission and session policy remain server-owned.

Endpoint rebinding preserves a cursor for the same authenticated tenant and caller.
It clears buffered events while reconnecting and rejects a different identity;
create a new client for an intentional account or tenant switch. Tokens may rotate
for the same identity. The SDK never maps Genspire login tokens to Harness machine
credentials.

Malformed subscription admission replies send cancellation by request ID before
reporting `bad_response`, including when sibling streams keep the socket open.
Terminal authorization failures discard buffered events and surface the error
first, whether they arrive on a live stream, during reconnect authentication, or
when the replacement subscription is authorized. Ordinary transient network
reconnects retain buffered delivery and cursor behavior.
