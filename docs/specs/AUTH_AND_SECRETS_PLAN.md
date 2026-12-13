# Auth and secrets: plan

Status: partly built. Built and merged: the contract (`IAuth`, `ISecretStore`, the seam keys and error codes); S0 (Part B: the `secrets` seam, the `env` and `file` providers, the redactor and its wiring, secret-typed config fields, the S3 adoption, `doctor` and `explain`; see [../SECRETS.md](../SECRETS.md)); S1 (the encrypted store: tables, AES-256-GCM, wrapped data keys, rotation, the write-only host methods, conformance on three databases; see [../SECRETS_STORE.md](../SECRETS_STORE.md)); and A0 (the `auth` seam: token format and hashing, pepper with rotation, `api_tokens`, the database, static and launch authenticators, failure counting and lockout, audit events, the host methods; see [../AUTH.md](../AUTH.md)). The `db` provider is wired into the host's secret store (`secret:db:name` resolves through the seam, with the master key from `secretMasterKey` or `AGENT_HARNESS_MASTER_KEY`). Pending: the MCP references (no `IMcpEndpoints` implementation exists to adopt). Not built: scopes enforcement and the `tokens.*` and `whoami` methods and CLI (A1), OIDC and JWT (A2), per-call provider keys (S2), and hooks with secrets. Two seams, `auth` and `secrets`, so that (1) the API server can tell who is calling and (2) a deployment, a tenant or a person can supply their own provider keys without those keys sitting in a file, a log or a trace.

The rules of the repository apply: `AGENTS.md` (naming, short tests, visible commands), the host-only principle of `docs/HOST.md`, the tenant and visibility model of `docs/AGENT_SESSIONS.md`, the public-surface rules of `docs/PUBLIC_API.md`, and the protocol and plan in `docs/specs/PROTOCOL_CATALOGUE.md` and `docs/specs/SDK_CLI_API_UI_PLAN.md`.

## Two problems, two answers

"Store the key hashed" is right for one of them and impossible for the other.

| | **Inbound: who is calling us?** | **Outbound: a key we must send to someone else** |
|---|---|---|
| Examples | an API token for the server, the desktop's launch token | a Bedrock or OpenAI key, S3 credentials, an MCP header token, a hook's webhook secret, a person's own key |
| Do we need the value back? | **No.** We only compare what the caller presents | **Yes.** We must send the real value to the provider |
| So | **Hash it.** Store only a hash; show the token once at creation | **Never hash it** (a hash cannot be sent). Either keep it **out of storage** (a reference to an environment variable, a file, the OS keychain, a cloud secret manager) or store it **encrypted** with a key kept elsewhere |
| Seam | `auth` | `secrets` |

## What exists today

| Piece | State |
|---|---|
| Caller and tenant | `AiCaller { id, name, kind: user | service }` per call, a tenant per session, the `access` seam (owner-only by default), the `tenant` seam; nothing authenticates a caller, the host trusts what it is given |
| Secrets by reference (design) | `AgentSpecMcp` names credentials by reference (`headerRefs`, `token_ref`; "never the secret: the spec is stored in the session database") and an `IMcpEndpoints` interface resolves them; **no store behind it exists** |
| Environment names | the files seam takes `accessKeyIdEnv` and `secretAccessKeyEnv`; the CLI harness adapter passes only an allow-list of environment variables to a CLI process (`harness/cli/Environment.ts`) |
| Provider credentials | Bedrock uses the ambient AWS chain or a named `connection.profile` (nothing in the file); Ollama needs none |
| Leak guards | a read-deny list of credential files for the own loop's file tools (`tools/Builtin.ts`); the screen seam and tool-result redaction exist for text; **no registry of secret values to scrub** from logs, traces, feeds, errors or tool output |
| Missing | an API token table, token verification, an encrypted secret store, secret references in plugin and provider rows, a plaintext-in-config check, per-tenant and per-user keys |

## Principles

- **Reference, don't embed.** A row, a spec or a setting names a secret (`secret:env:OPENAI_API_KEY`); it never contains the value. A field typed as a secret **refuses** a plaintext value unless a development flag allows it, and `doctor` warns when it is on.
- **Resolve late, forget early.** A secret is read at the moment of use, held in memory only for the call, never cached across tenants and never put in a stored record.
- **Write-only through the API.** No method returns a secret's value. Lists show names and metadata.
- **Everything that resolves is scrubbed.** Every secret value that has been resolved is registered with a per-process redactor that the screen seam, the feed, the trace, hook payloads, error messages and tool results pass through.
- **A token can only narrow.** A token's scopes intersect with what the caller's access policy already allows; a token never grants more.
- **Auth maps to the model that exists.** A token resolves to an `AiCaller` and a tenant; the `access` seam and the database visibility joins do the rest. No second permission system.
- **Small seams, plugins behind them,** following the clock and files seams.

## Part A: the `auth` seam

### What it does
`IAuthenticator.authenticate(credential)` returns `{ caller, tenant, scopes, token_id }` or a typed refusal. The API server calls it for every REST request (bearer token) and for the WebSocket's first message (`auth.hello`); the in-process client in local mode skips it (the process is the trust boundary, the CLI chooses the caller).

### Token format and storage
- A token looks like `agha_<id>_<secret>`: a public **id** (short, random) and a **secret** (32 random bytes, base64url). Only the id is ever shown again.
- Table `api_tokens` (snake_case): `id`, `tenant`, `caller_id`, `caller_kind`, `caller_name`, `name`, `secret_hash`, `pepper_version`, `scopes`, `created_by`, `created_at`, `last_used_at`, `expires_at`, `revoked_at`. Index on `id`; index on `(tenant, caller_id)`.
- `secret_hash` is **HMAC-SHA-256 of the secret with a server pepper** (the pepper comes from the secrets seam). A token is high-entropy random, so a fast keyed hash is right; a slow password hash adds cost with no benefit. Lookup by id, then a **constant-time** compare. A stolen database alone cannot be used to forge a token, because the pepper is elsewhere.
- Pepper rotation: rows record the pepper version; both versions verify during a rotation window.

### Authenticators (plugins behind the seam, tried in order)
| Authenticator | What |
|---|---|
| `database` | the `api_tokens` table above; revocation and expiry; `last_used_at` updated at most once a minute |
| `static` | tokens listed in a plugins file **as hashes**, never plaintext (for a small deployment or a container); `agha tokens hash` prints the line to paste |
| `launch` | the desktop sidecar's single per-launch token from the environment, constant-time compared, valid for this process only |
| `jwt` / `oidc` (later) | validate a signed token against a JWKS; map claims (subject, tenant, roles) to caller, tenant and scopes |

The first authenticator that recognises the token's shape decides; an unknown or invalid token is a refusal, not a fall through to anonymous. There is no anonymous access unless a deployment opts in for loopback development.

### Scopes
A token carries a list such as `sessions:read`, `sessions:write`, `turns:run`, `files:write`, `memory:admin`, `tokens:admin`, `*`. Each protocol method declares the scope it needs (the catalogue already records the access rule of every method). The effective permission is the **intersection** of scopes and the caller's access policy.

### Lifecycle and abuse
- Creation returns the plaintext token once. Tokens have an optional expiry. Revocation is immediate (checked on every call; a connected WebSocket is closed with a clear code).
- Failures are counted per source address and per token id with backoff and a lockout window; every attempt is an audit event (`auth.succeeded`, `auth.failed`, `token.created`, `token.revoked`) on the host event stream and in the trace, never including the token.
- **Bootstrap:** local mode has no network, so `agha tokens create --admin` writes the first admin token straight to the database. The desktop app uses the launch token; nothing is issued over the wire before an admin token exists.
- No passwords and no user accounts in v1: tokens issued by an admin, then OIDC for people.

### Protocol, CLI and UI
Methods `tokens.create`, `tokens.list`, `tokens.revoke` (tenant admin) and `whoami`; error codes `auth_required`, `auth_invalid`, `token_expired`, `token_revoked`, `forbidden_scope`; CLI `agha tokens create|ls|revoke|hash`; a tokens screen in the app.

## Part B: the `secrets` seam

### References
A secret is named by a reference string:

| Reference | Resolved by |
|---|---|
| `secret:env:NAME` | the environment variable (the existing `*Env` fields become aliases of this) |
| `secret:file:/path` | a file's contents, trimmed (a container or Kubernetes secret mount) |
| `secret:db:name` | the encrypted store below, by name, in the caller's scope |
| `secret:keychain:service/account` | the OS keychain (via the desktop shell, see below) |
| `secret:aws-sm:...`, `secret:vault:...` (later) | a cloud secret manager |

`ISecretStore.resolve(ref, scope)` returns the value or null, where `scope` is `{ tenant, caller? }`. Providers are plugins; the first provider that handles the scheme resolves it.

### Where a reference is used
Provider connections (an `api_key` field in a provider row's `connection`), the S3 file store, MCP header refs and `token_ref`, hook handlers (a command's environment, an HTTP hook's headers), a future OCR or extraction provider, and the auth pepper. The plugin and provider row schemas mark such fields as `secret`; the config loader enforces the no-plaintext rule and `doctor` lists every reference and whether it resolves (never the value).

### The encrypted store (`secret:db:`)
- Table `secrets` (snake_case): `id`, `tenant`, `scope` (`tenant` or `user`), `owner_id`, `name`, `ciphertext`, `nonce`, `key_version`, `created_by`, `created_at`, `rotated_at`, `last_used_at`. Unique on `(tenant, scope, owner_id, name)`.
- **AES-256-GCM** with a random nonce per value. A per-tenant **data key** is stored **wrapped** by a **master key** (the key-encryption key) that is **not in the database**: v1 reads it from a reference (`secret:env:AGENT_HARNESS_MASTER_KEY` or a file); a KMS can replace it later without changing the table. The GCM **additional data** binds a ciphertext to its tenant, scope and name, so a row copied to another tenant does not decrypt.
- Master-key rotation re-wraps the data keys (cheap); a secret's own rotation writes a new value and version.
- The API can **set, delete and list names**; it can never read a value back. The store is unavailable (a typed error) rather than falling back to plaintext when the master key is missing.

### Bring your own key (the "users use their own keys" case)
- Scopes: **deployment** (config), **tenant** (an admin sets it) and **user** (the caller sets it for themselves).
- Each provider row carries a `key_policy`: `deployment_only`, `tenant` or `user_allowed`; resolution order for a call is user, then tenant, then deployment, limited by the policy.
- The provider binding must therefore resolve credentials **per call**, from the call's caller and tenant, instead of once at construction (the client already learned not to cache bindings forever; credentials follow the same rule). The usage record notes **which scope paid** (`key_scope`: deployment, tenant, user), never the key.
- Calls made by a service caller or a background loop use the deployment or tenant key only.

### Not leaking
- **Redactor.** Every resolved value is registered (by value, with its reference name) and replaced by `[secret:name]` in the screen seam, the feed, the trace, hook payloads, thrown error messages, tool results and logs. Short or low-entropy values are refused as secrets in the first place (an 8-character "key" is a misconfiguration, not a secret).
- **Config and diagnostics.** `explain`, `doctor`, `describe` and the plugin-row views print references, never values; resolution failures say which reference failed and never what was found.
- **Child processes.** The CLI harness environment stays an allow-list; a secret reaches a CLI process only by an explicit reference in that harness's row. A hook command gets only the variables its row lists.
- **Tools and prompts.** The own loop's file and shell tools keep denying credential files; resolved secrets are never placed in a prompt, a summary, a memory fact or an extraction.
- **Transport.** `secrets.set` is refused over a plain HTTP or WS connection unless it is loopback.

### The desktop app
The Tauri shell keeps user-entered keys in the **OS keychain** (Windows Credential Manager, macOS Keychain, Secret Service) and hands them to the sidecar at launch as environment variables, so the sidecar needs only the `env` provider. Keys a person wants to **share across devices or with a team** go through `secrets.set` to the encrypted store of a remote server instead.

## Threats and what answers them

| Threat | Answer |
|---|---|
| A database dump or backup leaks | tokens are hashed with a pepper that is not in the database; secrets are ciphertext under a key that is not in the database; both are bound to their tenant |
| A secret appears in a log, trace, feed or error | the redactor; references only in config output; `[secret:name]` in text |
| A prompt injection tries to make the model reveal a key | secrets are never in prompts; a tool result that echoes one is redacted; file tools deny credential locations |
| A malicious or careless hook or command exfiltrates | hooks come only from deployment config; a command gets an allow-listed environment; an HTTP hook sends only to allow-listed URLs, after screening |
| One tenant reads another's secret or token | everything is keyed by tenant; GCM additional data; the access seam; tokens carry their tenant |
| Timing attacks on a token | constant-time comparison; lookup by id, not by secret |
| A token is replayed or guessed | 256-bit secrets; expiry and revocation; failure counting and lockout; never in a URL |
| The master key leaks | **not defended**: whoever holds the master key and the database can decrypt; the answer is key storage (a keychain, a KMS, file permissions) and rotation |

## Phasing

```mermaid
flowchart LR
  S0["S0 secrets seam: refs, env and file providers, redactor, typed config fields, adopt in S3 and MCP refs"] --> S1["S1 encrypted store: table, AES-GCM, wrapped data keys, rotation, conformance on 3 databases"]
  S0 --> A0["A0 auth seam: token format, api_tokens, database, static and launch authenticators, audit events"]
  A0 --> A1["A1 scopes on the catalogue, token methods, CLI, lockout"]
  S1 --> S2["S2 BYOK: per-call credentials in provider bindings, key_policy, key_scope in usage"]
  A1 --> A2["A2 OIDC and JWT; keychain and cloud secret managers; UI screens"]
```

| Track | Scope | Rough effort with agents |
|---|---|---|
| S0 | `ISecretStore`, reference parsing, `env` and `file` providers, the redactor wired into the screen, feed, trace and errors, `secret`-typed fields with the no-plaintext rule, `doctor` and `explain` output, move the S3 `*Env` fields and the MCP refs onto it | 4 to 5 days |
| A0 | `IAuthenticator`, token format, `api_tokens` and its port and repository on the three databases, `database`, `static` and `launch` authenticators, pepper handling, constant-time compare, audit events, the seam and the host option | 4 to 5 days |
| S1 | `secrets` table, AES-256-GCM, wrapped data keys, master-key reference, rotation, write-only methods, conformance on libSQL, SQLite and PostgreSQL | 4 days |
| A1 | scope declarations on every catalogue method and their enforcement, `tokens.*` and `whoami`, CLI `agha tokens`, failure counting and lockout | 3 to 4 days |
| S2 | credential resolver in the provider bindings (per call), `key_policy`, `key_scope` on usage records, tests with two tenants and a user key | 4 to 5 days |
| A2 and later | OIDC and JWT, the keychain bridge in the desktop shell, a cloud secret manager provider, the tokens and API keys screens | later |

A0 gates the API server (P1 of the SDK plan); S0 gates hooks with secrets and the S3 and MCP adoption.

## Decisions needed (with a recommendation)

1. **Token hashing.** HMAC-SHA-256 with a server pepper (recommended); plain SHA-256 or a slow password hash are the alternatives, neither needed for random tokens.
2. **Master key source in v1.** A reference (environment variable or file); the desktop keychain and a KMS later (recommended).
3. **Secret scopes.** Deployment, tenant and user, with a per-provider `key_policy` (recommended); a session scope is not needed.
4. **Plaintext in config.** Refused for `secret` fields by default, a development flag to allow, `doctor` warning when on (recommended).
5. **Existing `*Env` fields.** Keep as aliases of `secret:env:` so current files keep working (recommended).
6. **People and passwords.** No accounts or passwords in v1: admin-issued tokens, then OIDC (recommended).
7. **Token prefix.** `agha_` (recommended, matches the CLI name) so scanners and humans recognise it.
8. **Where the tables live.** Follow the existing pattern: ports in `sessions`, Mikro implementations in `storage`, tables `api_tokens` and `secrets` (recommended for v1, even though they are not session concepts); a separate access store can come later.

## Risks

- **A single compromise of the host defeats the encryption.** Stated plainly in the threat table: this protects data at rest and in transit, not a process an attacker controls.
- **Per-call credentials touch the model client.** The binding layer takes a resolver; this is a change to a hot path and needs the same care as the earlier binding-cache fix.
- **The redactor is best effort.** It catches values it has seen; a secret transformed by a tool (base64) is not caught; the real defence is not putting secrets where a model or a tool can reach them.
- **Rotation is operational.** The pepper and master key rotation procedures need a runbook and a test.
- **OIDC varies by provider.** It is later, and isolated behind the authenticator interface.

## Not in the first version

User accounts and passwords, a hosted identity service, hardware tokens, per-session secrets, a secrets UI beyond key entry, and automatic key rotation of providers.

## Acceptance

One scripted flow through the host and the API: create an admin token with the CLI in local mode, call the server with it, create a scoped token that can read but not write and see a write refused with `forbidden_scope`, revoke it and see the next call refused; set a tenant key and a user key for a provider, run a turn as the user and see the usage record say `key_scope: user`, run a background loop and see it use the tenant key; dump the database and find neither a token nor a key in readable form; grep the feed, trace and logs of the run for the key values and find none; remove the master key and see the store refuse rather than fall back.
