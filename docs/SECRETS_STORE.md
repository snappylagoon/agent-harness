# The encrypted secret store (`secret:db:`)

A secret the harness must send to someone else (a provider key, an S3 credential, a hook's webhook secret) can be kept in the database, encrypted, and named by the reference `secret:db:<name>`. This page is the provider behind that scheme: the tables, the crypto, the scope rules, the write-only API and the key rotation runbook. The seam it plugs into (references, the other providers, the redactor) is in [AUTH_AND_SECRETS_PLAN.md](specs/AUTH_AND_SECRETS_PLAN.md), Part B.

Status: the store, the tables, the provider and the host methods are built. The provider is **wired into the host's secret store**: when the `secrets` seam is mounted (a `secrets` row or the `secrets` option), `createHost` adds the `db` scheme to the store, reading through the host's own unit; the master key is the `secretMasterKey` option or the `AGENT_HARNESS_MASTER_KEY` environment variable, and a missing one makes a `secret:db:` lookup fail with `secret_store_unavailable` (never a plaintext fallback). With no `secrets` seam there is no store and nothing is added. A hot remount of the seam starts a store without the provider until the host is restarted. `createDbSecretProvider` is also exposed from `@agent-harness/plugin-secrets/Db` for a program that builds its own store.

## What it protects, and what it does not

| Threat | Answer |
|---|---|
| A database dump or backup leaks | every value is AES-256-GCM ciphertext; the key that opens it is not in the database |
| A row is copied to another tenant, scope or name | the additional authenticated data binds a ciphertext to its place, so it does not decrypt |
| A row is edited | GCM authenticates: a changed bit fails the decrypt |
| One tenant's data key leaks | it opens that tenant's secrets only |
| The master key leaks together with the database | **not defended**: whoever holds both can decrypt. The answer is where the master key lives (a file with tight permissions, a keychain, later a KMS) and rotating it |
| A process the attacker controls | not defended: a running host holds resolved values in memory |
| Someone with the admin API reads a value back | impossible by design: there is no method that returns a value |

A missing or malformed master key makes the store **unavailable** (`secret_store_unavailable`); it never falls back to plaintext.

## The tables

Ports `ISecrets` and `ISecretKeys` on the unit of work (`secrets`, `secretKeys`), Mikro entities in `packages/storage/src/orm/mikro/EntitiesSecrets.ts`. Columns and indexes are in [STORAGE.md](STORAGE.md#the-encrypted-secret-store-secrets-and-secret_keys). Conformance: `storage_secrets.feature` on libSQL, SQLite and PostgreSQL.

## The crypto

- **AES-256-GCM** through WebCrypto (`crypto.subtle`). A fresh random 96-bit nonce per encryption, stored with the row, never reused.
- **Per-tenant data key**: 32 random bytes made on the tenant's first secret, stored **wrapped** (AES-GCM) by the **master key** in `secret_keys`. The data key encrypts the tenant's secrets.
- **Master key** (the key-encryption key): 32 bytes, as hex (64 characters), base64 or bytes. It comes from an injected async `masterKey()` function. The default reads `secret:env:AGENT_HARNESS_MASTER_KEY` through a secret store when one is given, else the environment variable `AGENT_HARNESS_MASTER_KEY` directly. The host takes it from `createHost({ secretMasterKey })`.
- **Additional authenticated data**: a secret is bound to `tenant|scope|owner_id|name|key_version`; a wrapped data key to `tenant|key_version`.
- A value is never logged and never put in an error message; a failed decrypt says only that authentication failed.

## Scopes and who may do what

| Scope | `owner_id` | Set, delete, list |
|---|---|---|
| `tenant` | the tenant id | an administrator of the tenant (`canAdminTenant`); a member is refused `forbidden_scope` |
| `user` | the caller's id | the caller, for themselves only; nobody lists or reaches another person's |

A secret lives in the tenant the call names (the host's tenant when it names none). Names match `[A-Za-z0-9][A-Za-z0-9._-]{0,127}` (no slash: it separates the reference forms). A value is 1 to 16 384 bytes (UTF-8).

## References

| Reference | Finds |
|---|---|
| `secret:db:name` | the caller's user-scope secret first, then the tenant's |
| `secret:db:tenant/name` | the tenant's |
| `secret:db:user/name` | the caller's own (needs the caller id) |

The provider returns null when nothing matches (the store then reports `secret_not_found`), and refuses a malformed path with `bad_secret_reference`. It updates `last_used_at` at most once a minute. It reads the master key before it opens its short unit, so no unit is held across that call.

## The write-only API

Services (`@agent-harness/plugin-secrets/Db`): `setSecret`, `deleteSecret`, `listSecrets`, `rotateMasterKey`, `rotateDataKey`. Host methods, each in a unit of its own and committed: `host.setSecret`, `host.deleteSecret`, `host.listSecrets`, `host.rotateSecretKeys`.

- `setSecret({ actor, scope, name, value, tenant? })` creates the secret, or replaces it and records `rotated_at`; it returns the listing entry, never the value.
- `deleteSecret` refuses `secret_not_found` when there is none.
- `listSecrets({ actor, scope })` returns `{ scope, name, createdAt, rotatedAt, lastUsedAt }` for the actor's own secrets, or (an administrator) the tenant's.
- **No method returns a value.** The only reader is the provider, which the secret store calls.

## Key rotation: runbook

**Rotate the master key** (a leak, a schedule, a move to a new key store). Cheap: only the wrapped data keys change.

1. Make the new key: `openssl rand -hex 32`.
2. Call `host.rotateSecretKeys({ actor, masterKey: { newKey } })` as a deployment administrator (`oldKey` defaults to the configured master key; pass it when the configuration already changed). Every data key is unwrapped with the old key and wrapped with the new one, in one transaction.
3. Switch the configured master key (`AGENT_HARNESS_MASTER_KEY`, or the file it names) to the new key and restart. Between the commit and the switch the store refuses (`secret_store_unavailable`), because the configured key no longer opens the data keys.
4. Destroy the old key.

**Rotate a tenant's data key** (suspected exposure of that tenant's data key, or routine): `host.rotateSecretKeys({ actor, dataKey: true })` as an administrator of the tenant. A new key version is made, every secret of the tenant is re-encrypted under it (new nonce, new version in the additional data) and the old versions are retired, in one transaction. `rotated_at` is not touched: the values did not change. A leak of the old data key is only closed by also rotating the values themselves (`setSecret` with the provider's new key).

Both may be given in one call (master first). A failed step rolls the whole call back.

## Limits

- No migration: a deployed database owns its migrations; the tables are made by `createSchema` on a new store.
- Two first writes of one tenant at the same time race on the data key's version 1; the loser's insert is ignored and it uses the stored key (`ensure`).
- The master key is read at each operation and not cached; keep its source fast.
