# Auth: API tokens and who is calling

The `auth` seam turns a bearer token into the caller it stands for: an `AiCaller`, a tenant and the scopes the token carries. It answers the question of the API server ("who is calling?"); it is not a second permission system. The host's methods keep taking a caller: authentication happens at the door, and the `access` seam and the database visibility joins decide the rest ([AGENT_SESSIONS.md](AGENT_SESSIONS.md)). The plan and the decisions are in [specs/AUTH_AND_SECRETS_PLAN.md](specs/AUTH_AND_SECRETS_PLAN.md); this page describes what is built (track A0: no API server asks for it yet, scopes are carried and not yet enforced, and there is no CLI).

Outbound keys (a provider key we must send to someone else) are a different problem, the `secrets` seam: a token is **hashed** because we only compare it, a provider key can never be hashed because we must send it.

## The token

```
agha_<id>_<secret>
```

- `id`: 12 random letters and digits. Public: it is the primary key of the row, what a list shows and what the lookup uses. Never the reserved word `launch`.
- `secret`: 32 random bytes in base64url (43 characters). Shown once, at creation, and never stored.

`newApiToken()` makes one, `parseApiToken(text)` returns `{ id, secret }` or null when the shape is wrong (it never throws: a caller may send anything). All of it is in `@agent-harness/plugin-auth` (`packages/plugin-auth/src/Token.ts`).

## Hashing and the pepper

`secret_hash` is `HMAC-SHA-256(secret, pepper)` in hex (`hashTokenSecret`). A token is high-entropy random, so a fast keyed hash is right and a slow password hash would add cost with no benefit. The **pepper** is a server-side key that is not in the database, so a stolen database cannot be used to forge a token. Lookup is by `id`, then a constant-time compare (`verifyTokenSecret`: `timingSafeEqual` on two digests of equal length). A token that names an unknown id costs the same as one with a wrong secret.

The pepper is an ordered list of versions, `{ version, value }`, given by an async function the seam is built with:

| Source | When |
|---|---|
| the option `peppers` (a function, from code) | always wins; a test or a program supplies its own |
| `pepperRef`, through the `ISecretStore` of the `secrets` seam | when a secrets store is mounted |
| `pepperRef` as `secret:env:NAME`, the variable read directly | no store mounted |
| the default `pepperRef` | `secret:env:AGENT_HARNESS_TOKEN_PEPPER` |

`pepperRef` is one reference, or a list `[{ version: 2, ref }, { version: 1, ref }]`, newest first. **New tokens are signed with the first version; verification tries every version**, so a rotation is: add the new pepper in front, wait until the old tokens are replaced or no longer matter, then remove the old one. A row records the `pepper_version` it was made with.

With no pepper, the `database` and `static` authenticators **refuse to start**: `createHost` fails with a `SecretError` (`secret_not_found`) whose message names the reference (`the token pepper secret:env:AGENT_HARNESS_TOKEN_PEPPER is not set`), never a value. `host.doctor()` also warns when the pepper goes missing later.

## The authenticators

`IAuthenticator` and `IAuth` are the port (`@agent-harness/sessions/auth/Authenticator`). The chain `Auth` is the `IAuth` of the seam: **the first authenticator that recognises the credential decides**, in the order `launch`, `static`, `database`. A token that none recognises (a wrong shape, a prefix that is not `agha_`) is `auth_invalid`: never a fall through to the next authenticator and never anonymous. An authenticator answers `{ ok: true, caller, tenant, scopes, tokenId, by }` or `{ ok: false, code, message }`; the codes are `auth_invalid`, `token_expired` and `token_revoked`, and a message never says which part of the token was wrong.

| Authenticator | Recognises | What it does |
|---|---|---|
| `launch` | the id `launch` | the per-launch token of the desktop sidecar: the whole token (`agha_launch_<secret>`) is in the environment variable `launch.tokenEnv`, read at each use and compared in constant time. Caller `{ id: launch, kind: user }`, the configured `launch.tenant`, scopes `*`. An empty variable refuses everything |
| `static` | an id listed in `static` | rows from a plugins file, held as hashes; for a small deployment or a container. Compared under every pepper version; `expires_at` honoured |
| `database` | any other well-formed id | the `api_tokens` table (below): revocation and expiry, and `last_used_at` written at most once a minute per token |

**The chain can be extended.** `Auth.addAuthenticator(authenticator)` (and `AuthService.addAuthenticator`) appends one authenticator after the others and returns a function that removes it. The first authenticator that recognises a credential still decides, so an added one is asked last. A seam that was given a prebuilt `IAuth` has no chain: the call throws. The only user today is the `stress-door` authenticator of the plugin `plugin-providers/StressDoor`. It accepts one token that the plugin mints at each engine start, with the fixed id `StressDoor01`. Caller `{ id: stress-driver, kind: service }`, scopes `*`, `by: stress-door`. Only the profiles `stress-mock` and `stress-mock-wide` mount it. See [PLUGINS.md](PLUGINS.md).

A static row is `{ id, hash, caller: { id, name?, kind }, tenant, scopes, expires_at? }`. `hash` is the line `hashStaticToken(token, pepper)` prints, `hmac:v1:<64 hex digits>` (a CLI command will call it). A row whose hash is not that line is **refused when the options are parsed**, with a plain token (`agha_...`) named as such.

Scopes are returned as the token carries them (`sessions:read`, `turns:run`, `files:write`, `tokens:admin`, `*`, ...). The plan is that each protocol method declares the scope it needs and the effective permission is the **intersection** of scopes and the caller's access policy (a token only narrows). **Enforcement per method is a later track**: nothing checks a scope yet.

**Events by type.** `events.subscribe` and `events.read` need `events:read` and, for each event type a pattern can match, the scope of that type (`EVENT_TYPE_SCOPES` in `packages/protocol/src/Scopes.ts`; the table is in [PROTOCOL.md](PROTOCOL.md), "Scopes"). A token with only `events:read` therefore gets only the types that need no other scope (`host.restarting`, the plugin metadata); a token with `*` keeps everything. This narrows tokens that used to hold `events:read` alone and asked for `**`: they now ask for the types their scopes cover. Besides the scope, the host fails closed on an event with no session and no project: only the deployment-wide types (plugin metadata, `host.restarting`), the `owner_id` named in the event and an operator are told of it.

## Failure counting and lockout

In memory, per source address and per token id, over a sliding window (default 10 failures in 5 minutes; the row option `lockout: { failures, windowSeconds }`). A key that used its failures is refused `auth_invalid` for the rest of the window **without running any authenticator** (no lookup, no hashing). Only `auth_invalid` counts: an expired or revoked token had the right secret. Time is the clock seam, so a test moves it by hand. The counts are per process and a restart forgets them. A consequence to know: ten wrong secrets against one token id lock that id out for the window, whoever sends them.

## Audit events

Every attempt and every token change is an event on the host event stream, `host.onEvent` with `kind: "audit"` and `event`:

| `event.kind` | Fields (never the token or the secret) |
|---|---|
| `auth.succeeded` | `at`, `by`, `tokenId` (null for the launch token), `callerId`, `tenant`, `source` |
| `auth.failed` | `at`, `code`, `tokenId` (when the shape was right), `source`, `lockedOut` |
| `token.created` | `at`, `tokenId`, `tenant`, `callerId`, `createdBy`, `scopes` |
| `token.revoked` | `at`, `tokenId`, `tenant`, `revokedBy` |

`token.created` and `token.revoked` are sent after the unit has committed. The kinds are `AuthAuditKind`.

## The table `api_tokens`

One row per token: `id` (primary key, the public id), `tenant`, `caller_id`, `caller_kind`, `caller_name`, `name`, `secret_hash`, `pepper_version`, `scopes` (a JSON list), `created_by`, `created_at`, `last_used_at`, `expires_at`, `revoked_at`. Index `ix_api_tokens_caller (tenant, caller_id)`. The port is `IApiTokens` (`apiTokens` on the unit of work): `create`, `getForAuth(id)` (the only method that returns the hash, used by the authenticator), `list(tenant, { callerId? })` (metadata only), `touch(id, at)` and `revoke(id, at)`. See [STORAGE.md](STORAGE.md). The model API limits are four more nullable columns: `requests_per_minute`, `max_output_tokens`, `allowed_models` (JSON) and `daily_usd` (see "Model API seam").

## The seam and the host

Mount it with a plugins row or the host option, never both:

```yaml
- id: auth
  module: "@agent-harness/plugin-auth/Auth"
  options:
    database: true
    static: [{ id: Ab12Cd34Ef56, hash: "hmac:v1:<hex>", caller: { id: ci, kind: service }, tenant: acme, scopes: ["sessions:read"] }]
    launch: { tokenEnv: AGENT_HARNESS_LAUNCH_TOKEN, tenant: default }
    pepperRef: "secret:env:AGENT_HARNESS_TOKEN_PEPPER"
```

```ts
import { createHost } from "@agent-harness/host";

const host = await createHost({ plugins: "config/plugins.yaml", auth: { database: true } });
```

`createHost({ auth })` takes the row's options or an `IAuth` you built. The kernel key is `auth` (`IAuthService`); `liveAuth(ctx)` reads the chain as it is now.

| Host method | What |
|---|---|
| `host.authenticate(credential)` | the chain, with the host's unit for the database authenticator; a refusal is a value. No `auth` seam: throws `auth_not_configured` |
| `host.createApiToken({ actor, name, callerId, callerKind?, callerName?, scopes, expiresAt? })` | `actor` is `{ caller, tenant }` (an `IAuthResult` is one) and must administer the tenant (`canAdminTenant`); the token is made in the **actor's tenant**. Returns `{ token, record }`: the plaintext token is in this answer once and nowhere else |
| `host.listApiTokens({ actor })` | the actor's tenant's tokens as metadata, never the hash. Tenant admin |
| `host.revokeApiToken({ actor, tokenId })` | revokes at once: the next call with it is `token_revoked`. A token of another tenant is `token_not_found` |

A caller who does not administer the tenant is refused `token_admin_required`; a token method without a database authenticator is `auth_not_configured` (`AuthError`, with a `code`). `host.describe().auth` lists the authenticators in order (or `none`); `host.explain("auth")` says who provided the seam; `host.doctor().auth` has the authenticators, whether the pepper is set, and the host tenant's tokens by status (`active`, `expired`, `revoked`: counts only). Its warnings: the database or static authenticator with no pepper, static rows past `expires_at`, a launch variable that is empty.

## Bootstrap

Nothing is issued over the wire before an admin token exists. The first admin token is made in local mode, straight into the database (a CLI command, `agha tokens create --admin`, is planned: it is a later track, so today a program calls `host.createApiToken` with an actor its access policy lets administer the tenant). The desktop app uses the launch token. Static rows serve a container that has neither.

## Model API seam

`host.modelApi` is the one object the `/api/v1/ai` routes call, so a route holds no storage and no provider knowledge. It is a thin layer over the host's `AiClient` (`packages/host/src/ModelApi.ts`): there is no second provider path, and the main chat request is not touched. Its methods are `chat`, `responses`, `messages`, `embeddings`, `rerank`, `decide` (for `/decisions` and `/systemone`), `listModels`, `modelEndpoints`, `generation` and `generationContent`. Each takes the request and a context `{ caller, tenant, tokenId, scopes, limits, signal }` from `host.authenticate`.

**The scope.** A call needs the `ai:<category>` scope of its kind, `ai:*`, `models:call` or `*` ([AI_API.md](AI_API.md)); a token with none is refused (403). The scope is `Scope.ModelsCall` in `packages/protocol/src/Scopes.ts`.

**Token limits.** A database token may carry limits, each optional (null: no limit on that axis; a token with none is unlimited, as are the static and launch credentials). They are columns of `api_tokens` and fields of `IAuthResult.limits`:

| Limit (column) | Meaning | Refusal |
|---|---|---|
| `requestsPerMinute` (`requests_per_minute`) | a token bucket per token id, in memory (`RateLimiter`) | `rate_limited`, 429, `retryAfterSeconds` |
| `allowedModels` (`allowed_models`, JSON) | card ids or patterns (`*` is any run of characters); also filters `/models` | `model_not_allowed`, 403 |
| `maxOutputTokens` (`max_output_tokens`) | the most output tokens one call may ask for | `output_limit_exceeded`, 400 |
| `dailyUsd` (`daily_usd`) | the most USD the token spends in a UTC day, read from its own records | `daily_spend_reached`, 402 |

The checks run in that order before any call, so a refused call sends nothing to a provider. `createApiToken` takes the limits as `limits`.

**The record.** Every call gets a generation id (`gen-<uuid>`, `GENERATION_ID_PREFIX`) and leaves one `ModelApiRecord`: kind, model, provider, prompt, completion, cached and reasoning tokens, cost, latency, finish reason, status, the token id as attribution and the purpose `api` (`API_PURPOSE`). `generation(id)` answers the spec's `GenerationResponse` and `generationContent(id)` the `GenerationContentResponse` (the request and answer bodies, kept unless `keepBodies` is off). An unknown id, another token's, or another tenant's is `generation_not_found` (404). The records sit behind the port `IModelApiRecords`; the default keeps the newest 5000 in memory.

**Responses and messages.** No provider reads these shapes, so the seam converts the text subset to a chat request and the chat result back. A field that changes what the model does and cannot be carried (tools, reasoning, non-text input, streaming) is refused `invalid_request` (400) naming the fields; a pure hint (`metadata`, `store`, `user`, ...) is dropped and returned in `dropped`. Nothing required is dropped silently. A chat stream is real: the client's deltas become chunks and the stream ends with a usage chunk.

## What is not built yet

Scopes enforcement on the protocol methods, the `tokens.*` and `whoami` methods, the CLI (`agha tokens create|ls|revoke|hash`), the tokens screen, the `jwt`/`oidc` authenticators, and closing a connected WebSocket on revocation. They need the API server ([specs/SDK_CLI_API_UI_PLAN.md](specs/SDK_CLI_API_UI_PLAN.md)).

The model API seam keeps its records in memory (a restart forgets them and the daily spend), has no durable ledger table yet, and has no CLI or screen to set a token's limits. The routes are served ([API_SERVER.md](API_SERVER.md), "The model API").

## Session access by project role

The shipped policy, `OwnerOnly`, lets a caller see and run only their own sessions of their tenant. `ProjectTeam` (`packages/sessions/src/Access.ts`) adds the project role for a session bound to a project, through `canViewIn`, `canRunIn` and `canAdminIn` (the action x role table is in `docs/PROJECTS.md`, "Session access by project role"). It is off by default: the host mounts it only with `HostOptions.projectRoles` (the setting `access.project_roles`); a policy given as `access` wins. No schema change.

- **One resolver.** `sessionAccess(env, caller, session, action)` (`sessions/services/Support.ts`) is the single place that answers. It reads the session's project binding and the caller's role once, asks the policy's `...In` check (or the plain `canView`/`canRun`/`canAdmin` when the policy has none), and lets a sub-agent follow its root for View. Direct `env.access.canView(` calls elsewhere are a guard failure (`tests/guards/SessionAccessResolver.test.ts`).
- **The host door.** The doors that are not a session service (watches, streams, the event log, notifications) ask `canViewSession(host, env, caller, session)` (`host/methods/SessionAccess.ts`): the host's tenant plus `sessionAccess`. A watch therefore cannot disagree with a read.
- **404, not 403.** A session the caller may not view is `session_not_found`, so existence is not leaked; only a viewer who lacks Run or Admin gets `session_forbidden`.
- **Listing.** `visibility(caller)` has a `projects` axis (project id to role) that the listing puts in its query (docs/AGENT_SESSIONS.md, section 9).
