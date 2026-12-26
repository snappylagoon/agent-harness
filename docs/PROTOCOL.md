# Protocol

`@agent-harness/protocol` (`packages/protocol`) is the contract between a client and the host: the 315 methods of the API, their params and results as zod schemas, the error table, the WebSocket messages, the feed events, the case rule between the wire and the SDK, and two generators (an OpenAPI document and a JSON Schema bundle). The API server, the SDK, the CLI and the desktop app all derive from it, so they cannot drift ([specs/SDK_CLI_API_UI_PLAN.md](specs/SDK_CLI_API_UI_PLAN.md)).

It is a **library**, not a server: it holds data and schemas. It depends on `zod` and nothing else, imports no Node module and no other package of the repository, so it bundles for a webview. A guard test (`tests/protocol/Guards.test.ts`) keeps it that way. The reference for what each method means is [specs/PROTOCOL_CATALOGUE.md](specs/PROTOCOL_CATALOGUE.md); a test reads that document and fails when the registry disagrees with it.

## What is in it

| Where | Holds |
|---|---|
| `src/methods/` | One file per domain: `Meta`, `Sessions`, `Turns`, `Approvals`, `Files`, `Search`, `Memory`, `Models`, `ModelCatalogue` (`model_catalogue.read`, `apply`, `test`), `Tokens` (`tokens.count`), `Operations` (`operations.catalogue`; the runs are `sessions.operations.*` in `Sessions`), `Config`, `Commands` (`commands.*`, `skills.list`, `tools.list`, `plugins.list`: its rows have the manifest facts `title`, `description`, `category`, `author`, `repo`, `experimental` and the `kind` (`core` or `community`, derived from trust; docs/PLUGIN_CAPABILITIES.md), and an optional `data` field, the collections the plugin declared through `ctx.data`, docs/PLUGIN_DATA.md), `Marketplace` (`marketplace.*`, `marketplace.community.*`, `plugins.catalogue.list`, `plugins.community_gate.*`: docs/PLUGINS.md, "Community plugins"), `Traces`, `Jobs`, `Admin`, `Subscriptions`, `Terminals`, `Speech`; `index.ts` is the registry (`METHODS`, `METHOD_LIST`, `DOMAINS`) |
| `src/Method.ts` | `defineMethod`, `methodsOf` and the `MethodDef` type |
| `src/Scopes.ts` | The scope names and the table that maps the catalogue's access rules to them |
| `src/wire/` | Ids, ISO timestamps, money, pagination (`cursor`, `limit`, `next_cursor`), the REST envelope, the error table with the HTTP status of every code, the protocol version and range, the shared views (`Session`, `Turn`, `File`, ...) and `verbatim` |
| `src/ws/` | The WebSocket frames (`WsFrame`, `ClientFrame`, `ServerFrame`, `auth.hello` and its answer, the control messages) and the feed (`FeedLine` and every event) |
| `src/case/` | `toWire` and `fromWire` |
| `src/generate/` | `toOpenApi()` and `toJsonSchemaBundle()` |
| `generated/` | `openapi.json` and `ws.schema.json`, checked in |

Entries: the root (everything), `./methods` (the registry) and `./wire` (the shared types and the error table).

```ts
import { METHODS, fromWire, toWire } from "@agent-harness/protocol";

const create = METHODS["sessions.create"];
const wire = toWire(create.params, { sessionType: "chat", idempotencyKey: "k1" }); // { session_type: "chat", idempotency_key: "k1" }
create.params.parse(wire);
```

## The method definition

Every method is declared once with these members (a member the catalogue is silent on is left out, never invented):

| Member | Meaning |
|---|---|
| `method` | The dotted name, `sessions.create` |
| `transport` | `rest`, `ws` or `rest+ws` (257, 16 and 38 methods) |
| `rest` | `{ verb, route, status }`; the route has `{param}` placeholders, each a member of `params`. Optional: `alt` (other routes of the method), `body: "raw"` (file upload), `response: "binary" \| "ndjson"`, `safe` (a `POST` that reads), `headers`, `query`. Absent for a `ws` method |
| `summary` | One line |
| `params` | A strict zod object in wire spelling (snake_case): the fields the catalogue lists, with their types, defaults and limits |
| `result` | The zod schema of the envelope's `data` (REST) or of the response frame's `result` (WebSocket) |
| `errors` | The codes the catalogue lists; each is in the error table |
| `scope` | The scope a token needs (below) |
| `stream` | For a subscription: the `event` schema of its notifications, what the cursor is, how it replays, and `sse.route`, the path of the same stream as Server-Sent Events (required: every stream method has one) |
| `host`, `hostStatus` | The host method that implements it, `NEW` when it does not exist yet, `SERVER` when the server answers from its own state; and the catalogue's status (`EXISTS`, `EXTEND`, `NEW`, `SERVER`) |
| `idempotent` | Repeating the call is harmless: a read, a safe `POST`, a call that takes an idempotency key, or one the catalogue calls idempotent |

In-process values never appear: file bytes are a REST body (`files.attach`, `files.read`), a base64 string where a message carries them, and never a `Uint8Array`.

## Scopes

A token carries scopes; the effective permission is the intersection of the scopes and the caller's access policy, so a token only narrows ([AUTH.md](AUTH.md): scopes are carried and not yet enforced). The scope of a method is derived from the catalogue's "Access" column:

| Catalogue access | Scope | Methods |
|---|---|---|
| none, no token | `public` | `meta.health` |
| any caller | `*` | `meta.info`, `meta.whoami`, `models.*`, `operations.catalogue`, `config.describe`, `config.explain`, `config.keys`, the `session_types` reads, `commands.get`, `commands.export`, `harnesses.status` and `harnesses.models` (the subscription harnesses, their availability and their models, catalogue 4.31) |
| view a session | `sessions:read` | `sessions.get`, `list`, `children`, `branches.list`, `timelines`, `transcript`, `summaries.list`, `project.get`, `operations.list`, `operations.get`, `watch`; `turns.get`, `tool_results`, `list`, `queue.list`, `follow`, `timers.list`, `get`, `feedback.get` |
| none (creates), admin | `sessions:write` | `sessions.create`, `update`, `delete`, `branch_from_message`, `branches.switch`, `operations.run`, `mcp.session_servers.attach`, `detach` |
| run | `turns:run` | `turns.start`, `steer`, `cancel`, `answer`, `queue.withdraw`, `queue.promote`, `queue.move`, `queue.edit.begin`, `queue.edit.commit`, `queue.edit.cancel`; `sessions.regenerate`, `edit_and_regenerate`; `approvals.answer`, `claim`, `release`; `jobs.cancel` |
| view, and a person | `feedback:write` | `turns.feedback.rate`, `edit`, `remove` |
| view approvals | `approvals:read` | `approvals.list`, `waiting`, `inbox`, `watch` |
| view files / run (files) | `files:read` / `files:write` | `files.list`, `get`, `read`, `units.read` (`files.view` and `files.find`, the file viewer's read and the name search of a granted folder, are open to any caller) / `files.attach`, `delete` |
| view turn changes / undo them | `turn_changes:read` / `turn_changes:undo` | `sessions.turn_changes.list`, `diff`, `sessions.branch_changes.list`, `diff` / `sessions.turn_changes.undo` |
| search_history, view; read_full | `history:read` | `history.search`, `history.read` |
| search_memory, view (facts) | `memory:read` | `memory.search`, `memory.facts.list`, `get`, `history`, `members`; `memory.watch` |
| admin (a session's facts) | `memory:write` | `memory.facts.add`, `edit`, `remove`, `import` |
| tenant admin (memory) | `memory:admin` | `memory.admin.*` |
| view usage | `usage:read` | `usage.report`, `usage.active`, `sessions.usage`, `turns.calls` |
| tenant admin (configuration) | `config:admin` | `config.doctor`, `session_types.settings.update`, `marketplace.*`, `plugins.catalogue.list`, `plugins.community_gate.*`, `prompts.*`, `model_catalogue.*`, `commands.save`, `delete`, `import`, `skills.put`, `versions.*` |
| view traces / jobs | `traces:read` / `jobs:read` | `traces.*` / `jobs.list`, `get`, `watch` |
| view events (docs/EVENT_BUS.md) | `events:read`, and the scope of each event type asked for (`EVENT_TYPE_SCOPES`: `issue.*` needs `issues:read`, `project.*` and `session.project_changed` `projects:read`, `session.*`, `turn.*`, `turn_queue.*`, `turn_changes.*` and `assignment.*` `sessions:read`, `approval.*` `approvals:read`, `job.*` `jobs:read`, `memory.*` `memory:read`, `notification.*` `notifications:read`, `webhook.*` `webhooks:read`, `automation.*` `automation:read`, `browser.*` `browser:read`, `self_edit.*` and `host.*` `admin:operator`; `host.restarting` and the plugin metadata need `events:read` alone). A pattern needs the scope of every type it matches: `**` needs them all, and a missing one is `forbidden_scope` with `details.required` | `events.subscribe`, `events.read` |
| view the inbox and its preferences (docs/EVENT_BUS.md, "Notifications") | `notifications:read` | `notifications.list`, `notifications.settings.get` |
| change the inbox, the preferences and the client presence | `notifications:write` | `notifications.mark_seen`, `notifications.dismiss`, `notifications.answer_self_edit`, `notifications.settings.set`, `presence.set`, `client.log` (the app's slow and failed events for the host log, docs/LOGGING.md; the person is the caller; a client id belongs to the first person that reports it; `presence.watch` is a stream under `sessions:read`) |
| view a project / change one (docs/PROJECTS.md) | `projects:read` / `projects:write` | `projects.get`, `list`, `repos.list`, `people.list`, `workspaces.list` / `projects.create`, `add`, `update`, `remove`, `repos.add`, `remove`, `redetect`, `people.add`, `remove`, `workspaces.create`, `remove` |
| view webhooks / change them (docs/EVENT_BUS.md) | `webhooks:read` / `webhooks:write` | `webhooks.list`, `deliveries`, `inbound_list` / `webhooks.create`, `update`, `delete`, `test`, `inbound_create`, `inbound_delete` |
| view the records of a plugin collection the API serves / write them / bind the reactions of a collection (docs/PLUGIN_DATA.md, "Public API") | `plugin_data:read` / `plugin_data:write` / `plugin_data:admin` | `plugin_data.collections`, `schema`, `list`, `query`, `get`, `vector_search`, `files.get`, `subscribe` / `plugin_data.create`, `update`, `delete`, `batch`, `files.put`, `files.delete` / `plugin_data.reactions.create`, `list`, `get`, `delete` |
| view an issue / change one (docs/ISSUES.md) | `issues:read` / `issues:write` | `issues.get`, `list`, `events` / `issues.create`, `update`, `comment` |
| run a terminal (a shell: open, type, resize, attach, close) / view terminals (docs/specs/DOCK_WORKSPACE_PLAN.md, 6 and 7) | `terminals:run` / `terminals:read` | `terminals.create`, `update`, `close`, `resize`, `input`, `attach`, `ack`, `harnesses.sign_in` / `terminals.list`, `get`, `watch`, `shells` |
| dictation: the status of the local engine and models / download a local model with consent, remove one, consent to a remote model, start, send audio, stop, follow (docs/specs/2026-12-16-dictation-transcription-client-plan.md) | `speech:read` / `speech:write` | `speech.status` / `speech.download`, `download_cancel`, `model_remove`, `consent`, `start`, `audio`, `stop`, `follow` |
| operator | `admin:operator` | `admin.*`, `host.events` |
| a call of a model (not a catalogue method) | `ai:generation`, `ai:judgement`, `ai:perception`, `ai:retrieval`, `ai:platform`, or `ai:*` for all (`models:call` still reaches every kind) | the HTTP routes under `/api/v1/ai`, one scope per kind category ([AI_API.md](AI_API.md)); else `forbidden_scope` ([AUTH.md](AUTH.md), "Model API seam") |

The `/api/v1/ai` routes are outside the method catalogue (they are not in `openapi.json` or the SDK); they answer OpenRouter's shapes under the `ai:*` scopes ([API_SERVER.md](API_SERVER.md), "The model API").

The table is `SCOPE_TABLE` in `src/Scopes.ts`; a test checks that every method names a scope of it.

## Message references

`turns.start` and `turns.steer` take an optional `references` list next to the message text: `[{ kind, id, label? }]`. `kind` is `skill`, `file`, `folder` or `image` (`ContextReferenceKind` in `@agent-harness/core`); `id` is what the text token names (a skill name, a path). The text stays the source of truth; the list says which tokens the person picked as pills. The params object is strict: a client that sends `references` to a host without the field is refused, and an unknown `kind` is refused as invalid input. The result carries `ignored_references` (`[{ kind, id }]`, `[]` when the host took all). A `skill` reference is loaded with the `$name` scan of the text (docs/COMMANDS.md, "Skill mentions"); a skill the host cannot resolve never fails the send: the turn runs and its `skill.loaded` event lists it as `unresolved`. No offsets are carried (a later offset would count UTF-16 code units).

The host tells what it did with a skill in two events. The session event `skill.loaded` (`skills`, `unresolved`, `tools`) comes once, on the first run of a turn that loaded or missed a skill. The loop event `skill.tools_checked` (`skill`, `loaded`, `unavailable`) says which tools a skill names in `allowed-tools` were loaded for the turn (`AiToolsLoaded` by `skill`) and which could not be (`denied`, `disabled`, `missing`, `deferred_refused`); it never grants a tool. The app draws both as one row at the point of the turn where they arrive (docs/APP.md). A text part of a stored message may carry `source: { kind: "skill", name }`: it is a skill body that the host added after the typed text, not the person's words. Both events and the `source` field are in [the catalogue](specs/PROTOCOL_CATALOGUE.md).
## Events, claims and presence

The methods the events and pub/sub work added, all in the scope table above:

- **`events.subscribe`, `events.read`**: `events:read` and the scope of every type asked for (`EVENT_TYPE_SCOPES`); the rules are in [EVENT_BUS.md](EVENT_BUS.md).
- **`approvals.claim`, `approvals.release`** (`turns:run`) and **`approvals.inbox`** (`approvals:read`): an advisory claim on a waiting ask (a second person gets `approval_claimed` until it expires; any eligible person may still answer) and the asks the caller may run ([AGENT_SESSIONS.md](AGENT_SESSIONS.md)).
- **`presence.set`** (reuses `notifications:write`, no scope of its own) and **`presence.watch`** (`sessions:read`): in memory only, never stored and never an event ([NOTIFICATIONS.md](NOTIFICATIONS.md)).
- **Who did it** is on the events (`actor_id`, `actor_kind` of `turn.started`, `turn.cancel_requested`, `turn.steered`, `turn.cancelled`, `approval.settled`), decided by the host from the caller; `turns.get` does not show it.
- **Capability negotiation.** `meta.info` `features.event_types` lists the `EventType` values the host publishes. A client subscribes to the intersection of its own table and that list (a `<domain>.*` or `<domain>.**` pattern stays when the host lists a type of the domain), keeps a slow poll for a group the host does not publish, and treats a missing field (an older host) as unknown: it subscribes to everything and the poll stays.

## Terminals

The `terminals.*` methods run a shell on a pty in the host (catalogue 4.26). A terminal is a shell, so `terminals:run` is enforced for these methods (a token without it and without `*` is refused `forbidden_scope`), a caller that is not an operator is refused, and an agent session token never holds it without a human approval. A host with `terminals.enabled` off answers `terminals_not_configured`; `meta.info` `features.terminals` tells a client whether to offer the kind.

The stream is JSON on the existing WebSocket: `terminals.attach` pushes `{ kind: "output", data_b64, offset }` (the cursor is the byte offset after the event), `resized` and `exit`; `after` replays out of a ring of about 1 MB, an older `after` gets the gap marker (and the kept screen with `restore: "tail"`). `terminals.input` sends typed bytes (base64, at most 65536 decoded), and the client acks the characters it has written to its screen with `terminals.ack` about every 5000: the host pauses reading the pty above 100000 unacked characters and resumes below 5000, and output is coalesced about every 16 ms. One client owns the size (`terminals.resize` with `intent: "claim"`); the others letterbox. A socket that falls behind is closed with `closed.reason: "lagged"` and subscribes again from its last cursor. At most 8 terminals per session and 16 in the host (`terminal_limit_reached`).

A `Terminal` says who opened it: `opener` (`user` or `agent`), `owner_session_id` (the chat of an agent-opened terminal) and `shared` (a terminal of the user the agent may read and type into). `terminals.update` (`PATCH /terminals/{id}`, `terminals:run`) sets `shared` and `title` and sends an `updated` change on `terminals.watch`; an agent-opened terminal is the agent's own and ignores `shared`.

Error codes (in `AiErrorCode` and the error table): `terminal_not_found` (404), `terminal_not_shared` (409: the agent wrote into a terminal of the user that is not shared), `terminal_cwd_invalid` (422), `terminal_shell_not_found` (422), `terminal_limit_reached` (429), `terminal_input_too_large` (413), `terminals_not_configured` (503). The vocabularies and limits (`TerminalStatus`, `TerminalEventKind`, `TerminalCwdSource`, `TerminalIntent`, the limit constants) are in `packages/core/src/Terminals.ts`; the wire spells the closed sets in `src/wire/Terminals.ts` and `tests/protocol/Terminals.test.ts` keeps them equal.

## Speech

The `speech.*` methods are dictation into the composer (catalogue 4.27). The host cuts the audio into phrases and sends each one to a transcription client: the local engine on the device, or a remote model whose address the person consented to with `speech.consent` (`model`, `granted`). `speech.status` (`speech:read`, optional `model`) answers `SpeechStatus`: `availability` of the local engine (independent of a model), the `engine`, `models` (every local model of the catalogue with its `quality`, `languages`, size, licence, source and `status`: `state`, `percent`, `error`, `reason`), `model` and `model_state` (the model of the asked address, else the pinned default), `backend` (`use_gpu`, `active`, `gpu_fallback`) and `destination` (`state`: `local`, `remote_needs_consent`, `remote`; `model`). `speech.download` takes `consent: true` (the schema rejects `false`) and an optional `model_id`; `speech.download_cancel` (optional `model_id`) stops it; `speech.model_remove` (`model_id`) deletes a downloaded model. `speech.start` takes the session options `remove_fillers`, `vocabulary`, `vad` (`energy` or `adaptive`), `early` (`auto` or `off`; absent means `auto`: a quiet phrase end may start a speculative transcription, for a local model only; the behaviour is in [DICTATION.md](DICTATION.md)), `use_gpu` and `keep_loaded_s` ([DICTATION.md](DICTATION.md)).

A session: `speech.start` (`model`, `language`, `run`) answers `{ session_id, run }` and is refused for a remote address without consent; `speech.audio` (WebSocket only: `session_id`, `run`, `seq`, `pcm_b64`) sends 100 ms frames of 16 kHz mono PCM16 little-endian (3200 bytes, base64) and answers `{ accepted_seq }` (the frame is queued, not yet processed; at most 300 frames queue, then `speech_backpressure`, retryable: send the same `seq` again); `speech.follow` pushes `partial`, `phrase`, `final`, `empty`, `error` (with `code` and an optional `detail`, the engine's own message) and `ended` events, each with the client's `run`; A `partial` (`text`, `phrase_seq`) is a draft of the phrase still open: it is sent about once a second while the phrase is open, for local models only; the next `phrase` replaces it (`phrase_seq` is the number that phrase gets); a client must not treat it as final text. `speech.stop` ends it (`cancel` discards). Constants are in `core/src/Speech.ts`. The whole path (engine, model, consent, platforms): [DICTATION.md](DICTATION.md).

Error codes (in `AiErrorCode` and the error table): `speech_not_available` (503), `speech_consent_required` (422), `speech_model_missing` (422), `speech_engine_failed` (502), `speech_session_busy` (409), `speech_session_not_found` (404), `speech_download_failed` (502).

The `harnesses.status` method (`GET /api/v1/harness/harnesses`, `rest+ws`, catalogue 4.31, scope: any caller) lists the four subscription harnesses (`claude_code`, `codex`, `grok`, `antigravity`) with their availability: `state` is `missing`, `outdated`, `signed_out`, `ready` or `unsupported_version`, and `can_start`, `can_sign_in` and `can_install` are derived from it. The first call probes the executables on the host (version, then login status: fixed read-only commands, a minimal environment that holds no API key, a timeout, `taskkill /T /F` on Windows); a later call answers the cached state, and `refresh: true` probes again. `harness_id` limits the answer to one harness. The wire vocabularies are `HARNESS_IDS` and `HARNESS_AVAILABILITIES` in `packages/protocol/src/wire/Harnesses.ts`, kept equal to the core's by `tests/protocol/Harnesses.test.ts`. The `harnesses.sign_in` method (`POST /api/v1/harness/harnesses/{harness_id}/sign_in`, `rest+ws`, scope `terminals:run`, operator) opens a terminal that runs the login command of a `signed_out` harness and answers `{ harness_id, terminal_id, command }`; errors `terminals_not_configured`, `session_forbidden`, `harness_not_signed_out` (409), `harness_no_login_command` (422). When the terminal ends the host probes again and publishes `harness.availability_changed` (docs/HARNESSES.md, "Sign in and the availability event"). The host holds one `HarnessProbe` (made at first use; the `harnesses.probe` host option lets a test pass stubs).

The `harnesses.models` method (`GET /api/v1/harness/harnesses/models`, `rest+ws`, catalogue 4.31, scope: any caller) lists the models each harness offers: `{ harness_id, state, source, probe_id, models: [{ id, name, is_default }] }`. Only a `ready` harness lists models. `source` is `descriptor` (the fixed list in the descriptor table) or `acp` (discovered); the wire list is `HARNESS_MODEL_SOURCES`. Params are the same as `harnesses.status` (`refresh`, `harness_id`).

## Tool groups

The `tool_groups.*` methods (catalogue 4.29, docs/TOOL_GROUPS.md): `tool_groups.list` (`GET /tool-groups`, any caller; `session_id` optional) answers the derived groups (`topic:<what a tool is for>`, `mcp:<server>`) and the custom ones, each with `member_count`, `enabled_count`, `tokens` and its resolved `tools`; `tool_groups.put` (`PUT /tool-groups`, `config:admin`) creates or replaces a custom group (`group_id` to replace, else the slug of `name`); `tool_groups.delete` (`DELETE /tool-groups/{group_id}`, `config:admin`). Error codes: `tool_group_not_found` (404), `tool_group_name_taken` (409), `tool_group_derived` (422).

The `browser_profiles.*` methods (catalogue 4.30, docs/BROWSER_PROFILES.md): `browser_profiles.list` (`GET /browser-profiles`, any caller) and `browser_profiles.get` (`GET /browser-profiles/{profile_id}`, any caller; an id, or a name when no profile has that id) answer `{ id, name, description, mode, patterns, revision, created_at, updated_at }`; `browser_profiles.put` (`PUT /browser-profiles`, `config:admin`) creates or replaces a profile (`profile_id` to replace, else the slug of `name`); `browser_profiles.delete` (`DELETE /browser-profiles/{profile_id}`, `config:admin`). Error codes: `browser_profile_not_found` (404), `browser_profile_name_taken` (409), `browser_profile_invalid_pattern` (422).
The `computer_profiles.*` methods (docs/COMPUTER.md, "Application profiles (c7)"): `computer_profiles.list` (`GET /computer-profiles`, any caller) and `computer_profiles.get` (`GET /computer-profiles/{profile_id}`, any caller) answer `{ id, name, description, mode, patterns, revision, created_at, updated_at }`; `computer_profiles.put` (`PUT /computer-profiles`, `config:admin`) and `computer_profiles.delete` (`DELETE /computer-profiles/{profile_id}`, `config:admin`). Patterns are `process:<file name>` or `title:<glob>`. Error codes: `computer_profile_not_found` (404), `computer_profile_name_taken` (409), `computer_profile_invalid_pattern` (422).

## Version history

`src/methods/Versions.ts` holds the history of the file-backed documents: `versions.keys`, `versions.list`, `versions.get`, `versions.diff`, `versions.restore` and `versions.purge`. The kind is part of the route (`/versions/{kind}/{key}`), taken from `DocumentKind` (`agent`, `prompt`, `skill`, `mcp_server`), and a version's `source` from `VersionSource` (`src/Versions.ts`, re-exported by the SDK with `diffDocuments` and `lineDiff`). The plan is [specs/VERSION_HISTORY_AND_PICKERS_PLAN.md](specs/VERSION_HISTORY_AND_PICKERS_PLAN.md); the rows are in [4.23 of the catalogue](specs/PROTOCOL_CATALOGUE.md).

- **Keys.** An agent `<scope>:<slug>`, a prompt `op_<operation>`, a skill its name, an MCP server its id. A `version` in a path is a number or `latest`; `versions.diff` also takes `builtin` for a prompt's shipped text.
- **Access.** Every `versions.*` method is `config:admin`: the history endpoints return stored content (agent instructions, skill bodies, MCP specs) to a ConfigAdmin caller, and the history is host-wide (there is no tenant). `versions.purge` hard-deletes the content of one version (never the latest).
- **The version number.** `agents.list` and `agents.get` carry `version`: the agent's revision number in this host's history (null for a shipped or bundle agent and for one never recorded). It is local to the host's history, not a portable identity: the portable one is `revision`. `PromptListed` and `PromptDetail` carry `version` too (0: the built-in runs and no override was recorded; null: no history is kept).
- **Writes.** `agents.save`, `prompts.set` and `skills.put` take `note` and `expected_revision`. `expected_revision` is the content hash the caller read (the agent's `revision`; the version's `content_hash` for a prompt or a skill): when the file now hashes differently the write is `version_conflict` (409) and nothing is written; **left out, the last write wins** (the behaviour before the history). Their results carry `version` (the version recorded, null when no history is kept) and `history: "skipped_too_large"` when the save worked but the version was over the size cap. `agents.delete`, `prompts.reset` and `mcp.servers.remove` record a tombstone first and carry its `version`; a failed record refuses the operation (`version_record_failed`, 503).
- **Restore.** `versions.restore` writes an old version back through the kind's own write path, so every check runs again, and appends a new version with `restored_from`; history is never rewritten. Restoring the latest is `changed: false`; a stale `expected_version` is `version_conflict`.
- **Errors.** `version_not_found` (404), `version_kind_unsupported` (422), `versions_not_configured` (503: a host without a database), `version_conflict` (409), `version_content_too_large` (422), `version_record_failed` (503), all from `AiErrorCode` and mapped in `wire/Errors.ts`.
- **Skills.** `skills.list` rows carry `origin` and `editable`; `skills.put` writes the SKILL.md and text files of a user-owned skill. With `previous_name` it renames that user-owned skill to `name` instead (which must match the `skill_md` front matter): the existing supporting files move with it and files named in `files` are added or replaced; a taken new name or a skill of another origin is `invalid_input`, a missing old name is `skill_not_found`, and a stale `expected_revision` (checked against the old skill) is `version_conflict`; a failed rename leaves the old skill as it was. The old name's history gets a tombstone and the new name starts at version 1 with `renamed_from`.
- **Token counts (an estimate).** `tokens.count` (`POST /api/v1/harness/tokens/count`, scope `*`, idempotent) takes `{ texts }` (1 to 100 strings, each at most 500000 characters; `invalid_input` otherwise) and answers `{ method, counts }`: one count per text, in order. `method` is `estimate` today: the host has no real tokenizer, so the count is a rough one by character class and is never exact. `skills.list`, `skills.get` and `skills.put` rows carry `tokens` (`{ listing, body, files }`: the line the model always sees, the instructions, the attached text files) and `tokens_method`; `tools.list` and `tools.get` rows carry `tokens` (the name, description and input schema the model is sent) and `tokens_method`. `tokens_method` is once per row. The seam for a real tokenizer is `countTexts` in `packages/core/src/TextTokens.ts`: a real counter replaces the estimator there and adds a `method` value; no caller changes.

  Skills also say what they refer to. `skills.list` rows carry `reference_count` and `broken_count`; `skills.get` (and the `skill` of `skills.put`) carries `references`: `tools` (`name`, `source` `declared`, `detected` or `own`, `status` `found`, `disabled`, `missing` or `ambiguous`, `server`, `plugin`, `candidates`) and `mcp_servers` (`id`, `source`, `status`). Both take an optional `session_id` (query): then `found` and `disabled` mean on or off in that session; with none, a mounted tool is `found`. `tools.get` carries `used_by_skills`, the skills that declare or mention the tool. `skills.list` rows also carry `scope` (`user`, `project` or null) and `linked_tools` (the script tools that name the skill); `tools.list` rows carry `scope` and `linked_skill` (set for a `script___<name>` tool, null otherwise; docs/SCRIPT_TOOLS.md). See `config/skills/README.md`.
- **Settings history.** The settings of a session type and of a session are append-only versions already, so they have no `versions.*` row: `session_types.settings.get` and `sessions.settings.get` take an optional `version`, `session_types.settings.versions` and `sessions.settings.versions` list every version newest first, `*.settings.diff` (`from`, `to`; 0 is the empty layer) answers the common `VersionDiff` shape over dotted setting keys (plus `runtime.*` for a type), and `*.settings.restore` (`version`, `expected_version`) writes an old version back as a new one through the update path, so every guard of an update runs again (the operator's right, `session_graph_fixed`, the widening guard, a stale `expected_version` is `settings_version_conflict`). A missing version is `settings_version_not_found`. The `config_change` hook payload carries `restored_from` for a restore. Access follows the update and the reads: `session_types.settings.restore` is `config:admin`, `sessions.settings.restore` is `sessions:write`, the other four are reads.

## The wire rules

- **Names.** Methods, params, fields and enum values are snake_case ([AGENTS.md](../AGENTS.md) naming rule). The SDK spells the same fields camelCase.
- **Values.** Timestamps are ISO 8601 UTC strings (`2026-12-02T09:30:00.000Z`), money is a decimal string, ids are opaque.
- **Pagination.** A request takes `cursor` and `limit`; a list answers `{ items, next_cursor }`, with `next_cursor` `null` on the last page and on a list that is not paged.
- **Envelope.** REST answers `{ ok: true, data }` or `{ ok: false, error: { code, message, details } }`; on the WebSocket the same split is a response frame `{ id, result }` or `{ id, error }`.
- **Turn trigger and assignment results.** `Turn.trigger` (`job_result`, from `TURN_TRIGGERS`) and `Turn.job_id` say that a subagent's result, not a person, started the turn; both are null otherwise. A queued request also carries `origin` (`RequestOrigin`, null for a person): a host-authored `assignment_result`, `assignment_question` or `background_result` with `outcome`, `job_id`, `session_id` and `tool`. Only the host's own delivery paths set it; it is never derived from message text or client metadata (the reserved metadata keys are refused with `invalid_input`), and the internal storage option is not exposed in `options`. `parseAssignmentResults(text)` (`DelegateResults.ts`, pure) reads the `<assignment_result>` blocks of a message into `AssignmentResult` objects (`job_id`, `call_id`, `status` of `DELEGATE_RESULT_STATUSES`, `session_id`, `issue`, `summary`, `text`) and returns the text outside them; clients render a card from it (docs/JOBS_AND_SUBAGENT_SESSIONS.md).
- **Errors.** `ERROR_TABLE` has every code with its HTTP status: the request refusals of the session services (grouped by class: 404, 403, 409, 422, with the overrides 413, 415, 429, 501, 503), the protocol codes the server raises (`invalid_params`, `unauthenticated`, `forbidden_scope`, `not_implemented`, ...; the `auth` seam's `auth_invalid`, `token_expired`, `token_revoked`, `auth_required` are 401, `token_admin_required` 403, `token_not_found` 404, `host_disposed` 503: the host was disposed and refuses new work), the lookup codes of `models.get` and `unknown_setting` and `unresolvable_settings`, `idempotency_key_taken` (409) and `type_settings_forbidden` and `session_settings_forbidden` (403), and the `AiErrorCode` values a turn carries (`status: null`: they are data on a `202` or in the feed, never an HTTP status). `AI_ERROR_CODES` is kept equal to the core's `AiErrorCode` by a test. `WireErrorCode` names the codes a server, a client or a UI spells in code (a test keeps each a row of the table; `tests/guards` fails on the literal elsewhere), and `responseStatusOf(code)` is the one lookup of a response status.
- **Version.** `PROTOCOL_VERSION` is 1 and the supported range is `{ min: 1, max: 1 }` (`versionsMeet`, `negotiate`).

### Case mapping

`fromWire(schema, value)` turns a wire value into the SDK's camelCase (`session_id` to `sessionId`, `input_cache_write_1h` to `inputCacheWrite1h`); `toWire(schema, value)` does the reverse by looking up the schema's own keys, so a key with a digit round trips. The schema is in wire spelling and drives the walk. Never converted:

- **Open maps**: `z.record` and `z.unknown` keep their keys (`labels`, `metadata`, a tool `input`, `error.details`, `client_data`); the values of a record are still walked by its value schema.
- **`verbatim` schemas** (`src/wire/Verbatim.ts`), the catalogue's two documented exceptions, and everything under them: **E1** `settings` and `call` (a sparse `AiAgentConfig` or `SessionConfig`, camelCase, keyed by tool names); **E2** the feed line (`{ v, c, e }`, the trace line as the writer stores it, with `turnId`, `toolUseId` and the like). The mark is declared on the schema (`verbatim(schema, why)`) and shows in the generated JSON Schema as `x-wire-case: "verbatim"`.

### WebSocket messages

One endpoint, `/api/v1/harness/ws`, subprotocol `agent-harness.v1`. A frame is one of four kinds told apart by its members: a **request** (`id`, `method`, `params`), a **response** (`id` and `result` or `error`; a subscription answers `{ sub, cursor }`), a **notification** (`sub`, `cursor`, `event`) or a **control** message (`ctl`: `auth.hello`, `auth.ok`, `auth.error`, `ping`, `pong`, `unsubscribe`, `unsubscribed`, `closed`, `goodbye`). `closed.reason` is `ended`, `lagged`, `access_lost` or `error` (`ClosedReasonCode`); `goodbye.reason` is `shutting_down` (`GoodbyeReason`). The `loop` of a `host.events` event is a `HostLoop`: `embedding`, `files`, `recovery`, `turns`, `turn` (a detached turn) or `changes`. Because there is no tag, `WsFrame` is a union of strict objects with disjoint required members and `frameKind(value)` names the kind; the controls are discriminated on `ctl`.

### The feed

`FeedLine` is `{ v: 1, c, e }` with `c` one of `commit`, `observe`, `session`, `marker`, and `e` an event discriminated on `kind`: the 46 loop events, the 3 `hook.*` events (`hook.started`, `hook.completed`, `hook.failed`, class `observe`; the catalogue predates them, so they come from [HOOKS.md](HOOKS.md)), the 14 session events and the 3 markers (`feed.gap`, `feed.end`, `trace.dropped`). The catalogue lists the payload field names of each event, not their types: a field whose type the catalogue or the code states is typed, the rest are `unknown` and optional. The `state` of a `turn.ended` line is a turn state word (`TURN_STATES`), not the engine outcome word. `feed.end` repeats the `seq` of the last event: a reader applies it even when that `seq` is not new. A client that does not know a `kind` ignores it.

### Server-Sent Events

Every stream method is also served as Server-Sent Events (SSE) by one generic adaptor. The route of a stream is `stream.sse.route`: a path under `/api/v1/harness` with `{param}` placeholders, like a REST route. The params that are not in the path come from the query string, with the same coercion as REST. `sseRoutes()` (`src/Sse.ts`) lists every stream method with its `route` and its `ticketRoute` (`<route>/ticket`), derived from the catalogue, so a route cannot exist that the catalogue does not describe. For example, `plugin_data.subscribe` is `GET /api/v1/harness/plugin-data/{plugin}/{collection}/events`.

An SSE frame carries the same JSON as the WebSocket notification:

| Field | Value |
|---|---|
| `id` | The cursor of the item. A client resumes with it |
| `event` | The `kind` of the event (or its `op`); else `message`. A gap is `gap` (`SseEventName.Gap`) |
| `data` | The JSON of the notification's `event` |

- The first frames are `retry: 3000` (`SSE_RETRY_MS`) and the comment `: open` (`SSE_OPEN_COMMENT`), so a browser `EventSource` opens at once.
- After 15 seconds of silence the server sends the comment `: ping` (`SSE_PING_SECONDS`).
- A bus gap is sent as `event: gap` with `{ kind: "gap", floor, head }`, as on the WebSocket.
- Before the server ends the stream it sends `event: closed` (`SseEventName.Closed`) with `{ reason, cursor?, error? }`. `reason` is `ended`, `lagged`, `access_lost` or `error` (`ClosedReasonCode`).
- A client resumes with the `Last-Event-ID` header (a browser sends it by itself) or the `after` query param.
- A browser `EventSource` cannot send an `Authorization` header. It asks for a **stream ticket**: `POST <route>/ticket` with the bearer token and the params of the stream answers `{ ok: true, data: { ticket, expires_at } }`. `GET <route>?ticket=<ticket>` then opens the stream with no header. A ticket lives 60 seconds (`STREAM_TICKET_TTL_SECONDS`), works once, and is bound to the method, the params and the scopes of its token. A second use or an expired ticket is `unauthenticated` (401). A token never goes into a URL.

The server side is in [API_SERVER.md](API_SERVER.md), "Server-Sent Events".

## Adding a method

1. Add `defineMethod({ ... })` to the file of its domain in `src/methods/` (a new domain: a new file, exported from `src/methods/index.ts` and added to `DOMAINS` and `METHODS`). Write `params` as a strict object in snake_case with the catalogue's types and limits; reuse the views of `src/wire/Views.ts`. A shared object gets an id in the `NAMED` table at the end of that file, so a generated document names it once.
2. For a stream method, set `stream.sse.route` (every stream needs one). Put its `{param}` placeholders in `params`, pick its `scope` (add a row to `SCOPE_TABLE` only for a new scope), list its `errors` (every code must be in `ERROR_TABLE`; a new code goes in `src/wire/Errors.ts`).
3. Add it to `docs/specs/PROTOCOL_CATALOGUE.md` first: the consistency test (`tests/protocol/Registry.test.ts`) compares names, transports, routes, host status, params and errors with the document, and the count assertions (80, and 69, 6 and 5) change with it.
4. Run `bun run protocol:generate` and commit the two generated files; `tests/protocol/Generated.test.ts` fails when they are out of date.

## The generators

`bun run protocol:generate` rewrites `packages/protocol/generated/`:

| File | From | Holds |
|---|---|---|
| `openapi.json` | `toOpenApi()` | OpenAPI 3.1: an operation per REST route (alternative routes included) with its path, query, header and body parameters, the envelope as the response, one error response per status with the codes in `x-error-codes`, the `bearerAuth` scheme, `/healthz` and `/api/v1/harness/meta`; `x-method`, `x-scope`, `x-transport`, `x-host`, `x-idempotent` on each operation; named views under `components.schemas` |
| `ws.schema.json` | `toJsonSchemaBundle()` | JSON Schema 2020-12: the frames, the control messages, the feed line and its markers, and for each method with a WebSocket form its params, result and event (`x-methods` maps the names) |

Both use zod's own converter (`z.toJSONSchema`), with no extra dependency. What JSON Schema cannot say is left to the code: the UTC rule of a timestamp (it is a `format: date-time` string), "at least one of" on `memory.facts.edit`, and the `idempotency_key` param, which is the `Idempotency-Key` header on REST (it is a header parameter in the document). `bun scripts/GenerateProtocol.ts --check` exits non-zero when a file is out of date.

## How a transport uses the registry

- **The server** walks `METHOD_LIST`: for each method with a `rest` binding it mounts the route (the placeholders and the `query` names are read from `params`), parses path, query and body against `params` (unknown members are refused: the schemas are strict), calls the host method named by `host`, and wraps the result in the envelope; for a `ws` or `rest+ws` method it dispatches request frames by `method`, and for a method with `stream` it answers `{ sub, cursor }` and pushes notifications shaped by `stream.event`. It resolves the token to a caller and a tenant, which are never params.
- **The SDK and the CLI** derive one function per method from `params` and `result`, call `toWire` on the params and `fromWire` on the result, and choose the transport from `transport`. A method moves to the other transport by changing the catalogue, not the code.
- **The app** uses the SDK; the OpenAPI document is for tools and for people reading the REST surface.

Nothing here is a server: the routes, the host methods marked `NEW` and the SDK are separate tracks.

## Automation source catalogue

`client.automation.scripts.create({ sessionId, name, source, manifest: { apiVersion: 1, language: "typescript" } })` saves executable source without executing it. `update` names `scriptId` and `expectedRevision` along with the complete new name/source/manifest; stale saves return `version_conflict` (HTTP 409). Source is limited to 256 KiB of valid UTF-8. CRLF, Unicode and literal secret-like text are preserved exactly, and `sourceSha256` hashes the original bytes. Keep credentials outside source: the catalogue does not redact executable code.

`list({ sessionId, limit?, cursor? })` pages active script summaries without source; `get({ scriptId, revision? })` returns source and metadata of a current or historical revision. `delete({ scriptId, expectedRevision })` tombstones the current script and can be repeated with that same revision. Historical reads remain available with an explicit revision while the session exists. Generic configuration version reads, restore, purge and pruning cannot bypass session source ownership. Source history is retained; no automation-specific retention collector is shipped yet.

Reads need `automation:read` and session View; saves need `automation:write` and session Run; deletion additionally needs session Admin. Foreign or invisible sessions/scripts answer 404. Persisted catalogue changes publish `automation.script_changed` through the existing transactional bus, carrying only session/script ids, revision and state. The SDK surface derives from the protocol catalogue for both local and REST transports. This slice exposes no run methods, agent tools or editor UI; runtime isolation remains a separate release gate.
