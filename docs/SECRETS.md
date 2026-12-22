# Secrets

How a key, a token or a password is named, found at the moment of use, and kept out of logs, traces, feeds and stored text. The plan and its reasons are in [specs/AUTH_AND_SECRETS_PLAN.md](specs/AUTH_AND_SECRETS_PLAN.md) (Part B); this page is what is built.

A secret in a file is a leak waiting to happen, so a row, a spec or a setting **names** a secret and never holds it. Two parts:

- the `secrets` seam: a **reference** (`secret:env:OPENAI_API_KEY`) and a **store** with one **provider** per scheme that turns it into the value;
- the **redactor**: every value the store resolves is remembered and replaced by `[secret:<name>]` in the text that leaves a turn.

Inbound tokens (who is calling the API) are the `auth` seam, not this one.

## References

A reference is the string `secret:<scheme>:<path>`: the scheme is lower case (`env`, `file`, `db`, ...), the path is what follows (never empty). `parseSecretRef(value)` (from `@agent-harness/sessions/secrets/SecretStore`) returns the parts, or null when the value is not a reference, so a caller can tell a reference from a plain value.

| Reference | Resolved by | Notes |
|---|---|---|
| `secret:env:NAME` | the variable `NAME` | unset or empty names nothing. The `*Env` fields (`accessKeyIdEnv`, `secretAccessKeyEnv`) are aliases of this |
| `secret:file:/path` | the file's contents, trimmed | an absolute path (a Windows path such as `C:\keys\openai.txt` works); at most 64 KB; a directory or a relative path is refused (`bad_secret_reference`); a missing or blank file names nothing. For a container or Kubernetes secret mount |
| `secret:db:name` | the encrypted store (a later track) | not built yet |

`store.resolve(ref, scope)` returns the value or throws `SecretError`; `tryResolve` returns null when the reference names nothing. The scope is `{ tenant, callerId? }`; `env` and `file` ignore it.

| Code (`AiErrorCode`) | When |
|---|---|
| `secret_not_found` | the reference names nothing (`resolve` only) |
| `secret_store_unavailable` | no provider for the scheme, or a provider failed |
| `bad_secret_reference` | the text is not a reference, or the path is refused (a directory, too large, relative) |
| `plaintext_secret_refused` | a plain value in a field that takes a reference (below) |

**An error message never contains a value.** It names the reference as written (`secret:env:OPENAI_API_KEY: no such secret`); for a text that is not a reference it says so without echoing it, because that text may be the secret itself, put where a reference belongs.

## Mounting the seam

```yaml
- id: secrets
  module: "@agent-harness/plugin-secrets"
  options: { providers: [env, file] }          # the default; allowPlaintext: true is for development only
```

```ts
import { createHost } from "@agent-harness/host";
import { createSecretStore } from "@agent-harness/plugin-secrets";

const host = await createHost({ plugins: "config/plugins.yaml", secrets: { providers: ["env"] } });  // the row's options ...
const other = await createHost({ plugins: "config/plugins.yaml", secrets: createSecretStore() });    // ... or a store you built
```

The host option `secrets` and a `secrets` row together are refused (one place, as for `files`). `allowPlaintextSecrets: true` (a host option) mounts the seam with `allowPlaintext` for development. With no seam, `env.secrets` and `env.redactor` are null, and a plugin that reads a `secret:env:` reference (the S3 file store) still resolves it from the process environment.

`SecretsOptions` is `{ providers?: ("env" | "file")[], env?: Record<string, string>, allowPlaintext?: boolean }`; `env` replaces the process environment for `secret:env:` (a test). The members `env.secrets` (`ISecretStore | null`) and `env.redactor` (`ISecretRedactor | null`) of the session env are read live from the seam at each use, so a remount is followed.

## Providers: adding one

`ISecretProvider` is `{ scheme, resolve(ref, scope): Promise<string | null> }`. The store holds one provider per scheme; `store.addProvider(provider)` adds one and refuses a second for the same scheme unless `{ replace: true }`. A provider returns null when the reference names nothing, and throws only for a failure, as a `SecretError` with a code above; it must not put a value in a message (the store turns any other error into `secret_store_unavailable` without its text).

```ts
import { SecretStore, EnvSecretProvider } from "@agent-harness/plugin-secrets";

const store = new SecretStore({ providers: [new EnvSecretProvider()] });
store.addProvider({ scheme: "vault", resolve: async (ref, scope) => readFromMyVault(scope.tenant, ref.path) });
```

The encrypted `db` scheme will be added to the store this way by its own plugin. `host.doctor()` and `explain("secrets")` list the schemes the store has now.

## Add your own scheme from a plugin

A plugin can add a scheme to the live store without a change to this package. It calls `liveSecrets(ctx)`, checks that the store has `addProvider` (the plugin bundle may load its own copy of the class, so `instanceof` is not reliable), and calls `addProvider` with an `ISecretProvider`. The plugin imports only public entry points: `definePlugin` from `@agent-harness/kernel`; `SecretStore` and `liveSecrets` from `@agent-harness/plugin-secrets`; the port types and `SecretError` from `@agent-harness/sessions/secrets/SecretStore`; `AiErrorCode` from `@agent-harness/core`.

```ts
export default definePlugin({
  name: "my-secrets",
  apply(ctx) {
    const store = liveSecrets(ctx);
    if (store !== null && "addProvider" in store) {
      (store as SecretStore).addProvider({ scheme: "mine", resolve: async (ref, scope) => lookup(scope.tenant, ref.path) });
    }
  },
});
```

Plugin order: list the `secrets` plugin first. When it is not mounted, `liveSecrets` returns null and the plugin adds nothing. `tests/secrets/LocalProviderPlugin.test.ts` proves this flow with a fake provider.

## The redactor

`SecretRedactor` (`ISecretRedactor`) holds the values the store resolved. `store.resolve` registers each value under its reference without the `secret:` prefix, so a leaked key is printed `[secret:env:OPENAI_API_KEY]`. `scrub(text)` replaces the longest value first; the matcher is rebuilt once when the set changes, not per call (20 000 characters with 50 secrets take a few milliseconds).

`register(name, value)` refuses, and returns false for, a value that is not worth scrubbing, because scrubbing it would also eat ordinary words: fewer than 8 characters, one repeated character, only digits under 12, or a common placeholder (`password`, `changeme`, `secret`, ...). For every value it also registers the base64 (padded or not, URL-safe or not), percent-encoded and JSON-escaped forms.

A plugin can add a secret shape that core does not know with a `post_tool_use` gate: `capability-sample` scrubs `acme_tok_...` tokens to `[secret:plugin:capability-sample]`, and the core scrub still runs after it (docs/PLUGIN_CAPABILITIES.md, "Proof: the capability sample").

Where it is applied (each is one point, read live from the seam):

| Text | How |
|---|---|
| free text stored by the session side (a cause's detail, titles, turn summaries) | the host's `env.screen` is the configured `screen` after `scrub`; with no `screen` configured it stays null (free text is still dropped) |
| the feed (`followTurn`) | every string of a line is scrubbed (`screenedLine`), not only a tool's output |
| the trace | `env.trace.redact` runs `scrub` first, on every line before it is buffered |
| the git note | the whole text of the `git` turn note (file names, commit subjects) passes the same redactor before it becomes the note |
| a tool's result (a `bash` output, a file read, an MCP answer) | two steps before the model reads it: the tool runtime is wrapped in a `ScreenedRuntime` (`packages/host/src/ToolScreen.ts`) that replaces a resolved value by `[secret:<name>]` (`tool.redacted` counts them), then the built-in `post_tool_use` hook `builtin:secret_scrub` (docs/HOOKS.md) replaces what looks like a secret by `[secret:detected:<kind>]`, with or without a `secrets` plugin. Fail-closed: a screen or a hook that throws fails the call |
| the text of a host turn note | the same two steps |

**Look-alikes (`scrubPatterns`, `packages/plugin-secrets/src/Patterns.ts`).** Text is also scrubbed by shape, for a secret the store never resolved: a known format (AWS access key id, GitHub, GitLab, Slack, Anthropic, OpenRouter, OpenAI, Stripe, Google and npm keys, a JWT, a private key block), `Authorization: Bearer ...`, a password in a URL (`scheme://user:password@host`), and a value of 8 or more characters after a name that says it is secret (`API_TOKEN=...`, `"db_password": "..."`, `clientSecret = '...'`; a short value, a placeholder and an already scrubbed value are left). It is on for tool results (the hook) and turn notes (the host's note redactor); it is not applied to stored text, the feed or the trace, which keep the value-based scrub. A false positive (an example password in code with a telling name) costs a few characters of what the model reads.

**What it does not catch.** Only values the store has resolved (or an allowed plaintext field registered), whole, and the simple encodings above. A secret a tool split, hashed, reversed or cut is not caught; a secret that was never resolved is not known. The defence is to not put a secret where a model or a tool can read it. Text it does not reach today: a model's own answer that repeats a value (it reaches the feed and the trace, which are scrubbed, but the stored message of the turn is not), error messages of other components, and logs that a program writes itself. Values are held per process, and a remount of the seam starts a new set: a value is registered again at its next resolve.

## Config fields that hold a secret

`secretRef(field)` is the zod schema of such a field: it accepts a reference and refuses any other string with `plaintext_secret_refused: the field '<field>' holds a plain value ...` (the field, never the value). `secretRef(field, { allowPlaintext: true })` accepts any string (a host that allows plaintext). `resolveSecretField(store, value, { field, scope, allowPlaintext?, redactor? })` resolves a reference through the store, returns an allowed plain value (registering it), or refuses.

```ts
import { z } from "zod";
import { secretRef } from "@agent-harness/plugin-secrets";

const Options = z.strictObject({ apiKey: secretRef("apiKey"), region: z.string() });
```

The S3 file store ([FILES.md](FILES.md)) is adopted without breaking files that exist: `accessKeyId` and `secretAccessKey` take a reference or (in v1) a plain value, and `accessKeyIdEnv` and `secretAccessKeyEnv` still work as aliases of `secret:env:NAME`; a value wins over an `*Env` name. A reference is resolved through the `secrets` seam (else `secret:env:` from the environment) the first time the store is used, and the result is kept for the life of the store; a reference that names nothing is left out, as an empty variable was, so the S3 client's own sources apply. A plain value keeps working and `doctor` warns.

The MCP credentials of an agent spec (`headerRefs`, `auth.ref`) are by reference by design, and `IMcpEndpoints` is the interface that resolves them. No implementation of it exists in the repository yet, so nothing resolves `secret:` there; a host that implements it resolves with `store.resolve`.

## `doctor` and `explain`

`host.doctor()` has a `secrets` part and `renderReport` prints it:

- the seam's provider (a plugins row, `host option` or `default`) and its schemes;
- every secret reference found in the options of the enabled plugin rows: the row, the field path (`accessKeyId`, `servers[0].token`), the reference **as written**, and whether it resolves now (a reference is checked through the seam, else `secret:env:` alone). **Never the value or any part of it**;
- warnings: a plain value in a field that holds a secret (found by the field's name: it ends in `secret`, `token`, `password`, `api_key` or `access_key_id`, and does not end in `Env` or `Ref`); a reference that does not resolve; references present and no `secrets` seam mounted; plaintext allowed (`allowPlaintextSecrets`).

`host.explain("secrets")` gives the schemes of the store (`env, file, db` once the host has added the encrypted provider, or `none`) and the layer that set the seam.

## Public names

`@agent-harness/plugin-secrets` (the plugin and its helpers): `SecretStore`, `createSecretStore`, `EnvSecretProvider`, `FileSecretProvider`, `SecretRedactor`, `secretRef`, `resolveSecretField`, `plaintextRefusedMessage`, `envOnlyStore`, `scanRows`, `SecretsService`, `liveSecrets`, `liveRedactor`, `liveAllowsPlaintext`. The port (`ISecretStore`, `ISecretProvider`, `ISecretRedactor`, `ISecretRef`, `SecretError`, `parseSecretRef`) is `@agent-harness/sessions/secrets/SecretStore`.
