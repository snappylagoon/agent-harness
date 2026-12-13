# Models editing plan: models, providers and the links between them, all editable

Status: M1 (the user layer, provenance, the modelsFiles service), M2 (model_catalogue.read, .apply and .test with the host methods) and M4 (the agent tools model_catalogue, model_edit and model_test, plus the prompt tools and the two skills) are built (2026-12-08, branch step/s6-host-models); M3, the Models tab of the app, is the app subtask. Original proposal: the only code that reads a link is the converter registry, `routeOf` in `core/converters/Registry.ts` (2026-12-08, branch `feature/prompt-editor`, read from the code, nothing measured). Decisions taken by the owner: every model and provider may be edited, shipped ones included; the Test button tests the connection only and never calls a model; the model, the provider and the link between them are three separate lists, and a link may override what its model or provider says, because providers do not agree on window, price or limits.

> Routes: the `/v1/catalogue...` routes in the tables below are the plan's spelling; as built they are under `/api/v1/harness` ([API_SHAPE_PLAN.md](API_SHAPE_PLAN.md)).

## What exists

The catalogue is already three layers, but only as read-only YAML in two files and with the third layer hidden inside the second:

| Layer | Today | Where | Address |
|---|---|---|---|
| Model (what it is) | a **card** under a **lab** | `config/model_labs.yaml` | `<lab>/<card id>` |
| Provider (who serves it, how) | a **provider** row | `config/model_providers.yaml` | `<provider id>` |
| Link (this provider serves this model) | an **offering**, nested under its provider, with `lab_model`, `key`, own limits, `pricing`, `discount`, `overrides` | `config/model_providers.yaml` | `<provider id>:<wire id>` |

Merge on resolve: card, then the provider's `model_defaults`, then the offering; numbers, flags and prices are replaced by the later layer, lists (modalities, parameters, efforts) may only narrow (docs/MODELS.md, "Merge rule"). So the shape the owner asks for is right. What is missing:

1. No write path (no method, no UI, no tool). `models.list` and `models.get` read only enabled, resolvable offerings; a disabled or broken row is invisible.
2. The desktop app reads shipped read-only resources, with no user layer (`native/Tauri.ts:50-56`), and the desktop engine does not watch plugins (`plugins.desktop.yaml`).
3. The link is not a first-class thing: you cannot list, address, edit or test it apart from its provider row, and there is no way to see where a value came from (card, provider default, link override).

## Model

Keep the three entities and the merge rule. Names in code stay (`card`, `provider`, `offering`, AGENTS.md naming rule); in the UI a card is a **Model**, a provider is a **Provider**, an offering is a **Provider model**.

**On disk.** The shipped files keep their current shape (no migration, no churn in the 208 and 82 lines). On load they are normalised into three flat lists: `models` (cards with their lab id), `providers`, `links` (offerings with their provider id). The user layer is one new file in the app data folder, `models.user.yaml` (env `AGENT_HARNESS_MODELS_USER`, set by `Tauri.ts` from `appDataDir`), written in the flat form:

```yaml
labs:      [{ id, name }]                       # new labs only
models:    [{ id: anthropic/claude-haiku-5-5, context_length: 400000 }]       # patch or add a card, by id
providers: [{ id: bedrock-eu, connection: { region: eu-west-1 } }]           # patch or add a provider
links:     [{ id: "bedrock-eu:eu.anthropic.claude-haiku-5-5",                 # patch or add a link, by address
              model: anthropic/claude-haiku-5-5, key: haiku55,
              context_length: 200000, pricing: { prompt: "0.0000008" } }]
```

**Merge by identity, field by field.** A user row with the id of a shipped row patches it: a key that is present replaces the shipped value, a key that is absent keeps it, a key set to `null` removes the shipped value (clears an override), and `hidden: true` hides the row (a shipped row is never deleted from the shipped file; a user-origin row is deleted outright). A new id adds a row. The merged raw objects then go through the existing parser, so every current check (unknown field, duplicate key, a provider adding a modality its card lacks, every enabled link resolved at load) applies to user rows too, and an error names `models.user.yaml` and the row.

**Where an override belongs.** Editing a Model changes it for every provider. Editing a Provider changes all its links (via `model_defaults`). Editing a Link changes only that provider's way of serving that model. The editor says so at each level and defaults the person to the narrowest level that fits ("this provider's window for this model" is a link field).

**Provenance.** `resolve()` already merges in three steps; it gains a trace of which layer each field came from (`model`, `provider_default`, `link`, plus `user` when the user layer patched it). The UI shows an inherited value greyed with its source and an overridden value in full with "Reset to inherited" (writes `null`).

**Hot reload.** A `modelsFiles` service in `plugin-models` (like `PromptsFiles`, `agentsFiles`) with `directory`, `write` and `refresh()`; both `plugin-models` and the provider plugins re-read through it, so an apply takes effect at once and the desktop needs no watcher. A `watch: true` option covers hand edits. Last good wins; `models/refused` is emitted for a bad hand edit.

## Methods

Two writes would cover everything, which keeps the protocol small and makes "add a model, its provider and the link" one atomic step:

| Method | Route | Does |
|---|---|---|
| `catalogue.read` | `GET /v1/catalogue` | The three lists with provenance: each row has its fields as merged, `origin` (`shipped`, `user`, `patched`), `hidden`, `enabled`, `refused` (why it does not resolve) and, for a link, `inherited` (field to source layer). Includes disabled and broken rows, which `models.list` hides |
| `catalogue.apply` | `POST /v1/catalogue/apply` | `{ ops: [{ kind: model\|provider\|link\|lab, op: upsert\|unset\|hide\|reset, id, patch }] }`. Builds the merged catalogue in memory with the real parser; if any row is refused it throws `model_invalid` with the per-row messages and writes nothing; else writes the user file atomically, refreshes, returns the new `catalogue.read` rows touched. `reset` drops the user patch for that id |
| `catalogue.test` | `POST /v1/catalogue/test` | `{ provider }` or `{ link }`: the connection test below |

`models.list` and `models.get` stay as they are (the resolved offerings that the selector and cost screens read). Scope `config:admin`. Errors in `wire/Errors.ts`: `model_invalid`, `models_not_configured` (501). Three methods, against the five of the first sketch.

## Test button: the connection only

`catalogue.test` never generates, converses or embeds; it spends no tokens. It returns `{ ok, latency_ms, checks: [{ name, ok, detail }] }`.

| Target | Checks (no model call) |
|---|---|
| Ollama provider | `GET <base_url>/api/tags` reachable; for a link, `POST /api/show` for the wire id (the model is installed) |
| Bedrock provider | the AWS credential chain resolves for the profile and region; the runtime endpoint of the region answers |
| Bedrock link | the wire id or inference profile is listed for the account and region (needs the control plane `ListFoundationModels` / `ListInferenceProfiles`; permission may be missing: report `credentials ok, listing not permitted`, not a failure) |

UNVERIFIED: `packages/core` depends only on `@aws-sdk/client-bedrock-runtime` today. The Bedrock link check needs `@aws-sdk/client-bedrock` (a new dependency) or must be dropped to the provider-level checks; the credentials step may use the credential provider already present. Decide when building; a provider-level test is enough for v1.

## Settings tab: Models

One tab, **Models**, in Capabilities (after Prompts, before Skills is not required; place it after MCP servers or beside Tools), with three views switched by a segmented control, mirroring the three lists:

- **Models**: grouped by lab, search; a row shows the name, window, modalities, a "served by n providers" count. Edit opens the card form. Shipped rows are editable (a patch is written); a "Patched" badge and Reset show when the user layer touched it.
- **Providers**: protocol, connection (region / base URL), `credential_ref` (a name such as `secret:env:NAME`; anything that looks like a key is refused, typed keys wait for a keyed protocol), enabled, and a **Test connection** button. Its detail lists its links.
- **Provider models** (links): `provider:wire id`, the model it points at (a picker over the Models list, or none: complete on its own), `key`, enabled. The editor is two columns: what it inherits from the model and the provider (greyed, with the source) and its own override of each field (window, max output, max prompt, parameters, modalities (narrowing), reasoning efforts, price, discount, cache fields). A **Test** button for the link.
- Add flows: "Add model" (card form, then optionally "serve it from…" which opens a link with the model preset), "Add provider", "Add provider model" (pick provider and model, enter the wire id; for Bedrock Claude the describer prefills the limits).
- A YAML view of the row as the escape hatch for `overrides` and typed modalities. Everything goes through `catalogue.apply`; the server's refusal text shows under the form and Save stays off while the local check fails. Prices are typed per million tokens and stored as decimal strings per token.
- On success invalidate `keys.models` and the new catalogue keys so the selector and the cost screens refresh. The demo backend gets the same methods (`demo/Catalogue.ts`).

## Agent tools and skills

The agent has no host client; tools live in the plugin that owns the data (`skill_create`, `mcp_install` precedent), and approval follows access, per tool, not per argument. So:

- `model_catalogue` (read, no approval): the same rows as `catalogue.read`, optionally filtered by kind and id.
- `model_edit` (write, asks every call, shows the exact ops): the same `ops` as `catalogue.apply`. Refuses anything that looks like a key.
- `model_test` (asks per call, because it touches the network, but costs no tokens): the same as `catalogue.test`.
- Prompts: `prompt_get` (read) and `prompt_edit` (write), calling the check-and-write function that `prompts.set` uses. That function moves from `packages/host/src/methods/Prompts.ts` into `plugin-prompts` so the host method and the tool share one validator.
- Two internal skills, `agha-edit-models` and `agha-edit-prompts` (folder in `config/skills`, one import and one map entry in `plugin-skills/src/Internal.ts`; `tests/seams/SkillInternal.test.ts` keeps them equal), and one line each in `config/system_prompt.md` ("Configuring this app") with the names in backticks, plus the pinned list in `tests/host/SystemPrompt.test.ts`.

## Phases

| Phase | Scope | Touches |
|---|---|---|
| M1 | Flat normalisation of the shipped files, the user layer and its merge, provenance in `resolve()`, the `modelsFiles` service, `watch` option, desktop wiring (`Tauri.ts`, `plugins.desktop.yaml`) | `core/models`, `plugin-models`, `plugin-providers`, config, tests |
| M2 | `catalogue.read`, `catalogue.apply`, `catalogue.test` (Ollama and the provider-level Bedrock checks), errors, conformance, docs | protocol, host, api bindings |
| M3 | The Models tab and the demo backend | app |
| M4 | `model_catalogue`, `model_edit`, `model_test`, `prompt_get`, `prompt_edit`, the two skills, the system prompt lines | `plugin-models`, `plugin-prompts`, `plugin-skills`, config |

M1 first: it touches only `core/models` and the two plugins. M2 and M3 share files (`protocol/methods/index.ts`, `wire/Errors.ts`, `Scopes.ts`, `generated/openapi.json`, `Host.ts`, `Bindings.ts`, `Tauri.ts`, `SettingsNav.ts`, `Query.ts`, `demo/Backend.ts`, counts in the registry and dispatcher tests) with the prompts work, so land and commit the prompts work first.

## Tests (AGENTS.md: short, one behaviour, tables)

- `tests/core/ModelCatalogueFile.test.ts`: merge table (patch a shipped field, add a row, `null` clears, `hidden` hides, a user row that breaks a card is refused naming `models.user.yaml`), provenance table.
- `tests/host/Catalogue.test.ts`: read includes disabled and refused rows; apply writes and the selector's `models.list` shows it at once; a refused op writes nothing; reset restores the shipped value; the connection test calls no model (assert the fake provider's generate and embed were never invoked).
- Conformance case per method (`models_not_configured`), registry and dispatcher counts, `bun run protocol:generate`.
- App: pure tests for the price conversion and the inherited versus overridden view, a UI test per view, `SettingsNav.test.ts`.
- Tool tests in the style of `tests/seams/SkillAuthored.test.ts`; `bun run test:guards`; `bun run docs:check`.
- Docs to change with the code: docs/MODELS.md ("Where the files are", "Add, remove or override a model"), CONFIGURATION.md, HOST.md, PROTOCOL.md, PROTOCOL_CATALOGUE.md, APP.md, API_SERVER.md, SYSTEM_PROMPT.md, MARKETPLACE.md.

## Open points

- Keys: no current protocol takes an API key (Bedrock uses the AWS chain, Ollama is local), so v1 stores only a `credential_ref` name. Typed keys need the `secrets` seam on the desktop plus a `secrets.set` method, and a keyed binding (OpenAI-compatible), neither planned here.
- Bedrock link check: needs `@aws-sdk/client-bedrock` (see above).
- Hiding a shipped row versus an upgrade that renames its id: a `hidden` patch for an id that no longer ships is kept and reported as orphaned, never fatal.
