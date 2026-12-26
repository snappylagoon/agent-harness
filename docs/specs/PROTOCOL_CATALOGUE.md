# Protocol catalogue

Status: built, with the amendments listed in the decisions of docs/PROTOCOL.md (open points 12 and 14 resolved, new error codes), written against `87204e2` (the SDK, CLI, API and UI plan, [SDK_CLI_API_UI_PLAN.md](SDK_CLI_API_UI_PLAN.md)). Nothing here is built: it is the reference the `protocol` package (track P0) is written from. Every field, type and code below was read from the code at that commit (`packages/host`, `packages/sessions`, `packages/core`, `packages/agent`, `packages/plugin-trace`, `packages/plugin-models`); what the code does not have yet is marked **NEW**, with what the host method must do. A design choice that is not forced by the code is a decision of this document, listed in [Open points](#6-open-points) so the owner can change it.

**Routes (2026-12-08, as built by [API_SHAPE_PLAN.md](API_SHAPE_PLAN.md)).** Every REST route in this catalogue sits under one prefix, and the WebSocket under a path of the same prefix. The strings live in `packages/protocol/src/wire/Prefixes.ts` and nothing else writes them: `HARNESS_PREFIX = "/api/v1/harness"` (this catalogue: sessions, agents, memory, config, and the server's own `meta`, `whoami` and `shutdown`), `WS_PATH = HARNESS_PREFIX + "/ws"`, and `AI_PREFIX = "/api/v1/ai"` (the stateless model API, OpenRouter-shaped, driven by the kinds table of `packages/core/src/ai/Kinds.ts`). **The model API is outside this catalogue**: its routes are not methods, have no WebSocket form and are described in `docs/AI_API.md`. `/healthz` stays at the root. Where older text here says `/v1/`, read `/api/v1/harness/`. The four `turns.feedback.*` methods have the REST routes of [4.3](#43-turns) (one route for the turn, an alternative for a message). The counts of [4.15](#415-counts) were re-counted against the code on that date.

The rules of [AGENTS.md](../../AGENTS.md) apply: the server and the SDK reach the core only through the host handle (`docs/HOST.md`), the tenant is the host's and never a parameter (`docs/REVIEW_GUIDE.md`, rule 4), and visibility is the access seam's.

## 0. How to read this document

| Term | Meaning |
|---|---|
| **EXISTS** | The host handle (`packages/host/src/Host.ts`) has the method and its input and output are what the protocol needs. |
| **EXTEND** | The host has the method, but its input or output must change (the change is stated). |
| **NEW** | No host method. The row says which service it is thin over (every service named exists in `packages/sessions/src/services`), or what is missing below the service. |
| **SERVER** | No host method is needed: the server answers from its own state (the token, the version). |
| **transport** | `rest`, `ws` or `rest+ws` (see [2.3](#23-which-transport-a-method-uses)). |
| **Access** | The `SessionAction` the service asks of the access policy (`sessions/src/Access.ts`): `view`, `run`, `admin` (one session), `search_memory`, `search_history`, `read_full` (the caller, no session), or **tenant admin** (`canAdminTenant`: the policy lets the caller view every session of the tenant). A session the caller may not `view` is answered as *not found* (its existence is not leaked); one it may view but not `run` or `admin` is `session_forbidden`. |
| **wire view** | The JSON shape of a record: the record's fields in snake_case, minus the fields the view omits (stated per type in [3](#3-shared-types)). |

Method counts and the NEW list are in [4.15](#415-counts) and [5](#5-the-host-gaps-summary).

## 1. Conventions

### 1.1 Names

| Thing | Rule | Examples |
|---|---|---|
| Method | dotted, lowercase, every segment snake_case; `domain.noun.verb` where a noun group exists | `sessions.create`, `turns.follow`, `files.attach`, `memory.facts.list`, `memory.admin.tombstones.lift` |
| Wire field, query parameter, enum value | snake_case (AGENTS.md: "tool names, tool arguments, wire enum values"; the enum values already are: `final_answer`, `turn_edges`) | `session_id`, `next_cursor`, `awaiting_approval` |
| SDK field | camelCase, derived from the catalogue by one deterministic rule: `_x` becomes `X` on the fixed field names the catalogue declares | `session_id` to `sessionId` |
| Open-ended maps | **never converted**: their keys belong to the caller or to a schema outside this catalogue | `labels`, `metadata`, `client_data`, tool `input`, `error.details`, `settings` (see E1) |

Two documented exceptions to the snake_case rule, because converting them would corrupt data (open point 1):

- **E1** `settings` (a sparse `AiAgentConfig` or `SessionConfig`) is passed through exactly as its schema spells it (camelCase, for example `agent.budget.maxSteps`), because it holds maps keyed by tool names and the like. The setting *keys* given to `config.explain` are accepted in both spellings (`files.max_bytes` and `files.maxBytes`: `spelledAsKey` in `host/src/Explain.ts` already does this) and answered in the spelling that was asked.
- **E2** The `event` of a `turns.follow` notification is the trace line `{ v, c, e }` as the trace writer stores it (`sessions/src/Feed.ts`): `e` keeps the event's own field names (`turnId`, `toolUseId`, `callId`). A reader of the live feed and of the stored trace then reads both the same way.

### 1.2 Values

| Value | Wire form |
|---|---|
| Id | an opaque string. The repository's ids are dashed UUID v4 (`newId()` in `core/src/Ids.ts`: sessions, timelines, turns, messages, files, facts, requests, approval records, tombstones). **Not UUIDs:** a job id (`j_` and 12 hex characters, `newJobId`), an ask id (`approve:<tool_use_id>` for a tool approval; the ask's own id for a question), a `tool_use_id` (the provider's), a session type `code`, a model address (`<provider>:<model>`, split on the first colon). Clients must not parse ids. |
| Timestamp | ISO 8601 in UTC with milliseconds and `Z` (`Date.toISOString()`), for example `2026-12-02T09:30:00.000Z`. A date with no time (`expires_on` of a model) is `YYYY-MM-DD`. |
| Money | a decimal string, never a number: `cost_usd: "0.0123"`. `null` when unpriced; a total with unpriced parts says so (`unpriced_turns`, `unpriced_messages`). |
| Bytes | an integer count (`bytes`). File content moves only over REST as a raw body ([2.1.5](#215-files-raw-bodies-and-ranges)); a JSON body never carries file bytes (see open point 9). |
| Enum | the snake_case string of the code constant (`SessionState`, `SessionTurnState`, `SearchMode`, `HistorySource`, `ReadScope`, `FileIngestState`, ...). |
| Absent versus null | a field the record always has is always present (possibly `null`); a field the service leaves out (`summary`, `notice`, `edges`) is absent, not `null`. |

### 1.3 Caller and tenant

- The caller is **never a parameter**. The server resolves the bearer token (REST) or the `auth.hello` token (WebSocket) to an `AiCaller` (`{ id, name, kind }`, `kind` is `user` or `service`, `core/src/Caller.ts`) and a tenant, and passes both to the host.
- `tenant` is **absent from every params object**, as it is absent from `searchHistory`, `readHistory` and `searchMemory` (the host fills `this.tenant`). Where a service takes a `tenant` input (`createSession`, the memory admin services), the host method fills it from the caller's resolved tenant; a params object that names one is refused `invalid_input` (unknown member). A result may carry `tenant` (always the caller's own).
- `whoami` and `auth.ok` return `{ caller, tenant }`. Nothing else in the protocol names a person other than by `caller.id` (`owner_id`, `created_by`, `decided_by`, `answered_by`, `reviewed_by`, `author_id`).
- The tenant is today the host's one value (`IHost.tenant`, the `tenant` seam), and `host.createSession` does not fill it (the session gets `DEFAULT_TENANT` unless the input names one). A server for more than one tenant needs a per-call tenant on the host (gap **G0**, [5](#5-the-host-gaps-summary)).

### 1.4 Pagination

One shape for every list: request `cursor` (opaque string, optional) and `limit` (integer, optional); result `{ items: [...], next_cursor: string | null }`. A cursor is valid only for the method and filters that produced it (`invalid_cursor`, `bad_cursor`). Where the service pages today the cursor is its own (`sessions.list`, `memory.admin.*`, `history.read`); where it does not, the list returns everything and `next_cursor` is `null`; the `limit` column of each method gives the bounds the service enforces.

| List | Paged today | Bounds |
|---|---|---|
| `sessions.list` | yes: `cursor`, `limit` | 1 to 200, default 50, newest activity first |
| `sessions.transcript` | by depth: `after_depth`, `limit` (the service's `afterDepth`/`nextAfterDepth`); the wire exposes it as `cursor` (the depth as a string) | 1 to 200, default 20 turns |
| `history.read` | yes | `limit` 1 to 100 default 20, `max_chars` 200 to 100000 default 20000 |
| `memory.admin.tombstones.list`, `memory.admin.export` | yes | 1 to 500 (default 100), 1 to 1000 (default 200) |
| `turns.queue.list`, `jobs.list`, `history.search`, `memory.search` | `limit` only | 1 to 500 (100), default 200, 1 to 100 (20), 1 to 100 (20) |
| every other list | no | the whole list |

### 1.5 Idempotency

An `Idempotency-Key` header (REST) or an `idempotency_key` param (WebSocket) is accepted by the methods whose service has a key; the server maps it to the service's own field. A header on any other method is ignored.

| Method | Service field | Scope | Repeat returns |
|---|---|---|---|
| `sessions.create` | `idempotencyKey`, with `trigger` and `source` | `(tenant, trigger, source, key)` | the first session, `created: false` (an owner other than the caller's is returned too: see open point 12) |
| `turns.start`, `turns.steer` | `idempotencyKey` (the queue request's key) | the session | the first request, `created: false` |
| `turns.start` | `externalRef` (a client turn id) | the tenant | the first turn (`external_ref_taken` when it belongs to another session) |
| `turns.answer` | implicit: `answer:<turn_id>:<ask_id>` | the turn and ask | the first request |
| `memory.facts.import` | `external_key` per fact | the session | the first fact, flagged not new |
| every cancel, delete and remove | none needed | | a second cancel is `changed: false`; a second delete of a gone id is `*_not_found` |

`files.attach` has no key: the blob is content-addressed (the same bytes store once) but each attach makes a new file row (open point 11).

### 1.6 The error envelope

Every REST response with a JSON body, and every WebSocket response, is one of:

```json
{ "ok": true,  "data": { } }
{ "ok": false, "error": { "code": "session_not_found", "message": "no session 7b0e...", "details": null } }
```

On the WebSocket the envelope is split across the response frame (`{ id, result }` or `{ id, error }`, [2.2.2](#222-the-four-message-kinds)); `error` has the same three members. `code` is the stable word a client switches on; `message` is for a person and may change; `details` is the service's `detail` object (`SessionError.detail`) or `null`: for example `mode_unavailable` carries `{ mode, allowed }`, `memory_superseded` carries `{ current_memory_id }`, `file_unsupported` carries `{ media_type }`, `file_too_large` carries `{ max_bytes }`, `file_limit_reached` carries `{ max_per_session }`.

A failed *turn* is not a failed request: `turns.start` answers `202` and the failure is the turn's `state`, `error_code`, `cause_code` and the `turn.ended` event.

### 1.7 Error codes and their HTTP status

**A. Request refusals.** Raised by the session services as `SessionNotFound`, `SessionForbidden`, `SessionConflict`, `SessionRefused` (`sessions/src/Errors.ts`: 404, 403, 409, 422 "usual status"). The class is the default status; a code listed under *override* has the status given. Codes are grouped by class. `timeline_not_found` is raised both as a not-found (`Support.ts`, `SessionTurns.ts`) and as a refusal (`QueueDrain.ts`): it maps to 404 (open point 15).

| Status | Class | Codes |
|---|---|---|
| 404 | not found | `self_edit_not_found`, `session_not_found`, `branch_not_found`, `turn_not_found`, `timeline_not_found`, `message_not_found`, `user_message_not_found`, `request_not_found`, `command_not_found`, `ask_not_found`, `feedback_not_found`, `job_not_found`, `timer_not_found`, `memory_not_found`, `memory_label_not_found`, `tombstone_not_found`, `session_type_not_found`, `settings_version_not_found`, `operation_run_not_found`, `file_not_found`, `mcp_server_not_found`, `skill_not_found`, `tool_not_found`, `tool_group_not_found`, `agent_not_found`, `workspace_folder_not_found`, `prompt_not_found`, `user_prompt_not_found`, `project_not_found`, `project_repo_not_found`, `worktree_not_found`, `issue_not_found`, `webhook_not_found`, `inbound_hook_not_found`, `terminal_not_found`, `speech_session_not_found` |
| 403 | forbidden | `session_forbidden`, `attribution_rejected`, `rater_not_a_person`, `answer_not_by_caller`, `history_search_forbidden`, `memory_search_forbidden`, `read_full_forbidden`, `memory_admin_forbidden`, `memory_remove_forbidden`, `command_forbidden`, `tombstone_lift_forbidden`, `type_settings_forbidden`, `session_settings_forbidden`, `workspace_folder_forbidden`, `project_forbidden`, `agent_read_only`, `user_prompt_read_only` |
| 409 | conflict | `self_edit_conflict`, `turn_in_progress`, `nothing_to_commit`, `git_failed`, `session_state`, `session_being_made`, `session_type_exists`, `session_type_in_use`, `session_graph_fixed`, `settings_version_conflict`, `turn_in_flight`, `timeline_exists`, `session_busy`, `turn_running`, `turn_not_terminal`, `turn_not_pending`, `turn_not_waiting`, `turn_closed`, `turn_abandoned`, `not_awaiting`, `not_pending`, `already_resolved`, `ambiguous_ask`, `external_ref_taken`, `history_ambiguous`, `history_incomplete`, `memory_busy`, `memory_label_exists`, `memory_label_system`, `memory_label_in_use`, `tool_group_name_taken`, `idempotency_key_taken`, `project_conflict`, `project_repo_duplicate`, `project_slug_taken`, `project_repo_dirty`, `worktree_dirty`, `worktree_in_use`, `worktree_unmerged`, `worktree_at_risk`, `task_folder_missing`, `task_folder_required`, `branch_checked_out_elsewhere`, `working_tree_dirty`, `switch_busy`, `delivery_pending`, `queue_locked`, `queue_lease_lost`, `queue_lease_expired`, `request_not_queued`, `request_not_a_steer`, `invalid_request_attempt`, `request_not_uncertain`, `attempt_mismatch`, `attempt_already_resolved`, `replacement_missing`; override of a refusal: `task_folder_writer_busy` (a tool refusal, never an HTTP error: a write tool or a writing `bash` command of a session that is not the writer of its task folder), `file_limit_reached`, `terminal_not_shared`, `mcp_server_exists`, `agent_exists`, `user_prompt_exists`, `inbound_hook_exists`, `speech_session_busy` |
| 422 | refused | `self_edit_invalid`, `no_model_configured`, `invalid_input`, `invalid_cursor`, `bad_cursor`, `invalid_limit`, `approval_needs_answer`, `invalid_answer`, `cancel_is_not_a_resolution`, `conflicting_resolutions`, `redirect_is_a_steer`, `resolution_not_outstanding`, `not_due`, `not_a_steer`, `not_a_user_message`, `not_running`, `not_steerable`, `command_disabled`, `command_invalid_arguments`, `command_needs_confirmation`, `empty_user_message`, `escalation_unbound`, `feedback_not_collected`, `message_not_rateable`, `graph_setting_not_allowed`, `session_graph_required`, `unknown_session_graph`, `unknown_harness`, `unknown_session_type`, `unknown_timeline`, `state_not_settable`, `turn_not_on_timeline`, `not_a_final_answer`, `not_an_assistant_message`, `history_unusable`, `memory_kind_not_allowed`, `memory_label_invalid`, `memory_not_shared`, `not_resolved`, `memory_superseded`, `nothing_to_edit`, `nothing_to_remember_from`, `unknown_operation`, `operation_not_runnable`, `nothing_to_run`, `operation_failed`, `no_workspace`, `invalid_export_name`, `mode_unavailable`, `bad_pattern`, `pattern_too_long`, `search_timeout`, `tenant_required`, `no_live_feed`, `no_agent_spec`, `no_mcp_endpoints`, `no_redactor`, `no_store`, `no_tool_source`, `mcp_not_allowed`, `mcp_auth_unsupported`, `mcp_token_unavailable`, `mcp_server_invalid`, `mcp_server_refused`, `workspace_folder_invalid`, `project_path_invalid`, `project_url_invalid`, `project_clone_failed`, `project_owner_required`, `workspace_name_invalid`, `worktree_hook_refused`, `binary_file`, `agent_unresolved`, `agent_invalid`, `prompt_invalid`, `user_prompt_invalid`, `model_invalid`, `inbound_hook_invalid`, `terminal_cwd_invalid`, `terminal_shell_not_found`, `protected_path`, `harness_no_login_command`, `tool_group_derived`, `speech_consent_required`, `speech_model_missing`, `duplicate_risk_unacknowledged` |
| 413 | override | `file_too_large`, `terminal_input_too_large` |
| 415 | override | `file_unsupported` |
| 429 | override | `queue_full`, `limit_reached`, `terminal_limit_reached` |
| 501 | override | `files_not_configured`, `trace_not_configured`, `mcp_not_configured`, `workspace_folders_not_configured`, `agents_not_configured`, `prompts_not_configured`, `user_prompts_not_configured`, `models_not_configured` |
| 502 | override | `mcp_connect_failed`, `speech_engine_failed`, `speech_download_failed` |
| 503 | override | `no_agent_source`, `terminals_not_configured`, `speech_not_available` |

The four `file_*` codes and `files_not_configured` are `AiErrorCode` members (`FileLimitReached`, `FileNotFound`, `FileTooLarge`, `FileUnsupported`, `FilesNotConfigured`) written by `SessionFiles.ts` through `SessionRefused` or `SessionNotFound`. `invalid_input` is also how a params object that fails its schema is refused (the schema's issues are in `details.issues`, NEW). The codes of `Spec.ts` (`no_agent_spec`, `no_tool_source`, `mcp_*`, `no_redactor`, `no_store`, `no_mcp_endpoints`) are raised only when a turn carries a client `AgentSpec`, which the protocol does not expose (open point 6); they are listed because a turn started from the queue can still raise them.

**B. Protocol codes (NEW).** Not raised by any service; raised by the server and the SDK. They are in neither `AiErrorCode` nor the session errors and must be added to a shared home (AGENTS.md "wire strings have one home").

| Status | Code | When |
|---|---|---|
| 400 | `invalid_params` | the body or query is not JSON, or a member has the wrong type (a schema failure is `invalid_input` when it is the service's, `invalid_params` when it is the envelope's) |
| 401 | `unauthenticated` | no token, an unknown or expired token; `WWW-Authenticate: Bearer` |
| 403 | `forbidden_scope` | the token's scope does not include the method (for example a read-only token calling `turns.start`) |
| 401 | `auth_invalid`, `token_expired`, `token_revoked`, `auth_required` | the codes the `auth` seam refuses a token with (`AiErrorCode`). The server answers every refused token `unauthenticated` and puts the seam's code in `details.reason`, so a client learns nothing about which tokens exist |
| 403 | `token_admin_required` | a token method that needs a tenant administrator |
| 404 | `token_not_found` | a token id that is not in the actor's tenant |
| 404 | `method_not_found` | no such route or method |
| 405 | `method_not_allowed` | the verb is not the route's |
| 406 | `protocol_version_unsupported` | the client's version range does not meet the server's |
| 408 | `request_timeout` | a non-stream request ran past the server's limit |
| 409 | `idempotency_conflict` | the same `Idempotency-Key` with different params (not detected: a key another caller used is `idempotency_key_taken`, 409, below; see open point 12) |
| 413 | `payload_too_large` | a JSON body past the server's limit (a file past its limit is `file_too_large`) |
| 415 | `unsupported_media_type` | a JSON route given another `Content-Type` |
| 416 | `range_not_satisfiable` | a file range past the end (the service would clamp it) |
| 429 | `rate_limited` | the server's own limit; `Retry-After` |
| 501 | `not_implemented` | a method of the catalogue the server has no host call for (none since every method is bound: the code stays for a future method added before its binding) |
| 500 | `internal_error` | an unclassified failure: the server logs it with the request id and answers this code, never the message of the thrown value |
| 503 | `shutting_down` | the server is stopping (`host.dispose()` running) |
| WS | `subscription_not_found`, `too_many_subscriptions` | see [2.2](#22-websocket) |

**L. Lookup codes.** Raised by `models.get` and `config.explain`, in no other list: `malformed_address` (422), `unknown_provider` (404), `provider_disabled` (409), `unknown_model` (404), `model_disabled` (409), `unknown_lab_model` (422), `unresolvable_settings` (422), `unknown_setting` (422).

**C. Codes a client sees inside a turn.** They are values of `turn.error_code`, `turn.cause_code` and the events `request.refused`, `turn.ended`, `model.failed`; they reach a client as data on a `202` or in the feed, never as an HTTP status.

- `error_code` / `AiErrorCode` (`core/src/ErrorCodes.ts`, all 62 members): `approval_denied`, `ask_failed`, `budget_spent`, `canceled`, `catalogue_unavailable`, `cli_api_error`, `cli_exit_code`, `cli_no_result`, `cli_route_unresolvable`, `cli_route_unsupported`, `closed`, `content_filter`, `context_overflow`, `context_window_exceeded`, `deferral_unavailable`, `denied_by_rule`, `embedding_count`, `executor_lost`, `failed`, `fake_down`, `file_limit_reached`, `file_not_found`, `file_too_large`, `file_unsupported`, `files_not_configured`, `harness_cannot_suspend`, `harness_ended_silently`, `http_error`, `incomplete_stream`, `inconsistent_response`, `invalid_context`, `invalid_output`, `invalid_request`, `malformed_frame`, `malformed_response`, `malformed_tool_input`, `missing_usage`, `model_not_pulled`, `not_answerable`, `not_approved`, `not_asked`, `not_granted`, `nothing_to_read`, `nothing_to_summarize`, `output_truncated`, `question_expired`, `routing_failed`, `stream_error`, `stream_incomplete`, `timed_out`, `timeout`, `tools_unavailable`, `unknown_tool`, `unreachable`, `unresolvable_settings`, `unsent_message`, `unsupported_content`, `unsupported_kind`, `unsupported_model`, `unsupported_setting`, `unsupported_source`, `unsupported_value`. Their meaning belongs to the module that raises them; the protocol passes them through unchanged.
- `error` objects inside events (`AiCallError`, `core/src/Errors.ts`): `{ kind, code, message, retryable, partial }`, `kind` one of `transport`, `throttle`, `request`, `content_filter`, `canceled`.
- `cause_category` (`AiCauseCategory`): `budget`, `model`, `approval`, `ask`, `tools`, `runtime`, `cancel`, `request`, `internal`. `cause_code` (`AiCauseCode`): `budget_steps`, `budget_tokens`, `budget_cost`, `budget_seconds`, `output_truncated`, `context_window_exceeded`, `content_filter`, `model_refused_request`, `model_throttled`, `model_unavailable`, `model_stream_incomplete`, `approval_timeout`, `approval_declined`, `approver_failed`, `denied_by_rule`, `question_expired`, `ask_failed`, `tools_unavailable`, `runtime_unavailable`, `runtime_rejected`, `placement_refused`, `no_runtime`, `turn_lost`, `worker_lost`, `connection_lost`, `database_busy`, `canceled_by_user`, `canceled_by_session`, `canceled_by_system`, `invalid_request`, `invalid_context`, `harness_unsupported`, `internal_error`, `routing_failed`.

**D. Not coded today.** Three failures a method can reach are plain exceptions, not coded errors; the host method must catch them and throw a coded one (gaps in [5](#5-the-host-gaps-summary)): `UnknownSettingError` from `host.explain` (to be `unknown_setting`, status 422, `details.matches`); `RangeError` from `clampRange` on a bad file range (to be `range_not_satisfiable`); `Error("no session ...")` from `buildSessionTrace` (to be `session_not_found`).

## 2. Transports

### 2.1 REST

#### 2.1.1 Requests

| Item | Rule |
|---|---|
| Base | `/api/v1/harness`. Resource-style routes; the verb and route of each method are in its catalogue block. |
| Auth | `Authorization: Bearer <token>` on every route except `GET /healthz`. A token resolves to `{ caller, tenant }`. |
| Version | `Protocol-Version: <integer>` request header (optional; absent means the server's). The server answers with the same header. Outside its range: `406 protocol_version_unsupported` with `details: { min, max }`. |
| Body | JSON (`Content-Type: application/json`), UTF-8, at most 1 MiB (proposed default; the file routes have their own limit). Unknown members are refused (`invalid_input`), as the services' strict schemas do. |
| Query | the params of a `GET` or `DELETE`: scalars, lists of scalars (repeated: `tags=a&tags=b`) and a map of strings (repeated `label=key:value`, which is how `labels` is written in a query). |
| Request id | the server sets `X-Request-Id` on every response and logs it with the caller id and the method, never the body (plan, "Observability"). |
| Safe reads with a structured body | `history.search`, `history.read`, `memory.search` and `config.explain` take nested params (a `labels` map, a `turns` range, a `call` object), so they are `POST` routes that change nothing. They are marked *safe* and may be retried freely. |

#### 2.1.2 Responses

| Status | When |
|---|---|
| `200` | success with a body `{ ok: true, data }` |
| `201` | a resource was created (`Location` names it): `sessions.create`, `sessions.branch_from_message`, `files.attach`, `memory.facts.add` |
| `202` | work was accepted and runs on: `turns.start`, `turns.steer`, `sessions.regenerate`, `sessions.edit_and_regenerate` (the result names the turn; follow it) |
| `206` | a file range |
| `4xx`, `5xx` | `{ ok: false, error }` with the status of [1.7](#17-error-codes-and-their-http-status) |

There is no `204`: a delete answers `200` with the service's output (`deleted`, `removed`), because the output carries what the caller needs (`forks_detached`, `removed_ids`).

#### 2.1.3 The routes at a glance

The full route of each method is in its block; this is the shape.

```text
GET    /healthz                                   GET    /api/v1/harness/meta                 GET /api/v1/harness/whoami
POST   /api/v1/harness/sessions                               GET    /api/v1/harness/sessions             GET|PATCH|DELETE /api/v1/harness/sessions/{session_id}
POST   /api/v1/harness/sessions/{session_id}/turns           GET    /api/v1/harness/sessions/{session_id}/turns
GET    /api/v1/harness/sessions/{session_id}/turns/{turn_id}  POST   .../turns/{turn_id}/cancel|answers|regenerate|edit
POST|GET|PUT|PATCH|DELETE  .../turns/{turn_id}/feedback
GET    /api/v1/harness/sessions/{session_id}/approvals        POST   .../approvals/{ask_id}/answer
GET    /api/v1/harness/approvals/inbox                        POST   .../approvals/{approval_id}/claim|release
POST   /api/v1/harness/sessions/{session_id}/files?name=      GET    /api/v1/harness/files/{file_id}[/content|/units]
POST   /api/v1/harness/history/search                         POST   /api/v1/harness/sessions/{session_id}/history/read
POST   /api/v1/harness/memory/search                          .../memory/facts, /api/v1/harness/memory/facts/{memory_id}
GET    /api/v1/harness/models                                 GET    /api/v1/harness/usage
GET    /api/v1/harness/config/describe|doctor|keys            POST   /api/v1/harness/config/explain
GET    /api/v1/harness/sessions/{session_id}/turns/{turn_id}/trace
GET    /api/v1/harness/sessions/{session_id}/jobs             GET    /api/v1/harness/jobs/{job_id}        POST /api/v1/harness/jobs/{job_id}/cancel
```

#### 2.1.4 Starting a turn is not blocking

`host.generate` runs a whole turn inside one request and holds its unit of work until the turn ends (`SessionGeneration.ts`). REST never does that: `POST /api/v1/harness/sessions/{session_id}/turns` answers `202` as soon as the message is stored (the turn is `pending`, or the message is queued behind a turn in flight), and the turn runs in the server (the host's `turns` loop, or a detached `executeTurn`). The client reads it with `turns.follow` (WebSocket) or polls `turns.get`. The turn's feed needs the host options `feed` (an `ITurnFeed`, for example `MemoryTurnFeed`) and `trace` (a trace store): with neither, `turns.follow` of a running turn is refused `no_live_feed` (`SessionFeed.ts`).

#### 2.1.5 Files: raw bodies and ranges

| Item | Rule |
|---|---|
| Upload | `POST /api/v1/harness/sessions/{session_id}/files?name=<file name>` with the raw bytes as the body and `Content-Type: <media type>`. The server streams the body to `host.attach` (`data` is a `ReadableStream`); `Content-Length` is required so a file past the limit is refused `413 file_too_large` before it is read. The limit is the session type's `files.max_bytes`, never above `DEFAULT_FILE_MAX_BYTES` (33554432, 32 MiB: `attachFile` passes `Math.min(policy.maxBytes, DEFAULT_FILE_MAX_BYTES)` to the store). Result: the file wire view, `201`. No base64, no multipart. |
| Download | `GET /api/v1/harness/files/{file_id}/content`. `200` with the bytes as the body; `Content-Type` is the file's `media_type`; `Content-Length`; `Accept-Ranges: bytes`; `ETag: "<sha256>"`; `Content-Disposition: attachment; filename*=UTF-8''<name>`. |
| Range | `Range: bytes=<first>-<last>` (inclusive, HTTP) or `bytes=<first>-` or `bytes=-<suffix>`; one range only. The server converts it to the service's half-open `IFileRange { start, end }` (`end` is `last + 1`; a suffix uses `bytes` from the file row) and answers `206` with `Content-Range: bytes first-last/total`. A range that starts at or after `bytes`, or inverted, is `416 range_not_satisfiable` (the service clamps instead, and throws a plain `RangeError` on an inverted one). Several ranges: not supported (the first is used, or `416`). |
| Missing blob | a row whose blob is gone answers `404 file_not_found` (`readSessionFile`). |
| Not a session route | a file is addressed by its own id (`/api/v1/harness/files/{file_id}`): `getSessionFile`, `readSessionFile` and `deleteSessionFile` take only `fileId` and find the session through it. |

#### 2.1.6 Liveness and meta

`GET /healthz` needs no token and no socket: `200 { "ok": true, "data": { "status": "ok", "version": "<server version>" } }`. It answers while the host is starting, and `503 shutting_down` after `dispose()` began. `GET /api/v1/harness/meta` needs a token: it carries the doctor summary, which names the deployment's seams.

### 2.2 WebSocket

One endpoint: `GET /api/v1/harness/ws`, upgraded with the subprotocol `agent-harness.v1` (`Sec-WebSocket-Protocol`). Frames are JSON text, one object per frame. The token is never in the URL (the plan): authentication is the first message. A browser sends an `Origin`; the server accepts only the configured origins (CORS is closed by default).

#### 2.2.1 Frame kinds are told apart by their members

| Kind | Direction | Has | Meaning |
|---|---|---|---|
| request | client to server | `id`, `method`, `params` | call a method; any `ws` or `rest+ws` method, and every subscription |
| response | server to client | `id`, and `result` or `error` | the answer to the request with that `id` |
| notification | server to client | `sub`, `cursor`, `event` | something pushed for a subscription |
| control | both | `ctl` | the connection itself: `auth.hello`, `auth.ok`, `ping`, `pong`, `unsubscribe`, `unsubscribed`, `closed`, `goodbye` |

`id` is a string or integer the client chooses, unique among its requests in flight. A frame that is not one of these, or is not valid JSON, closes the socket with `4400`.

#### 2.2.2 The four message kinds

**auth.hello (control, first message).** The client has `hello_timeout_seconds` (5, proposed) to send it; nothing else is read before it.

```json
{ "ctl": "auth.hello", "token": "<bearer token>", "protocol": { "min": 1, "max": 1 }, "client": { "name": "agent-sdk", "version": "0.1.0" } }
```

The answer is `auth.ok`, or `auth.error` followed by close `4401` (or `4406` when the ranges do not meet):

```json
{ "ctl": "auth.ok", "protocol": 1,
  "caller": { "id": "u_42", "name": null, "kind": "user" }, "tenant": "default",
  "features": { "embedding": "none", "files": "local", "extractors": "default", "search_modes": ["keyword", "grep", "glob"], "trace": true, "feed": true, "terminals": true },
  "limits": { "max_frame_bytes": 1048576, "max_subscriptions": 64, "heartbeat_seconds": 20 } }
{ "ctl": "auth.error", "error": { "code": "unauthenticated", "message": "unknown token", "details": null } }
```

`features` is the same object as `GET /api/v1/harness/meta` (`describe()` of the host: `embedding`, `files`, `extractors`; `search_modes` from the embedding; `trace` and `feed` from the server's own options; `terminals` from `terminals.enabled`).

**Request and response.** A call and its answer; the `result` is the method's `data`, the `error` is the envelope's `error`:

```json
{ "id": "c7", "method": "turns.cancel", "params": { "session_id": "5b1e...", "turn_id": "9c2d..." } }
{ "id": "c7", "result": { "turn": { }, "changed": true, "cancelling": true } }
{ "id": "c8", "error": { "code": "session_not_found", "message": "no session 5b1e...", "details": null } }
```

**Subscribe.** A subscription is a request whose method is a `ws` method (`turns.follow`, `sessions.watch`, ...). Its response carries the server's subscription id, `sub`, and the subscription's starting cursor:

```json
{ "id": "c9", "method": "turns.follow", "params": { "session_id": "5b1e...", "turn_id": "9c2d...", "after": "0", "include_deltas": true } }
{ "id": "c9", "result": { "sub": "sub_1", "cursor": "0" } }
```

**Notification.** Pushed for a subscription, in order. `cursor` is opaque (for a turn feed, the event's `seq` as a string); the `event` is described by each subscription ([4.14](#414-subscriptions-websocket)).

```json
{ "sub": "sub_1", "cursor": "17", "event": { "v": 1, "c": "commit", "e": { "kind": "tool.started", "seq": 17, "turnId": "9c2d...", "call": { } } } }
{ "sub": "sub_1", "cursor": "42", "event": { "v": 1, "c": "marker", "e": { "kind": "feed.end", "state": "final_answer", "seq": 42 } } }
```

**Control.**

```json
{ "ctl": "ping", "t": 1764668000000 }              { "ctl": "pong", "t": 1764668000000 }
{ "ctl": "unsubscribe", "sub": "sub_1" }           { "ctl": "unsubscribed", "sub": "sub_1" }
{ "ctl": "closed", "sub": "sub_1", "reason": "ended" }
{ "ctl": "closed", "sub": "sub_2", "reason": "lagged", "cursor": "311" }
{ "ctl": "goodbye", "reason": "shutting_down" }
```

`closed.reason`: `ended` (the stream finished: `feed.end` was the last notification), `lagged` (the client fell behind and the server let it go: subscribe again with `after` set to the `cursor` given), `access_lost`, `error` (with `error`). The server never closes a subscription silently.

#### 2.2.3 Subscription lifecycle

| Topic | Rule |
|---|---|
| Heartbeat | either side sends `ping` when it has heard nothing for `heartbeat_seconds` (20, proposed); the other answers `pong` with the same `t`. Two missed answers close the socket (`4408`). JSON pings exist because a browser cannot send a WebSocket ping frame. |
| Resume | there is no `resume` control: a new connection has no subscriptions, so resuming is subscribing again with `after`. A turn feed resumes exactly: `followTurn({ afterSeq })` gives what came after, none of what the client has, and says what neither the feed nor the trace has with a `feed.gap` marker (`Feed.ts`). The other subscriptions resume from their `cursor` where the event source is replayable (each says so) and otherwise start from now with `result.replayed: false`. |
| Unsubscribe | `unsubscribe` ends one subscription; closing the socket ends all. **A dropped socket never cancels a turn**; it only ends the subscriptions (plan). |
| Flow control | the server watches the socket's buffered amount. When a subscription's backlog passes the high-water mark (`max_buffer_bytes`, 4 MiB proposed) the server stops reading its source, sends `closed` with `reason: "lagged"` and the last `cursor` sent, and the client subscribes again from it. This is the feed's own rule: `IFeedAttachment.lagged` says "attach again from the last seq read, which nothing is lost to". The source never waits on a client (`publisher` never waits on a reader). |
| Authorization | checked when the subscription starts (the service's `loadSession`, as `followTurn` does) and again when a session's state is read to push; if the caller can no longer view the session the subscription ends `access_lost`. |
| Limits | frame size `max_frame_bytes` (1 MiB; larger closes `4413`), subscriptions per socket `max_subscriptions` (64; more is `too_many_subscriptions`), requests in flight per socket (32). All proposed and configurable; they are in `auth.ok.limits`. |

#### 2.2.4 Close codes

| Code | Meaning |
|---|---|
| 1000 | normal close by either side |
| 1001 | the server is going away (`goodbye` first) |
| 4400 | malformed frame (not JSON, not an object, none of the four kinds) |
| 4401 | not authenticated: no `auth.hello` in time, or a token the server does not accept |
| 4406 | no protocol version in common |
| 4408 | heartbeat timeout |
| 4413 | frame too large |
| 4429 | the server's connection limit |
| 4500 | internal error (the request id is in the preceding `goodbye`) |

All of 4400 to 4500 are proposed (the WebSocket spec reserves 4000 to 4999 for applications).

### 2.3 Which transport a method uses

The rule (plan, "The protocol"): **REST for every stateless operation; WebSocket only for subscriptions and push.** Each method has a `transport`:

- `rest`: the default. A stateless request and response, including starting a turn, cancelling it, answering an approval, every search and every file byte.
- `ws`: a subscription (`turns.follow`, `sessions.watch`, `approvals.watch`, `jobs.watch`, `memory.watch`, `host.events`). It has no REST route.
- `rest+ws`: a method that is useful on both: the same method, params, result and errors, callable as a REST route or as a request frame on an open socket.

Methods chosen as `rest+ws`, so the owner can change any of them (open point 2). The reason is the same for each: a chat view already holds a socket with a feed open, and a second HTTP request per click adds a connection and an ordering problem (the cancel arrives on a different connection from the feed it stops).

| Method | Why it is on the socket too |
|---|---|
| `turns.start` | send, and subscribe to the new turn's feed from `after: "0"`, on one connection; the request frame's response and the first notification stay ordered |
| `turns.steer` | the same view sends it while the turn streams |
| `turns.cancel` | the stop button of a streaming turn |
| `turns.answer` | an approval answered from the chat that shows it |
| `approvals.answer` | an escalated approval answered from the approvals panel that has `approvals.watch` open |

Everything else, including `files.*` (bytes), `history.*`, `memory.*`, `models.*`, `usage.*`, `config.*`, `traces.*` and every list and get, is `rest` only. A client can move a method by changing its `transport` in the catalogue; the SDK and the server are generated from it (plan, "Principles").

## 3. Shared types

The wire views the methods use. A view is the record's fields, snake_case, in the order the record declares them; `?` marks a member that may be `null` (the record's nullable fields are always present) and *omitted* names the record fields the view leaves out and why. Dates are ISO strings, money is a decimal string. A name such as `SessionTurn` is the TypeScript record the view is made from.

| Type | Made from | Fields | Omitted, and why |
|---|---|---|---|
| **Caller** | `AiCaller` (`core/src/Caller.ts`) | `id`, `name?`, `kind` (`user` or `service`) | none |
| **Session** | `Session` (`records/Session.ts`) | `id`, `agent_ref`, `session_type`, `owner_id`, `tenant`, `active_timeline_id?`, `title?`, `title_by?` (`first_sentence`, `model`, `person`), `state` (`active`, `suspended`, `closed`), `forked_from_session_id?`, `forked_from_turn_id?`, `trigger`, `source?`, `parent_session_id?`, `parent_turn_id?`, `parent_call_id?`, `idempotency_key?`, `labels` (map string to string), `team_ref?`, `created_at`, `updated_at` | none (the caller already may view the session) |
| **Timeline** | `SessionTimeline` | `id`, `session_id`, `parent_timeline_id?`, `branched_from_turn_id?`, `branch_reason` (`root`, `regenerate`, `edit`), `created_by?`, `created_at` | none |
| **Turn** | `SessionTurn` (`records/Turn.ts`) | `id`, `session_id`, `origin_timeline_id`, `depth`, `parent_turn_id?`, `origin_turn_id?`, `continues_turn_id?`, `trigger?` (`job_result`: a delegate's result started the turn), `job_id?`, `agent_revision?`, `external_ref?`, `state`, `suspended_at?`, `suspension` (object), `deadline_at?`, `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_write_tokens`, `steps_count`, `tool_calls_count`, `duration_ms`, `waited_ms`, `cost_usd?`, `unpriced_messages`, `started_at?`, `ended_at?`, `last_event_at?`, `cancel_requested_at?`, `cancel_reason?`, `cancelling` (derived: `cancel_requested_at` set and the state not terminal, `sessionTurnCancelling`), `metadata` (map), `cause_category?`, `cause_code?`, `cause_message?`, `cause_detail?` (object), `error_code?`, `error_message?`, `model?`, `harness?` | `tenant` (the caller's), `executed_in`, `claimed_by` (the worker's name, `<host>-<pid>`), `runtime_session_id` (a coding runtime's), `resume_state`, `resolutions` (stored answers), `request` (the stored `TurnRequest`: the caller, the settings, any client agent spec), `snapshot` (the agent definition the turn ran) |
| **TurnState** | `SessionTurnState` | `pending`, `running`, `awaiting_approval` (held: the process waits), `awaiting_input` (suspended: nothing holds it), `awaiting_tool`, `final_answer`, `exhausted`, `failed`, `canceled`, `timed_out`. Terminal: the last five. | |
| **Message** | `SessionMessage` | `id`, `turn_id`, `sequence`, `message` (**AiMessage**), `created_at` | none |
| **AiMessage** | `AiMessage` (`core/src/Messages.ts`) | `id?`, `role` (`system`, `user`, `assistant`, `tool`), `content` (array of parts, at least one), `caller?` (**Caller**). Parts, by `kind`: `text` {`text`, `source?` {`kind` (a `TextSourceKind`: `skill`, `command` or `command_line`), `name`}: a text the host added or stored apart from the person's plain words. `skill` (a skill body) and `command` (a prompt command's expansion) are read by the model and hidden by a client; `command_line` (the line typed for a prompt command) is shown by a client and never read by the model; every response that returns a message keeps it}; `reasoning` {`text`, `signature?`, `redacted_data?`}; `tool_use` {`tool_use_id`, `name`, `input` (map)}; `tool_result` {`tool_use_id`, `output` (string), `is_error`}; `file` {`media_type`, `name?`, `source`}; `embedding` {`vector`}; `cache_point`; `extension` {`type`, ...}. A file `source` is one of `uri` {`uri`}, `bytes` {`data`: base64}, `provider_file` {`provider`, `file_id`}, `stored_file` {`file_id`, `sha256`}. | `embedding`, `cache_point` and `extension` parts are internal and not sent; a `bytes` or `uri` source is not accepted in a request (open point 9) |
| **ToolCall** | `SessionToolCall` | `turn_id`, `call_id`, `tool_use_id`, `state` (`pending`, `awaiting_reply`, `replied`, `running`, `succeeded`, `failed`, `denied`, `canceled`), `deadline?`, `call` (`call_id`, `tool_use_id`, `step`, `name`, `input` (map), `state`, `attempt`, `source_message_id`, `source_content_index`, `result_message_id?`, `decided_by?`, `deadline?`, `dispatched_at?`, `resolved_at?`, `error?` (`AiToolError`), `result?` (`AiToolResult`)), `repair_of?` | `parked_token` (internal); `call.caller` (its own comment: "internal, never forwarded") |
| **TranscriptTurn** | `TranscriptTurn` | `turn` (**Turn**), `messages` (**Message** list, by `sequence`), `tool_calls` (**ToolCall** list), `separators` (**TurnSeparator** list: what changed since the timeline's previous turn or during compaction: `settings_changed` with `model` and `reasoning` as `{from, to}` or null, `day_gap` with `from_day`, `to_day` (local calendar days) and `days`, `branched` with `session_id`, `timeline_id`, `message_id`, `folder_added` with `path` and `branch` (null: detached), `branch_changed` with `path`, `from`, `to` (null: detached), `compacted` with `summary_id`, `revision`, `turns_covered`, `trigger` (`tokens` or `manual`), `placement` (`before` or `after`); never a message, never context) | none |
| **Request** | `SessionRequest` | `id`, `session_id`, `seq`, `content` (**AiMessage**), `author_id`, `author_kind`, `kind` (`message`, `steer`, `answer`), `disposition` (`next_turn`, `inject`, `redirect`), `state` (`queued`, `applied`, `coalesced`, `withdrawn`, `expired`, `dropped`), `options` (map), `reason?`, `idempotency_key?`, `timeline_id?`, `applied_to_turn_id?`, `coalesced_into_id?`, `expires_at?`, `created_at`, `applied_at?` | none |
| **WaitingOn** | `QueueWaitingOn` | `turn_id?`, `state?`, `since?`, `queue_depth` | none |
| **File** | `SessionFile` (`records/File.ts`) | `id`, `session_id`, `message_id?`, `name`, `media_type`, `bytes`, `sha256`, `created_by`, `created_at`, `ingest_state` (`pending`, `extracting`, `ready`, `failed`, `unsupported`, `skipped`), `ingest_attempts`, `ingest_error?` (`screen_failed`, `blob_missing`, `given_up`, or an extractor's code), `ingested_at?`, `extractor?`, `extractor_version?`, `unit_count` | `tenant`, `store_key` (the store's handle), `deleted_at` (a view never shows a deleted file), `ingest_claimed_by`, `ingest_claimed_until` (the worker's) |
| **FileUnit** | `ReadUnit` (`SessionHistoryRead.ts`) | `unit_index`, `kind` (`page`, `slide`, `sheet`, `section`, `text`), `label`, `text`, `truncated` | the row's `id`, `tenant`, `extractor`, `chars` |
| **Fact** | `SessionMemory` (`records/Memory.ts`) | `id`, `session_id`, `timeline_id`, `source_turn_id`, `kind`, `statement`, `agent_ref`, `session_type`, `owner_id`, `team_ref?`, `superseded_by?`, `created_at?`, `origin` (`extracted`, `manual`, `edited`), `created_by?`, `cluster_id?`, `tags` (list), `external_key?`, `embedding_model?` | `tenant`, `statement_hash` |
| **MemoryLabel** | `SessionMemoryLabel` plus the count | `id`, `name`, `purpose` (`category`, `tag`), `system`, `description`, `origin` (`seed`, `user`, `model`), `usage` (standing facts that carry it), `created_by?`, `created_at?` | `tenant` |
| **Tombstone** | `SessionMemoryTombstone` | `id`, `agent_ref`, `visibility` (`owner`, `tenant`), `owner_id?`, `team_ref?`, `created_by?`, `created_at?` | `tenant`, `statement_hash` |
| **PendingApproval** | `PendingApproval` (`SessionApprovals.ts`) | `id`, `ask_id`, `root_session_id`, `raised_session_id`, `raised_turn_id`, `path` (session ids, root first), `tool`, `input` (map), `title`, `description`, `created_at`, `expires_at?` | none |
| **Answer** | `AiAnswer` (`core/src/ask/Answers.ts`) | `ask_id`, `by?`, `at`, `outcome` (`answered`, `declined`), `approved?`, `reason`, `duration?` (`once`, `turn`, `session`), `replies` (list of `question_id`, `chosen` (list), `custom?`) | none |
| **Job** | `SessionJob` | `id` (`j_...`), `session_id`, `turn_id`, `call_id`, `tool`, `state` (`running`, `succeeded`, `failed`, `canceled`, `lost`), `caller_id?`, `output?`, `error?`, `child_session_id?`, `started_at`, `finished_at?`, `delivered_at?`, `delivery?` (`steered`, `continuation`, `new_turn`, `none`), `delivered_turn_id?` | `worker_id` |
| **Feedback** | `SessionTurnFeedback`, `SessionMessageFeedback` | `turn_id`, `message_id?` (message feedback only), `reviewed_by`, `rating` (1 bad, 2 neutral, 3 good), `trust` (`verified`, `claimed`), `surface`, `comment?`, `created_at?`, `updated_at?` | none |
| **Tally** | `Tally` | `"1"`, `"2"`, `"3"`: the count of each rating (the keys are the rating numbers as strings) | |
| **Summary** | `SessionSummary` | `id`, `session_id`, `timeline_id`, `through_turn_id`, `revision`, `trigger` (`tokens`, `manual`), `content`, `produced_by`, `token_count`, `replaced_token_count`, `turns_covered`, `created_at?` | none |
| **UsageRow** | `UsageRow` (`repositories/Turns.ts`) | `key?`, `sessions`, `turns`, `input_tokens`, `output_tokens`, `cost_usd`, `unpriced_turns` | none |
| **SessionUsage** | `SessionUsage` | `turns`, `tokens`, `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_write_tokens`, `cost_usd`, `unpriced_turns` | none |
| **SessionContext** | `SessionContext` (`wire/Views.ts`) | `timeline_id`, `source` (`last_request`, `transcript`), `turn_id?`, `message_id?`, `model?`, `total_tokens`, `reported`, `estimated_tokens`, `output_tokens?`, `input_cost_usd?`, `output_cost_usd?`, `components` (`ContextComponent`: `kind`, `name?`, `tokens`, `estimated_tokens`, `cost_usd?`), `not_recorded` (kinds), `by_kind` (six kinds, each `{ tokens }`) | none |
| **SessionInspect** | `SessionInspect` (`wire/Views.ts`) | `session` (`id`, `title?`, `agent`, `session_type`, `created_at?`, `model?`), `timeline_id`, `turns` (`id`, `state`, `model?`, `started_at?`, `ended_at?`, `duration_ms`, `tokens`, `cost_usd?`, `steps`: `step`, `message_id`, `purpose`, `model`, `provider?`, `stop_reason?`, `latency_ms?`, `input_tokens`, `cache_read_tokens`, `cache_write_tokens`, `output_tokens`, `cost_usd?`, `components` (`ContextComponent`), `prompt_digest?`, `calls`: `tool_name`, `started_at?`, `ended_at?`, `outcome` (`ok`, `error`, `no_result`), `argument_bytes`), `totals` (`by_model`, `by_tool`) | none |
| **PromptSnapshot** | `PromptSnapshot` (`wire/Views.ts`) | `digest`, `system_parts` (`kind`, `name`, `text`), `tools` (`name`, `description?`, `parameters`), `created_at?` | none |
| **HistoryHit** | `SessionHistoryHit` | `kind` (`edge`, `turn_summary`, `file_unit`), `session_id`, `turn_id?`, `position?`, `edge?` (`first`, `last`), `file_id?`, `unit_index?`, `file_name?`, `unit_label?`, `path`, `snippet`, `relevance` (0..1), `semantic` | none |
| **MemoryHit** | `MemoryHit` (`MemoryQuery.ts`) | `memory` (**Fact**), `score?`, `relevance?`, `similarity?`, `sources` (sessions that hold the fact), `member_ids` (every fact it stands for, current first; empty when not collapsed) | the fact's vector (never read) |
| **ModelOffering** | `IModelCatalogueEntry` (`plugin-models/src/Entry.ts`) | `address` (`<provider>:<model>`), `key?`, `provider_id`, `model_id`, `name?`, `lab?` (`id`, `name`), `lab_model?` (`id`, `name`, `description?`, `expires_on?`, `knowledge_cutoff?`, `tokenizer?`, `instruct_type?`, `is_moderated?`), `capabilities` (`AiModelCapabilities`), `pricing?` (**Pricing**), `discount?` (0..1), `enabled`, `deprecated`, `decision?` (`native`, `structured`, `plain` or `none`: how the model serves a decision call) | the provider's `connection` and `credential_ref` (endpoints and secret names), `settings` (the raw layers) |
| **Pricing** | `AiPricing` (`core/src/models/Pricing.ts`) | prices in USD as decimal strings: per token `prompt`, `completion`, `input_cache_read`, `input_cache_write`, `input_cache_write_1h`, `internal_reasoning`, `image_token`, `audio`, `audio_output`, `input_audio_cache`; per unit `request`, `image`, `image_output`, `web_search`; `overrides` (list), `discount?` | none |
| **TraceNode** | `ITraceNode` (`plugin-trace/src/Builder.ts`) | `id` (`<kind>:<key>`), `kind` (`session`, `turn`, `model_request`, `model_response`, `tool_call`, `tool_result`, `approval`, `escalated_approval`, `job`, `summary`, `memory_recalled`, `memory_extracted`, `separator`, `skill`), `parent_id?`, `session_id`, `turn_id?`, `at`, `ended_at?`, `duration_ms?`, `title`, `data` (map), `provenance` (list of `kind`, `registry`, `id`, `plugin?`, `bundle?`, `version?`, `swaps?`, `boot?`) | none |
| **SessionType** | `SessionType` | `code`, `name`, `description?`, `active` | `owner_tenant` |
| **TypeSettings** | `SessionTypeSettings` | `session_type`, `version`, `config` (`SessionConfig`, E1), `runtime?` (`graph`, `harness?`), `created_at?`, `created_by?` | none |

For a turn that is `awaiting_input`, `suspension` (an `AiSuspension`: its `waiting` entries each hold the ask and its deadline) says what it waits on. For `awaiting_approval` the ask is only in the feed and the trace (`tool.approval_requested` carries the `ask_id`), which is why `approvals.waiting` is NEW ([4.4](#44-approvals)).

`Describe`, `Doctor`, `Explained`, `SessionConfig` and `AgentConfig` are the host's own shapes (`IHostDescription`, `IHostReport`, `IExplained` in `packages/host/src`; `SessionConfigSchema` in `sessions/src/records/Settings.ts`; `AiAgentConfigSchema` in `agent/src/records/AgentConfig.ts`) and are used as they are: the config schemas under rule E1, the host's reports with their field names converted to snake_case.

## 4. The catalogue

Each domain has two tables. **Routing** gives, per method, the transport, the REST verb and route, the host method it is thin over, its status ([0](#0-how-to-read-this-document)) and the access it needs. **Contract** gives the params, the result, the errors and the notes (streams, idempotency, what the host method must do). A param is written `name` type; *req* is required, otherwise optional, with its default after `=`. A route's `{id}` segments are params too and are not repeated. Each domain ends with its **gaps**.

Every method that acts on a session takes `session_id` (a path segment on REST) and is answered `session_not_found` when the caller may not view it. Results are `data` of the envelope; a list result is `{ items, next_cursor }` ([1.4](#14-pagination)).

### 4.1 Meta

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `meta.health` | rest | `GET /healthz` | none (the server) | SERVER | none, no token |
| `meta.info` | rest | `GET /api/v1/harness/meta` | `describe()`, `doctor()` | EXISTS | any caller |
| `meta.whoami` | rest | `GET /api/v1/harness/whoami` | none (the token's resolver) | SERVER | any caller |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `meta.health` | none | `{ status: "ok", version }` | `shutting_down` | liveness only; answers before and while the host starts |
| `meta.info` | none | `{ protocol: { min, max }, server_version, features, describe, doctor }`. `features` is the object of `auth.ok` ([2.2.2](#222-the-four-message-kinds)). `describe` is `IHostDescription`: `storage`, `concurrent_units`, `embedding`, `tenant`, `files`, `extractors`, `loops`, and `seams` (a map seam to provider) for a tenant admin only. `doctor` is `{ warnings, missing }` of `IHostReport` | none | `worker` (`<host name>-<pid>`) is never sent. The full `IHostReport` is `config.doctor`. `search_modes` is `searchModesOf(embedding)`: `hybrid` and `semantic` only with an embedding |
| `meta.whoami` | none | `{ caller: Caller, tenant }` | `unauthenticated` | what the token resolved to; the same two values `auth.ok` carries |

The WebSocket's `auth.hello` is a control message, not a method ([2.2.2](#222-the-four-message-kinds)).

**Gaps.** None in the host. The server needs a token resolver (`tokens:` rows, plan "The server") that yields `{ caller, tenant }` and a scope.

### 4.2 Sessions

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `sessions.create` | rest | `POST /api/v1/harness/sessions` | `createSession` | EXTEND | none (the caller owns what it creates) |
| `sessions.get` | rest | `GET /api/v1/harness/sessions/{session_id}` | NEW over `getSession` | NEW | view |
| `sessions.list` | rest | `GET /api/v1/harness/sessions` | NEW over `listAllSessions` | NEW | view (the policy's visibility, in the query) |
| `sessions.update` | rest | `PATCH /api/v1/harness/sessions/{session_id}` | NEW over `updateSession` | NEW | admin |
| `sessions.settings.get` | rest | `GET /api/v1/harness/sessions/{session_id}/settings` | NEW over `getSessionSettings` | NEW | view |
| `sessions.settings.versions` | rest | `GET /api/v1/harness/sessions/{session_id}/settings/versions` | NEW over `listSessionSettingsVersions` | NEW | view |
| `sessions.settings.restore` | rest | `PUT /api/v1/harness/sessions/{session_id}/settings/restore` | NEW over `restoreSessionSettings` | NEW | admin (as `sessions.settings.update`) |
| `sessions.settings.diff` | rest | `GET /api/v1/harness/sessions/{session_id}/settings/diff` | NEW over `diffSessionSettings` | NEW | view |
| `sessions.settings.update` | rest | `PUT /api/v1/harness/sessions/{session_id}/settings` | NEW over `updateSessionSettings` | NEW | admin (a key more permissive than the type: operator) |
| `sessions.agent.get` | rest | `GET /api/v1/harness/sessions/{session_id}/agent` | NEW over `getSessionAgent` | NEW | view |
| `sessions.agent.bind` | rest | `PUT /api/v1/harness/sessions/{session_id}/agent` | NEW over `bindSessionAgent` | NEW | admin |
| `sessions.agent.unbind` | rest | `DELETE /api/v1/harness/sessions/{session_id}/agent` | NEW over `unbindSessionAgent` | NEW | admin |
| `sessions.agent.history` | rest | `GET /api/v1/harness/sessions/{session_id}/agent/history` | NEW over `listSessionAgentHistory` | NEW | view |
| `sessions.delete` | rest | `DELETE /api/v1/harness/sessions/{session_id}` | `deleteSession` | EXTEND | admin |
| `sessions.branch_from_message` | rest | `POST /api/v1/harness/sessions/{session_id}/branch` | NEW over `branchFromMessage` | NEW | view on the source |
| `sessions.regenerate` | rest | `POST /api/v1/harness/sessions/{session_id}/turns/{turn_id}/regenerate` | NEW (no start-only service) | NEW | run |
| `sessions.edit_and_regenerate` | rest | `POST /api/v1/harness/sessions/{session_id}/turns/{turn_id}/edit` | NEW (no start-only service) | NEW | run |
| `sessions.children` | rest | `GET /api/v1/harness/sessions/{session_id}/children` | NEW over `listSubAgentSessions` | NEW | view |
| `sessions.subagents` | rest | `GET /api/v1/harness/subagents` | NEW over `listDelegateSessions` | NEW | view |
| `sessions.delegates` | rest | `GET /api/v1/harness/delegates` | NEW over `listDelegateSessions` | NEW | view |
| `sessions.mark_seen` | rest | `POST /api/v1/harness/sessions/{session_id}/seen` | NEW over `markSessionSeen` | NEW | view |
| `sessions.activity` | rest | `GET /api/v1/harness/sessions/activity` | NEW | NEW | view |
| `sessions.attention` | rest | `GET /api/v1/harness/sessions/attention` | NEW | NEW | view |
| `sessions.timelines` | rest | `GET /api/v1/harness/sessions/{session_id}/timelines` | NEW over `listTimelines` | NEW | view |
| `sessions.transcript` | rest | `GET /api/v1/harness/sessions/{session_id}/transcript` | NEW over `getTranscript` | NEW | view |
| `sessions.summaries.list` | rest | `GET /api/v1/harness/sessions/{session_id}/summaries` | NEW over `listSessionSummaries` | NEW | view |
| `sessions.context.measure` | rest | `GET /api/v1/harness/sessions/{session_id}/context` | NEW over `measureSessionContext` | NEW | view |
| `sessions.inspect` | rest | `GET /api/v1/harness/sessions/{session_id}/inspect` | NEW over `inspectSession` | NEW | view |
| `sessions.prompt_snapshot.get` | rest | `GET /api/v1/harness/sessions/{session_id}/prompt-snapshots/{digest}` | NEW over `getPromptSnapshot` | NEW | view |
| `sessions.workspace.get` | rest | `GET /api/v1/harness/sessions/{session_id}/workspace` | NEW (`sessionWorkspace`) | NEW | view |
| `sessions.project.get` | rest | `GET /api/v1/harness/sessions/{session_id}/project` | NEW (`getSessionProject`) | NEW | view |
| `sessions.project.unbind` | rest | `DELETE /api/v1/harness/sessions/{session_id}/project` | NEW (`unbindSessionProject`) | NEW | write |
| `sessions.operations.list` | rest | `GET /api/v1/harness/sessions/{session_id}/operations` | NEW (`listSessionOperations`) | NEW | view |
| `sessions.operations.get` | rest | `GET /api/v1/harness/sessions/{session_id}/operations/{run_id}` | NEW (`getSessionOperation`) | NEW | view |
| `sessions.operations.run` | rest | `POST /api/v1/harness/sessions/{session_id}/operations/run` | NEW (`runSessionOperation`) | NEW | admin |
| `sessions.export` | rest | `POST /api/v1/harness/sessions/{session_id}/export` | NEW (`exportSession`) | NEW | view |
| `sessions.usage` | rest | `GET /api/v1/harness/sessions/{session_id}/usage` | NEW over `turns.usage` (a repository, no service) | NEW | view |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `sessions.create` | `agent_ref` string = the host's `sessionAgents` for the type; `session_type` string = `chat` (an active type); `title` string; `trigger` string = `manual`; `source` string; `labels` map string to string; `team_ref` string; `idempotency_key` string; `agent` string (a catalogue agent to bind the new session to, as `sessions.agent.bind`; refused, no session is made); `project` string (a project id or slug the session works in; refused `project_not_found`, no session is made); `workspace` string (the task folder inside the project: letters, digits, `-`, `_`, `.`, no separator; needs `project`, else `invalid_input`) | `{ session: Session, timeline: Timeline, created: boolean }` | `unknown_session_type`, `session_being_made`, `invalid_input`, `agent_not_found`, `agent_unresolved`, `session_settings_forbidden`, `project_not_found`, `worktree_not_found` | `201` (`200` when `created` is false). Idempotency as [1.5](#15-idempotency). `parent_session_id`, `parent_turn_id` and `parent_call_id` are lineage a sub-agent run writes; they are not params (open point 13). The host method does not fill `tenant` today (EXTEND: it must) |
| `sessions.get` | none | `{ session: Session, head: Turn or null, turn_count }`; `head` is the last turn of the active timeline | `session_not_found` | |
| `sessions.list` | `agent_ref`, `session_type`, `state` (`active`, `suspended`, `closed`), `trigger`, `source`, `parent_session_id`, `top_level` (true: only the sessions with no parent), `project_id` (only the sessions bound to that project), `no_project` (true: only the sessions bound to no project; with `project_id` it is `invalid_input`), `owner_id`, `created_from` (inclusive), `created_to` (exclusive), `labels` (REST: repeated `label=key:value`; every one must match), `cursor`, `limit` 1 to 200 = 50 | `{ items: Session[], next_cursor }`, newest activity first | `invalid_cursor`, `invalid_input` | the host uses `listAllSessions` (`listSessions` filters on the caller as owner and cannot show a team's sessions). A caller who may view none gets an empty page, not an error. Neither service filters by tenant: only the policy's `visibility.tenant` does (open point 5) |
| `sessions.update` | `title` string or null (null clears; a person's title is never replaced by a generated one); `state` (`active` or `closed`); `active_timeline_id` (switch branch); `labels` map (replaces, and passes down to sub-agent sessions) | `{ session: Session }` | `state_not_settable`, `session_state`, `unknown_timeline`, `session_forbidden` | only what is set changes; REST `PATCH` |
| `sessions.settings.get` | `version` integer = the latest (the session layer at that version; `effective` and `sources` stay the latest's) | `{ settings: SessionSettings }`: `session_id`, `session_type`, `version` (0 while the session overrides nothing), `config` (the session's own sparse layer, E1), `type_version`, `effective` (the value of every setting a layer or the code sets, nested as the schema spells it, E1), `inherited` (the same without the session layer: what a reset gives, E1), `sources` (the layer of each dotted key: `session`, `agent`, `type`, `file`, `code`; E1), `can_widen` (the caller is an operator), `created_at`, `created_by` | `session_not_found`, `settings_version_not_found` | the session layer of `docs/CONFIGURATION.md`: a session inherits its type's settings and overrides only what it sets |
| `sessions.settings.update` | `config` (a sparse `SessionConfig`, E1); `replace` boolean = false (the new version is exactly this; `replace` with nothing else resets the whole layer); `unset` string[] (dotted keys reset to inherit, `agent.budget.maxSteps`; a group resets all it holds); `expected_version` integer (0 for none; a stale one is refused) | `{ settings: SessionSettings, changed: boolean }` | `settings_version_conflict`, `session_not_found`, `session_forbidden`, `session_settings_forbidden`, `session_graph_required`, `graph_setting_not_allowed`, `invalid_input` | a new append-only version, merged over the latest. Needs the right of `sessions.update` (admin of the session); a key that would make the session MORE permissive than its type (`agent.permissions`, `agent.approvals.autoApprove`, `agent.tools.enabled`, `agent.routing.mode`, `limits.*`, `operations.memory.options.visibility`, `operations.memory.operations.recall.options.sources`) is refused `session_settings_forbidden` (403) unless the caller is an operator (`canConfigureTypes`). A session has no `runtime`. No new version when nothing changed |
| `sessions.settings.versions` | none | `{ items: SessionSettingsLayer[] }`, newest first: `session_id`, `version`, `config` (E1), `created_at`, `created_by` | `session_not_found` | every change is a new version: the history of the session's own layer |
| `sessions.settings.restore` | `version` integer *req*; `expected_version` integer (0 for none; a stale one is refused) | `{ settings: SessionSettings, changed: boolean }` | `settings_version_conflict`, `settings_version_not_found`, `session_not_found`, `session_forbidden`, `session_settings_forbidden`, `session_graph_required`, `graph_setting_not_allowed`, `invalid_input` | a new version with that version's config, written by the update path: every guard of `sessions.settings.update` runs again (the widening guard included). The `config_change` hook carries `restored_from`. Restoring what is already the latest changes nothing |
| `sessions.settings.diff` | `from` integer = `to` minus one (0 is the empty layer); `to` integer = the latest | `VersionDiff` (as `versions.diff`; the paths are dotted setting keys) | `session_not_found`, `settings_version_not_found`, `invalid_input` | what changed between two versions of the session's own layer, either direction |
| `sessions.agent.get` | none | `{ binding: SessionAgentBinding or null }`: `id`, `session_id`, `agent_id`, `agent_revision`, `role` (`primary` or `delegate`), `definition_snapshot` (what was bound, E4), `bound_at`, `bound_by`, `ended_at` (null on the active row) | `session_not_found` | the session's active primary binding to an agent of the catalogue (docs/AGENTS.md); null: it runs as the host's one agent |
| `sessions.agent.bind` | `agent` *req* (the catalogue id) | `{ binding: SessionAgentBinding, previous: SessionAgentBinding or null }` | `session_not_found`, `session_forbidden`, `session_state`, `turn_in_flight`, `agent_not_found`, `agent_unresolved`, `session_settings_forbidden` | ends the active row and inserts the new one in one unit; takes effect from the next turn. `agent_unresolved` lists the missing `skills`, `mcp` and `tools` in its detail; an agent wider than the session's type is `session_settings_forbidden` |
| `sessions.agent.unbind` | none | `{ unbound: boolean, previous: SessionAgentBinding or null }` | `session_not_found`, `session_forbidden`, `turn_in_flight` | `unbound` is false when nothing was bound |
| `sessions.agent.history` | none | `{ items: SessionAgentBinding[] }`, newest first | `session_not_found` | the active row and the ones it replaced |
| `sessions.delete` | none | `{ deleted: boolean, forks_detached: number }` | `turn_running`, `session_state`, `session_forbidden` | deletes the session, its sub-agent sessions, facts and files. Refused while the session or one it started has a turn in flight or waiting (cancel first). Forks keep their own copy. The host releases file blobs after commit but **leaves the trace objects** (`tracePrefixes`) to its caller: EXTEND so the host purges them (`purgeTrace`), or the server cannot (it has no store handle). `trace_prefixes` and `file_blobs` are never in the result |
| `sessions.branch_from_message` | `message_id` *req* (an assistant message that is the final answer of its turn); `timeline_id` = the active one; `title` = the source's | `{ session: Session, timeline: Timeline, copied_turns }` | `message_not_found`, `not_an_assistant_message`, `not_a_final_answer`, `turn_not_terminal`, `timeline_not_found` | `201`. A new session owned by the caller, copying turns and messages through that answer; the source is untouched and may be suspended. Ratings, summaries, memory and call rows are not copied; files are copied as rows of the new session |
| `sessions.regenerate` | `turn_id` *req*; `timeline_id`; `settings` (E1); `instructions` string; `stream` boolean = true; `metadata` map; `new_timeline_id` (the id the client chose for the new branch); `external_ref` (the client's id for the new turn, unique in the tenant) | `{ session: Session, timeline: Timeline, turn: Turn, branched_from_turn_id, user_message: AiMessage, shared_turns: integer }`; the turn is `pending` | `turn_not_on_timeline`, `turn_not_terminal`, `user_message_not_found`, `empty_user_message`, `turn_in_flight`, `no_agent_source`, `limit_reached`, `session_state`, `timeline_exists`, `external_ref_taken` | `202`; follow `turn.id`. `new_timeline_id` and `external_ref` are additive: a client that draws the new branch before the answer comes names it, and the same `external_ref` sent again returns the first branch (nothing is written, nothing runs twice); a `new_timeline_id` that exists is `timeline_exists`. The result carries the new turn's `user_message` and the `shared_turns` count, so the client needs no transcript read. The turn's own user message is copied onto a new sibling timeline, which becomes the active one. **NEW below the host**: `regenerate` and `answerAgain` run the loop inside the call (`SessionRun`); a start-only variant (`branchIn` then `createTurn` with `activate`, and a worker to execute it) must be added to the services first |
| `sessions.edit_and_regenerate` | as `sessions.regenerate`, plus `message` *req* (a string or an **AiMessage**, parts as in [3](#3-shared-types)) | as `sessions.regenerate`; the new timeline's `branch_reason` is `edit` | as `sessions.regenerate` | same note; `editAndRegenerate` is the same `answerAgain` |
| `sessions.children` | `turn_id` (only the sub-agents of that turn) | `{ items: SubAgentSession[], next_cursor: null }`, oldest first (a `Session` plus `turn_state`, `turn_count`, `total_tokens`, `cost_usd`, `started_at`, `ended_at`, `child_count`, `pending_approvals`: docs/AGENT_SESSIONS.md, section 4) | `turn_not_found` | sessions a lead started through its tool calls; whoever may view the lead's session may read them (`mayView` follows `parent_session_id` for the `subagent` type only) |
| `sessions.subagents` | `session_id` or `project_id` (exactly one) | `{ items: SubagentSession[], next_cursor: null }` | `invalid_input`, `session_not_found` | Lists subagents the caller may view, oldest first. Each row includes the task, parent title and current state. The legacy `sessions.delegates` method returns the same rows. |
| `sessions.delegates` | `session_id` (the chat) or `project_id` (every chat of the project the caller may view); exactly one | `{ items: DelegateSession[], next_cursor: null }`, oldest first (a `SubAgentSession` plus `task`, the first line of the delegated task, and `parent_title`, the title of the chat that started it; null when untitled) | `invalid_input`, `session_not_found` | one batched read for the Delegates pane, so a project of many chats needs no call per chat. The chat needs the right to view it; a project returns the delegates bound to it that the caller may view |
| `sessions.mark_seen` | `session_id` | `{ session_id, viewed_at }` | `session_not_found` | stamps `session_views` for the caller as viewer with the server clock (a second call moves it forward); the seen marker of `agent_state`: a `done` delegate turns `idle` for that person only. `sessions.delegates` items also carry `agent_state`, `agent_state_cause` (null unless `unknown`) and `viewed_at` (docs/AGENT_SESSIONS.md, "Agent states") |
| `sessions.activity` | none | `{ items: [{ session_id, project_id, activity }] }` | none | the sessions with work going on now that the caller may view (`activity`: `turn` or `background`), read from what is running; `project_id` is null outside a project |
| `sessions.attention` | `project_id`; `no_project`; `top_level` | `{ items: SessionAttention[] }` | none | the attention tier of each session the caller may view (needs input, recently done, working, stale, idle), for Smart sort |
| `sessions.timelines` | none | `{ items: Timeline[], active_timeline_id }`, oldest first (root, then each branch) | | |
| `sessions.transcript` | `timeline_id` = the active one; `cursor` (the last depth read, default start); `limit` 1 to 200 = 20 turns | `{ timeline, items: TranscriptTurn[], next_cursor }` | `timeline_not_found`, `invalid_input` | paged by **whole turns** so a tool call is never cut from its result. The service's `afterDepth` is the cursor |
| `sessions.summaries.list` | `timeline_id` = the active one | `{ items: Summary[] }`, newest revision first | `timeline_not_found` | the first item is the current summary (`getSessionSummary`); empty while the branch has none |
| `sessions.context.measure` | `timeline_id` = the active one | `SessionContext` | `timeline_not_found` | CONTEXT SIZE NOW: what the next request is expected to carry, part by part. `source` is `last_request` when the composition the journal stored with the timeline's last model call of a turn (`session_message_context`, one row per call, independent of the trace store) is the base: `total_tokens` is the provider's own input count of that call (`input_tokens` plus the cache tokens) when `reported`, else the sum of the estimates; `components` (each named: the system prompt, every skill, the instructions, the memory recall, every tool definition, the user and assistant messages, each tool's calls and results, files; kinds `system`, `skill`, `instructions`, `memory`, `tool_definition`, `user`, `assistant`, `tool_call`, `tool_result`, `file`) add up to `total_tokens` exactly, each with its `estimated_tokens` (the rough count before scaling) and its share of `input_cost_usd` (null while the model is unpriced). `source` is `transcript` for a session with no stored composition (made before it was recorded): the stored messages are measured, nothing else is invented, and `not_recorded` lists `system`, `skill` and `tool_definition`, which were never stored with the messages. `by_kind` (`system` includes skills and instructions, `user` includes memory and files; each `{ tokens }`) is the same numbers by who wrote them. The window is the model's (`models.get`), not repeated here |
| `sessions.inspect` | `timeline_id` = the active one | `SessionInspect` | `timeline_not_found` | THE SESSION INSPECTOR: the turns of a timeline in order, each with its steps (one per model call, in the order the calls were made). A step has its `purpose`, `model`, `provider`, `stop_reason`, `latency_ms`, the four token counts, `cost_usd` (null while unpriced), the `components` of its request (as in `sessions.context.measure`; empty for a call made before they were recorded), its `prompt_digest` (null for a call made before snapshots were recorded) and its `calls`: the tool calls its answer made, read from the stored messages (`tool_name`, `started_at`, `ended_at`, `outcome` `ok`, `error` or `no_result`, `argument_bytes`). `totals` adds up usage and cost by model (`by_model`) and calls, errors and argument bytes by tool (`by_tool`). The text of the prompt is not here: `sessions.prompt_snapshot.get` reads it. Same permission as `sessions.context.measure` |
| `sessions.prompt_snapshot.get` | none | `PromptSnapshot` | `prompt_snapshot_not_found` | The text a model call was sent with, by the `prompt_digest` of a step of `sessions.inspect`: `system_parts` (`kind`, `name`, `text`, in the order sent) and `tools` (`name`, `description?`, `parameters`: the declaration). It can be large, so it is a read of its own. The text is private to the session: same permission as `sessions.context.measure` |
| `sessions.project.get` | none | `SessionProject`: `{ project: Project or null, workspace }`: the project the session works in (null when bound to none, or when the project is gone or the caller may no longer view it) and its task folder name | `session_not_found` | the binding made by `sessions.create` (docs/PROJECTS.md) |
| `sessions.project.unbind` | none | `SessionProject` (as `sessions.project.get`, `workspace` null) | `session_not_found` | clears the task folder of the binding only; the session stays in its project (docs/PROJECTS.md, "Missing folder") |
| `sessions.workspace.get` | none | `SessionWorkspace`: `{ path, exists }`: the absolute folder the session's file tools work in (`<base>/<session id>`), null when no file tool is mounted, and whether a tool has made it yet | `session_not_found` | the working folder, for the session's owner (docs/PLUGINS.md, "The built-in tools and the working folder") |
| `sessions.operations.list` | `aspect` string; `operation` string (an operation id, `<aspect>.<operation>`); `status` (`ok`, `failed`, `skipped`, `escalated`); `turn_id`; `cursor`; `limit` 1 to 200 = 50 | `{ items: OperationRun[], next_cursor }`, newest first | `session_not_found`, `invalid_input`, `invalid_cursor` | the runs of the session's operations on every branch. An `OperationRun` is the run record of docs/AGENT_SESSIONS.md ("The run record") in snake_case: `id`, `session_id`, `timeline_id`, `turn_id`, `aspect`, `operation`, `trigger`, `status`, `skip_reason`, `result`, `refs`, `supersedes_run_id`, `settings_digest`, `input_digest`, `decided_by`, `started_at`, `finished_at`, plus `attempt_count`, `usage` (the attempts added up: `prompt_tokens`, `completion_tokens`, `total_tokens`, the cache and reasoning counts) and `cost_usd` (null while an attempt is unpriced) |
| `sessions.operations.get` | none | `OperationRunDetail`: an `OperationRun` and `attempts`: `{ run_id, n, endpoint, model, provider, status, confidence, error_type, usage, cost_usd, latency_ms, generation_id, shadow }`, in the order the executor chain tried them | `session_not_found`, `operation_run_not_found` | one run (`run_id`, a path segment) with every attempt, shadow ones included |
| `sessions.operations.run` | `operation` *req* (an id of `operations.catalogue`); `timeline_id` = the active one; `input` (`{ title, guidance }`: `title` is a person's own title, recorded as a run decided by the person with no model call; `guidance` is what the operation should keep or focus on) | `{ run: OperationRunDetail, result }` | `session_not_found`, `session_busy`, `session_state`, `timeline_not_found`, `unknown_operation`, `operation_not_runnable`, `nothing_to_run`, `operation_failed`, `invalid_input`, `no_agent_source` | runs an operation now with trigger `manual`, through the one `runOperation` path (the same prompt, executor chain, settings, budget rules, run record and `operation.*` event as an automatic run). It does what `/compact` (the session summary) and `/rename` (the title) did. `unknown_operation`: the id is not in the catalogue; `operation_not_runnable`: the operation has no manual run (the permission check, the memory resolve); `nothing_to_run`: nothing to work on (no turn stored, or only a summary shown); `operation_failed`: the executors failed (the run is recorded and the previous projection stays). Refused `session_busy` while a turn runs or waits |
| `sessions.export` | `timeline_id` = the active one; `format` `markdown` or `json` = `markdown`; `name` string (a plain file name, never a path) | `{ path, bytes, format }` | `no_workspace`, `invalid_export_name`, `timeline_not_found` | write the transcript into the session's working folder (`/export`): per turn the user and assistant text, the tool calls (name and short arguments) and results (shortened), a usage footer; step records and reasoning are left out; every string is redacted (the secrets redactor, then the host's screen). The file is `export-<yyyy-mm-dd>-<first 8 of the session id>.md` (or `.json`) unless `name` is given; `-2`, `-3` ... is added instead of overwriting; the folder is made when it is not there. `no_workspace` when no file tool is mounted. docs/HOST.md, "Exporting a session" |
| `sessions.usage` | none | `SessionUsage`: `{ turns, tokens, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, unpriced_turns }` over every turn on every branch | | TOKENS USED: `tokens` is input plus output of every call (cache tokens are counted apart), the sum the turns closed with; it equals the sum of `usage.report` rows and of the turns' calls. `cost_usd` adds the priced turns only and `unpriced_turns` says how many it leaves out: a session of unpriced turns is not `$0`. A turn still running counts as a turn and has used nothing yet. NEW service `getSessionUsage` that calls `loadSession` (view) first |

**Gaps (sessions).** `getSession`, `listAllSessions`, `updateSession`, `branchFromMessage`, `listSubAgentSessions`, `listTimelines`, `getTranscript`, `listSessionSummaries` have no host method: each is a one-line `withEnv` wrapper that fills `caller` (and `tenant` where the service takes one). `createSession` and `deleteSession` need the fixes in their rows. Regenerate and edit have no non-blocking service. A per-call tenant on the host is **G0**.

### 4.3 Turns

A turn is started, then followed. `turns.start` stores the message and answers at once; the turn runs in the server; `turns.follow` streams it and survives a reconnect ([2.1.4](#214-starting-a-turn-is-not-blocking)). `host.generate` (blocking, the whole turn in one call) has **no catalogue method**: its output holds the in-process `AiAgentResponse`, and the request would stay open for the whole turn (open point 3).

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `turns.start` | rest+ws | `POST /api/v1/harness/sessions/{session_id}/turns` | NEW over `sendMessage`, then `executeTurn` | NEW | run |
| `turns.steer` | rest+ws | `POST /api/v1/harness/sessions/{session_id}/steer` | NEW over `steerMessage` | NEW | run |
| `turns.queue.list` | rest | `GET /api/v1/harness/sessions/{session_id}/queue` | NEW over `listQueue` | NEW | view |
| `turns.queue.withdraw` | rest | `DELETE /api/v1/harness/sessions/{session_id}/queue/{request_id}` | NEW over `withdrawRequest` | NEW | run (its author, or admin) |
| `turns.queue.promote` | rest | `POST /api/v1/harness/sessions/{session_id}/queue/{request_id}/promote` | NEW over `promoteRequest` | NEW | run (its author, or admin) |
| `turns.queue.move` | rest | `POST /api/v1/harness/sessions/{session_id}/queue/{request_id}/move` | NEW over `moveQueued` | NEW | run (its author, or admin) |
| `turns.queue.edit.begin` | rest | `POST /api/v1/harness/sessions/{session_id}/queue/{request_id}/edit` | NEW over `beginQueueEdit` | NEW | run (its author, or admin) |
| `turns.queue.edit.commit` | rest | `PUT /api/v1/harness/sessions/{session_id}/queue/{request_id}/edit` | NEW over `commitQueueEdit` | NEW | run (its author, or admin) |
| `turns.queue.edit.cancel` | rest | `DELETE /api/v1/harness/sessions/{session_id}/queue/{request_id}/edit` | NEW over `cancelQueueEdit` | NEW | run (its author, or admin) |
| `turns.queue.resolve` | rest | `POST /api/v1/harness/sessions/{session_id}/queue/{request_id}/resolve` | NEW over `resolveSteerDelivery` | NEW | run (its author, or admin) |
| `turns.get` | rest | `GET /api/v1/harness/sessions/{session_id}/turns/{turn_id}` | NEW over `getTurn` | NEW | view |
| `turns.calls` | rest | `GET /api/v1/harness/sessions/{session_id}/turns/{turn_id}/calls` | NEW over `listTurnCalls` | NEW | view |
| `turns.list` | rest | `GET /api/v1/harness/sessions/{session_id}/turns` | NEW over `listTurns` | NEW | view |
| `turns.cancel` | rest+ws | `POST /api/v1/harness/sessions/{session_id}/turns/{turn_id}/cancel`, `POST /api/v1/harness/sessions/{session_id}/cancel` | NEW over `requestCancel` | NEW | run |
| `turns.follow` | ws | none | NEW over `followTurn` | NEW | view |
| `turns.answer` | rest+ws | `POST /api/v1/harness/sessions/{session_id}/turns/{turn_id}/answers` | NEW over `answerTurn` | NEW | run |
| `turns.feedback.get` | rest | `GET /api/v1/harness/sessions/{session_id}/turns/{turn_id}/feedback` (and `.../messages/{message_id}/feedback`) | NEW over `getFeedback` | NEW | view |
| `turns.feedback.rate` | rest | `PUT` the same routes | NEW over `rateTurn`, `rateMessage` | NEW | view, and a person |
| `turns.feedback.edit` | rest | `PATCH` the same routes | NEW over `editTurnFeedback`, `editMessageFeedback` | NEW | view, and a person |
| `turns.feedback.remove` | rest | `DELETE` the same routes | NEW over `removeTurnFeedback`, `removeMessageFeedback` | NEW | view, and a person |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `turns.start` | `message` *req* (a string, or an **AiMessage** with `text` parts and `stored_file` file parts); `timeline_id` = the active one; `settings` (a sparse `AiAgentConfig`, E1: a call narrows, never widens); `instructions` string (replaces the agent's for this turn); `stream` boolean = true (whether the model streams; events flow either way); `metadata` map string to string; `idempotency_key`; `expires_in_seconds` (how long it may wait in the queue = the type's `queue.ttlSeconds`, a day); `external_ref` string (the client's turn id, unique in the tenant); `client_data` map (stored, never read); `traceparent` string; `expand_mentions` boolean = false (scan the message text for `!prompt` and `$skill` mentions and append their bodies as sourced context parts); `references` list of `{ kind, id, label? }` (the pills of the message; `kind` is `skill`, `prompt`, `file`, `folder`, `attachment` or `image`; strict, so an old host refuses it) | `{ request: Request, turn: Turn or null, queued: boolean, waiting_on: WaitingOn or null, created: boolean, ignored_references: list of { kind, id } (default []) }` | `session_forbidden`, `session_state`, `queue_full`, `no_agent_source`, `limit_reached`, `external_ref_taken`, `invalid_input`, `not_a_user_message`, `task_folder_missing` | `202`. The message is **queued, not refused** when a turn is running, waiting for a person or pending (`queued: true`, `waiting_on` says on what); otherwise `turn` is the new `pending` turn. A closed session refuses (`session_state`); a suspended one queues. The queue holds `queue.maxDepth` (20) requests. **Host method NEW**: `withEnv(sendMessage)`, commit, and if `output.turn` is `pending` run `executeTurn({ turnId, worker })` detached in a unit of its own (`openUnitNow`; a store without concurrent units, `describe().concurrent_units` false, runs one turn at a time: open point 4). The default `loops.turns` is off. Not exposed: `agent` (a client `AgentSpec`: tool sources, access classes: open point 6) |
| `turns.steer` | as `turns.start` (`references` too), and `mode` (`inject` or `redirect`) = `inject`; `reason` string (a redirect's why); `when_idle` (`next_turn` or `refuse`) = `next_turn` | as `turns.start` | `not_a_steer`, `not_running`, `not_steerable`, plus those of `turns.start` | `202`. Changes the turn in flight: `inject` is said before its next model call; `redirect` abandons its open calls. Reaches the turn within one poll (`cancelPollSeconds`, 2 s). A coding harness that takes no mid-turn message (`takesSteers`) gets it as the next message |
| `turns.queue.list` | `all` boolean = false (every request and what became of it, newest first); `limit` 1 to 500 = 100 | `{ items: Request[], depth, next_cursor: null }`; waiting ones in `seq` order | `invalid_limit` | `depth` is how many are waiting ("3 messages waiting") |
| `turns.queue.withdraw` | none | `{ request: QueueItem, withdrawn: boolean }` | `request_not_found`, `queue_locked` | `withdrawn: false` when it was not queued any more, or a steer its running turn has taken; a turn it started exists and the way back is a branch |
| `turns.queue.promote` | none | `{ request: QueueItem }` | `request_not_found`, `request_not_queued`, `delivery_pending`, `queue_locked`, `nothing_to_steer`, `not_steerable`, `session_state` | one atomic step: the queued message row becomes a queued `steer` (`inject`, `promoted_at` set) with its id, author, text, key and place; a retry returns it as it is. `nothing_to_steer`: no turn is running, so it will simply be the next turn |
| `turns.queue.move` | `before_request_id` *req* (a queued message id, or null for the end) | `{ moved: boolean }` | `request_not_found`, `request_not_queued`, `delivery_pending`, `queue_locked` | moves one queued `message` in front of another. Only queued messages trade their existing `seq` values (steers keep theirs); `moved: false` when the place does not change. Publishes `turn_queue.changed` with `change: moved` |
| `turns.queue.edit.begin` | `lease_id` (renews that lease) | `{ lease_id, expires_at, request: QueueItem }` | `request_not_found`, `request_not_queued`, `delivery_pending`, `not_editable`, `queue_locked`, `queue_lease_lost`, `queue_lease_expired` | takes the session's one edit lease on a queued message; while it lives the drain is held. `queue.editLeaseSeconds` (120) |
| `turns.queue.edit.commit` | `lease_id` *req*, `message` *req* (the new text) | `{ request: QueueItem, turn: Turn? }` | `request_not_found`, `request_not_queued`, `delivery_pending`, `queue_lease_lost`, `queue_lease_expired`, `empty_user_message` | replaces the text in place (same id, place and key; `edited_at` set) and releases the lease; `turn` is the one the release let the queue start |
| `turns.queue.edit.cancel` | `lease_id` *req* | `{ released: boolean, turn: Turn? }` | `request_not_found` | releases the lease; idempotent |
| `turns.queue.resolve` | `attempt_id` *req*; `resolution` (`dismissed` or `resent`) *req*; `acknowledge_duplicate_risk` boolean = false (must be true to resend) | `{ request: QueueItem, replacement: QueueItem or null, resolution, created: boolean, turn: Turn or null }` | `request_not_found`, `request_not_a_steer`, `invalid_request_attempt`, `request_not_uncertain`, `attempt_mismatch`, `attempt_already_resolved`, `replacement_missing`, `request_not_queued`, `duplicate_risk_unacknowledged`, `invalid_input`, `session_state` | resolves an uncertain steer delivery once: dismisses it, or with explicit duplicate-risk acknowledgment retires it and creates one fresh ordinary queued message (no delivery metadata) that can drain; idempotent on retries. The queue projection carries `delivery` with state, attempt id and cause for held items, never owner or receipt |
| `turns.get` | none | `TranscriptTurn` | `turn_not_found` | the turn with its messages (by `sequence`) and tool calls |
| `turns.calls` | none | `{ turn_id, items: TurnCall[] }`, in the order the calls were made | `turn_not_found` | the model calls the turn made (every purpose: its answers, a title, a summary), each with its four token counts, for a call an operation made its `aspect`, `operation`, `run_id` and `attempt` (the place in the run's executor chain; null for the turn's own calls), `cost_usd` (null while unpriced; `priced` says which) and, when the engine recorded it, the `context` of its request: `reported`, `request_tokens`, `estimated_tokens`, `input_cost_usd`, `output_cost_usd` and the named `components` (as in `sessions.context.measure`). The turn's tokens and cost are the sum of its calls |
| `turns.list` | `timeline_id` = the active one | `{ timeline: Timeline, items: Turn[], next_cursor: null }`, by `depth` | `timeline_not_found` | not paged: use `sessions.transcript` for long sessions |
| `turns.cancel` | `reason` string = `canceled`; `clear_queue` boolean = false (also drop what was queued; by default queued messages still run) | `{ turn: Turn or null, changed: boolean, cancelling: boolean }` | `turn_not_found` | without a turn id: the session's turn that has not ended. A `pending` turn is closed `canceled` at once; a running or waiting one is marked and its process stops at its next check (`cancelling: true`); an ended turn is not changed. **Idempotent.** The service's `by` (`user`, `session`, `system`) is not a param: the server passes `user`. The host must commit (the service does not) |
| `turns.follow` | `turn_id` *req*; `after` string (the last `seq` the client has) = `"0"`; `include_deltas` boolean = true (the model's stream, delta by delta) | subscription: `{ sub, cursor }`, then notifications whose `event` is a **FeedLine** ([4.14](#414-subscriptions-websocket)) | `session_not_found`, `turn_not_found`, `no_live_feed` | see below. Ends with `feed.end` and `closed: ended`. The poll interval and abort signal of `followTurn` are the server's |
| `turns.answer` | `ask_id` *req*; `approved` boolean; `reason` string; `duration` (`once`, `turn`, `session`); `replies` list of `{ question_id, chosen, custom }` | `{ held: boolean, request_id: string or null }` | `turn_not_found`, `not_awaiting`, `invalid_answer`, `already_resolved`, `turn_closed`, `resolution_not_outstanding`, `turn_not_waiting` | answers an ask of the turn itself. `ask_id` is the `askId` of `tool.approval_requested` (`approve:<tool_use_id>`) or of `ask.requested`. `held: true`: relayed to the process holding an `awaiting_approval` turn through the store (a session request of kind `answer`, expiring in 15 min if untaken). `held: false`: the turn was `awaiting_input` and is now `pending`; **the host must then run it** (`executeTurn`), as for `turns.start`. Answering twice is one request. A *decline* of a question cannot be expressed (the services build the `AiAnswer` with `outcome` `answered`): gap |
| `turns.feedback.get` | `message_id` (REST: the path) | `{ my_rating: 1, 2, 3 or null, my_comment, mine: Feedback or null, tally: Tally }` | `turn_not_found`, `message_not_found` | no terminal turn and no collecting type needed to read |
| `turns.feedback.rate` | `rating` *req* (1, 2 or 3); `comment` string, at most 2000 characters; `surface` *req* string 1 to 64 characters (which client gave it: `web`, `cli`) | `{ feedback: Feedback, changed: boolean, tally: Tally }` | `rater_not_a_person`, `turn_not_terminal`, `feedback_not_collected`, `message_not_found`, `message_not_rateable`, `attribution_rejected`, `invalid_input` | one rating per person and target; a different rating updates in place, the same one changes nothing. The service's `attribution.trust` is **the server's**, never a param: `verified` when the token is a verified identity, otherwise `claimed`; a claimed write never changes a verified rating (`attribution_rejected`). Only a `user` caller rates (`rater_not_a_person`); only an ended turn; only a session type with `feedback.collect`; only an assistant message |
| `turns.feedback.edit` | `rating`, `comment` (null clears; absent keeps), `surface` *req* | as `turns.feedback.rate` | as rate, minus the new-rating rules | edits the caller's own rating only |
| `turns.feedback.remove` | `surface` *req* | `{ removed: boolean, tally }` | `rater_not_a_person`, `turn_not_found`, `message_not_found`, `attribution_rejected` | removing twice is not an error (`removed: false`) |

**The turn's feed (`turns.follow`).** Every event of a turn has a `seq` rising by one, shared by the loop's events and the session layer's (`TurnEvents`). The service reads the in-process feed (`SessionEnv.feed`, an `ITurnFeed`: a bounded buffer per turn and its readers) and fills what the feed let go of from the stored trace, joined by `seq`; for a turn another process runs it polls the trace. `after` is exact: the client gets what came after and none of what it has. What neither the feed nor the trace has is said with a `feed.gap` marker, never skipped silently. A reader that is too slow is let go by the feed; the service attaches again from the last `seq` on its own (`attached.lagged`), so a slow client sees no loss but its socket buffer ([2.2.3](#223-subscription-lifecycle)) is the real limit. The turn's end is `feed.end` with its `state` and last `seq`; a turn that suspends (`awaiting_input`, `awaiting_tool`) also ends the follow, so a client that wants to see it go on subscribes again after answering. The feed keeps at most 10000 events a turn, a reader may be 1000 behind, and 256 ended turns are kept for late readers (`MemoryTurnFeedOptions` defaults). Tool output and errors go through the host's screen before they are sent (`screenedLine`; a screen that throws sends `[withheld: the screen failed on this text]`).

**Gaps (turns).** `startTurn`/`sendMessage` and `steerMessage` with a detached executor, `followTurn`, `requestCancel`, `answerTurn`, `getTurn`, `listTurns`, `listQueue`, `withdrawRequest` and the feedback services have no host method. Specifically the host must: (1) run a `pending` turn after `turns.start` and after `turns.answer` resolves a waiting turn; (2) own the feed and the trace store options a server needs (`feed`, `trace`); (3) expose `followTurn` as an async iterator that keeps no transaction open (the service already commits before it waits); (4) commit after `requestCancel` and `answerTurn`, which do not. Stale-turn recovery (`recoverStaleTurns`) and the pending-turn worker are host loops (`loops.recovery`, `loops.turns`), not methods; the server owns `host.start()` (plan, "The server").

### 4.4 Approvals

Two mechanisms exist and the protocol keeps both visible. A turn's **own** asks (a tool needing a yes, a question) are answered with `turns.answer`: the ask is in the feed (`tool.approval_requested`, `ask.requested`) and, for `awaiting_input`, in the turn's `suspension`. A **sub-agent's** asks are stored as `SessionApprovalAsk` rows at the root session and answered with `approvals.answer` from the root or any session on the path (`docs/AGENT_SESSIONS.md`, section 4).

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `approvals.list` | rest | `GET /api/v1/harness/sessions/{session_id}/approvals` | NEW over `listPendingApprovals` | NEW | view |
| `approvals.answer` | rest+ws | `POST /api/v1/harness/sessions/{session_id}/approvals/{ask_id}/answer` | NEW over `answerApproval` | NEW | run on the named session (none on the child that raised it) |
| `approvals.waiting` | rest | `GET /api/v1/harness/approvals/waiting` | NEW (no service) | NEW | view on each session |
| `approvals.inbox` | rest | `GET /api/v1/harness/approvals/inbox` | NEW over `listApprovalInbox` | NEW | run on the origin session of each ask |
| `approvals.claim` | rest | `POST /api/v1/harness/approvals/{approval_id}/claim` | NEW over `claimApproval` | NEW | run on the origin session |
| `approvals.release` | rest | `POST /api/v1/harness/approvals/{approval_id}/release` | NEW over `releaseApproval` | NEW | run on the origin session |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `approvals.list` | none | `{ items: PendingApproval[], next_cursor: null }`, oldest first | `session_not_found` | the pending asks raised in this session or any session below it. Stored asks of sub-agent runs only |
| `approvals.answer` | `raised_session_id` (needed when two asks below `session_id` carry the same `ask_id`); `approved` boolean (*req* unless the ask is a question); `reason`; `duration` (`once`, `turn`, `session`); `replies` | `{ ask: Ask, answer: Answer }`. `Ask` is the **PendingApproval** fields plus `state` (`pending`, `answered`, `expired`, `canceled`), `answer?` (**Answer**), `answered_by?`, `answered_at?` | `ask_not_found`, `not_pending`, `ambiguous_ask`, `approval_needs_answer`, `session_forbidden` | recorded once: of two racing answerers one gets `not_pending`. Committed **before** the waiting run is woken. Same decline gap as `turns.answer` |
| `approvals.waiting` | `cursor`, `limit` | `{ items, next_cursor }`; an item is `{ session_id, turn_id, turn_state, kind (`approval` or `question`), ask_id, tool, input, title, description, deadline? }` | none | every turn of a session the caller may view that is `awaiting_approval` or `awaiting_input`, oldest first, so a client can show "3 things need you" without opening each session. **NEW below the host**: an `awaiting_approval` turn's ask is not on the turn row, but the call is in `awaiting_reply` in `session_tool_calls` with its input and deadline (`ask_id` is `approve:<tool_use_id>`); an `awaiting_input` turn's asks are in `suspension.waiting`. No repository query lists turns by state for a visibility (`activeByState` only counts) |
| `approvals.inbox` | `cursor`, `limit` | `{ items, next_cursor }`; an item is the **PendingApproval** fields plus `claimed_by` and `claim_expires_at` (both null without a live claim) | none | the pending asks the caller may run the origin session of, oldest first |
| `approvals.claim` | `approval_id` | `{ approval_id, claimed_by, expires_at }` | `ask_not_found`, `not_pending`, `approval_claimed`, `session_forbidden` | an advisory "I am on it" for 5 minutes; the claimant's own repeat refreshes it. An answer by someone else still settles the ask |
| `approvals.release` | `approval_id` | `{ released }` | `ask_not_found`, `not_pending`, `approval_claimed`, `session_forbidden` | drops the caller's own claim; another person's live claim is `approval_claimed` |

**Gaps (approvals).** `listPendingApprovals` and `answerApproval` have no host method (`answerApproval` commits itself). `approvals.waiting` needs a repository query. Declining a question needs an `outcome` on `answerTurn` and `answerApproval` inputs. The subscription `approvals.watch` is NEW ([4.14](#414-subscriptions-websocket)).

### 4.5a Automation script catalogue

Source saves never execute. Session access and the token's `automation:read` or `automation:write` scope intersect. The catalogue retains immutable source/metadata revisions through document versions and blobs, with SHA-256 over exact UTF-8 executable bytes (256 KiB maximum). These session documents cannot be read, restored or purged through the host-wide configuration version API; generic pruning preserves them. Deletion tombstones the catalogue row; explicit authorized historical revision reads remain available while the owning session exists. No run, browser or execution grant is exposed by this slice.

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `automation.scripts.create` | rest | `POST /api/v1/harness/automation/scripts` | NEW over createAutomationScript | NEW | run |
| `automation.scripts.update` | rest | `PUT /api/v1/harness/automation/scripts/{script_id}` | NEW over updateAutomationScript | NEW | run |
| `automation.scripts.list` | rest | `GET /api/v1/harness/automation/scripts` | NEW over listAutomationScripts | NEW | view |
| `automation.scripts.get` | rest | `GET /api/v1/harness/automation/scripts/{script_id}` | NEW over getAutomationScript | NEW | view |
| `automation.scripts.delete` | rest | `DELETE /api/v1/harness/automation/scripts/{script_id}` | NEW over deleteAutomationScript | NEW | admin |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `automation.scripts.create` | `session_id`, `name`, `source`, `manifest` required | source document, `201` | `session_not_found`, `session_forbidden`, `invalid_input` | manifest has api_version 1 and language javascript or typescript; invalid syntax may be saved |
| `automation.scripts.update` | `expected_revision`, `name`, `source`, `manifest` required | source document | `automation_script_not_found`, `session_forbidden`, `version_conflict`, `invalid_input` | exact unchanged saves are no-ops after the revision check; changed metadata appends a revision |
| `automation.scripts.list` | `session_id` required; `cursor`, `limit` optional | summary page | `session_not_found` | active scripts only; no source in summaries; cursor is last script id |
| `automation.scripts.get` | `revision` optional | source document | `automation_script_not_found` | revision omitted reads current active source; explicit revision reads retained history |
| `automation.scripts.delete` | `expected_revision` required | deleted boolean | `automation_script_not_found`, `session_forbidden`, `version_conflict` | repeating the same successful delete is idempotent; stale edits/deletes conflict |

### 4.5b Durable automation requests and artifacts

Internal feature branch contract: production admission explicitly rejects requests with runtime_unavailable until a native executor and attested activated bundle exist. Session access intersects each token scope. A grant authorizes one immutable source/input/target snapshot and one run; retry requires a fresh explicit approval. Sensitive trace capture requires separate person/admin authorization. Saving source still never executes. No operative Run UI or agent execution tool is exposed.

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `automation.runs.retry` | rest | `POST /api/v1/harness/automation/runs/{run_id}/retry` | `retryAutomationRun` | EXISTS | automation:run and session access |
| `automation.artifacts.get` | rest | `GET /api/v1/harness/automation/artifacts/{artifact_id}` | `getAutomationArtifact` | EXISTS | automation:read and session access |
| `automation.artifacts.list` | rest | `GET /api/v1/harness/automation/runs/{run_id}/artifacts` | `listAutomationArtifacts` | EXISTS | automation:read and session access |
| `automation.artifacts.read` | rest | `GET /api/v1/harness/automation/artifacts/{artifact_id}/content` | `readAutomationArtifact` | EXISTS | automation:read and session access |
| `automation.artifacts.promote` | rest | `POST /api/v1/harness/automation/artifacts/{artifact_id}/attachment` | `promoteAutomationArtifact` | EXISTS | files:write and session access |
| `automation.grants.request` | rest | `POST /api/v1/harness/automation/grants` | `requestAutomationGrant` | EXISTS | automation:run and session access |
| `automation.grants.get` | rest | `GET /api/v1/harness/automation/grants/{grant_id}` | `getAutomationGrant` | EXISTS | automation:read and session access |
| `automation.grants.list` | rest | `GET /api/v1/harness/automation/grants` | `listAutomationGrants` | EXISTS | automation:read and session access |
| `automation.grants.decide` | rest | `POST /api/v1/harness/automation/grants/{grant_id}/decision` | `decideAutomationGrant` | EXISTS | automation:authorize and session access |
| `automation.grants.revoke` | rest | `POST /api/v1/harness/automation/grants/{grant_id}/revoke` | `revokeAutomationGrant` | EXISTS | automation:authorize and session access |
| `automation.runs.start` | rest | `POST /api/v1/harness/automation/runs` | `startAutomationRun` | EXISTS | automation:run and session access |
| `automation.runs.get` | rest | `GET /api/v1/harness/automation/runs/{run_id}` | `getAutomationRun` | EXISTS | automation:read and session access |
| `automation.runs.list` | rest | `GET /api/v1/harness/automation/runs` | `listAutomationRuns` | EXISTS | automation:read and session access |
| `automation.runs.cancel` | rest | `POST /api/v1/harness/automation/runs/{run_id}/cancel` | `cancelAutomationRun` | EXISTS | automation:run and session access |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `automation.runs.retry` | `run_id`, `request_id`, `grant_id`, `inputs` | scoped status or manifest; no source, inputs, tenant or blob key | `session_not_found`, `session_forbidden`, `automation_resource_not_found`, `automation_authorization_required`, `automation_script_not_found`, `invalid_input`, `version_conflict` | Explicitly request a new run for terminal pinned work using a fresh approval; never replays automatically |
| `automation.artifacts.get` | `artifact_id` | scoped status or manifest; no source, inputs, tenant or blob key | `session_not_found`, `session_forbidden`, `automation_resource_not_found`, `automation_authorization_required`, `automation_script_not_found`, `invalid_input`, `version_conflict` | Read one visible artifact manifest with its sensitive capture authority checks |
| `automation.artifacts.list` | `run_id` | scoped status or manifest; no source, inputs, tenant or blob key | `session_not_found`, `session_forbidden`, `automation_resource_not_found`, `automation_authorization_required`, `automation_script_not_found`, `invalid_input`, `version_conflict` | List visible run artifact manifests without exposing blob keys |
| `automation.artifacts.read` | `artifact_id` | inert attachment bytes | `session_not_found`, `session_forbidden`, `automation_resource_not_found`, `automation_authorization_required`, `automation_script_not_found`, `invalid_input`, `version_conflict`, `files_not_configured` | Download verified bytes as an inert attachment; sensitive traces require additional trace scope |
| `automation.artifacts.promote` | `artifact_id` | scoped status or manifest; no source, inputs, tenant or blob key | `session_not_found`, `session_forbidden`, `automation_resource_not_found`, `automation_authorization_required`, `automation_script_not_found`, `invalid_input`, `version_conflict`, `files_not_configured`, `file_unsupported`, `file_too_large`, `file_limit_reached` | Explicitly promote one nonsensitive artifact under the session attachment policy |
| `automation.grants.request` | `session_id`, `request_id`, `script_id`, `revision`, `inputs`, `target`, `policy`, `sensitive_trace_requested`, `expires_at` | scoped status or manifest; no source, inputs, tenant or blob key | `session_not_found`, `session_forbidden`, `automation_resource_not_found`, `automation_authorization_required`, `automation_script_not_found`, `invalid_input`, `version_conflict` | Request one bounded execution approval for exact source, inputs and target |
| `automation.grants.get` | `grant_id` | scoped status or manifest; no source, inputs, tenant or blob key | `session_not_found`, `session_forbidden`, `automation_resource_not_found`, `automation_authorization_required`, `automation_script_not_found`, `invalid_input`, `version_conflict` | Read a visible session execution approval |
| `automation.grants.list` | `session_id`, `limit` | scoped status or manifest; no source, inputs, tenant or blob key | `session_not_found`, `session_forbidden`, `automation_resource_not_found`, `automation_authorization_required`, `automation_script_not_found`, `invalid_input`, `version_conflict` | List visible session execution approvals |
| `automation.grants.decide` | `grant_id`, `expected_revision`, `decision`, `allow_sensitive_capture` | scoped status or manifest; no source, inputs, tenant or blob key | `session_not_found`, `session_forbidden`, `automation_resource_not_found`, `automation_authorization_required`, `automation_script_not_found`, `invalid_input`, `version_conflict` | A person administers exact execution authority, with separate sensitive capture consent |
| `automation.grants.revoke` | `grant_id`, `expected_revision` | scoped status or manifest; no source, inputs, tenant or blob key | `session_not_found`, `session_forbidden`, `automation_resource_not_found`, `automation_authorization_required`, `automation_script_not_found`, `invalid_input`, `version_conflict` | Revoke authority and request cancellation; live work remains stopping until exit |
| `automation.runs.start` | `session_id`, `request_id`, `grant_id`, `inputs` | scoped status or manifest; no source, inputs, tenant or blob key | `session_not_found`, `session_forbidden`, `automation_resource_not_found`, `automation_authorization_required`, `automation_script_not_found`, `invalid_input`, `version_conflict` | Persist an explicitly approved execution request; unavailable runtimes return a rejected run |
| `automation.runs.get` | `run_id` | scoped status or manifest; no source, inputs, tenant or blob key | `session_not_found`, `session_forbidden`, `automation_resource_not_found`, `automation_authorization_required`, `automation_script_not_found`, `invalid_input`, `version_conflict` | Read durable execution status without source or inputs |
| `automation.runs.list` | `session_id`, `limit`, `cursor` | scoped status or manifest; no source, inputs, tenant or blob key | `session_not_found`, `session_forbidden`, `automation_resource_not_found`, `automation_authorization_required`, `automation_script_not_found`, `invalid_input`, `version_conflict` | List durable session execution status |
| `automation.runs.cancel` | `run_id`, `expected_revision` | scoped status or manifest; no source, inputs, tenant or blob key | `session_not_found`, `session_forbidden`, `automation_resource_not_found`, `automation_authorization_required`, `automation_script_not_found`, `invalid_input`, `version_conflict` | Request cancellation of the exact current run revision |

Opaque script input objects are verbatim at every depth; transport casing conversion never changes their keys. Lifecycle events are trusted adapter facts only: no wire method accepts a state, worker, lease, result or artifact location. Artifact writes stage bounded verified bytes in a durable ledger before content-addressed FileStore.put; recovery repeats persistence only. Reads verify hashes and use attachment disposition/application/octet-stream; trace archives never execute in an app document and cannot be promoted to model attachments. A sensitive read also needs traces:read, and explicit promotion applies normal files policy.

### 4.5 Files

Bytes move over REST only ([2.1.5](#215-files-raw-bodies-and-ranges)). A file belongs to a session; its id is global, so the routes after creation do not repeat the session.

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `files.attach` | rest | `POST /api/v1/harness/sessions/{session_id}/files?name=` (raw body) | `attach` | EXISTS | run |
| `files.list` | rest | `GET /api/v1/harness/sessions/{session_id}/files` | `listFiles` | EXISTS | view |
| `files.get` | rest | `GET /api/v1/harness/files/{file_id}` | NEW over `getSessionFile` | NEW | view (else `file_not_found`) |
| `files.read` | rest | `GET /api/v1/harness/files/{file_id}/content` | `readFile` | EXISTS | view |
| `files.delete` | rest | `DELETE /api/v1/harness/files/{file_id}` | `deleteFile` | EXISTS | run |
| `files.units.read` | rest | `GET /api/v1/harness/files/{file_id}/units` | `readHistory` with `scopes: ["file_units"]` | EXISTS | view |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `files.attach` | `name` *req* (query); the body is the bytes; `Content-Type` is the media type | **File**, `201` | `files_not_configured`, `file_unsupported`, `file_too_large`, `file_limit_reached`, `session_not_found`, `session_forbidden` | policy is the session type's `files` settings: `max_bytes` (default 33554432), `max_per_session` (20), `allowed_types` (media types or prefixes such as `image/*`; default all), `ingest`. The name is sanitised (`sanitizedFileName`) and the media type normalised (`storedMediaType`), so the result may differ from the request. A new file is `ingest_state: pending` when an extractor takes its type and `ingest` is on, else `skipped`. The bytes go to the store first, the row second. The host method takes a stream: EXISTS |
| `files.list` | none | `{ items: File[], next_cursor: null }`, oldest first, live files only | | |
| `files.get` | none | **File** (carries the ingest state: `ingest_state`, `ingest_attempts`, `ingest_error`, `ingested_at`, `extractor`, `extractor_version`, `unit_count`) | `file_not_found` | poll it, or watch the doctor's counts, to see `pending` become `ready` |
| `files.read` | `Range` header | the bytes; `200` or `206` | `file_not_found`, `range_not_satisfiable`, `files_not_configured` | a missing blob is `file_not_found`. The host result holds a `ReadableStream` (an in-process value): the server pipes it. The file row is in the result of the host method, not the stream, so headers come from it |
| `files.delete` | none | `{ deleted: true }` | `file_not_found`, `session_forbidden` | marks the row deleted and removes its units and vectors; the blob stays until no live row references it (collector: `admin.files.collect`). The host method returns nothing |
| `files.units.read` | `from`, `to` (unit indexes from 0, both inclusive; a side left out is open); `cursor`; `limit` 1 to 100 = 20 units a page; `max_chars` 200 to 100000 = 20000 | `{ session_id, file: { file_id, name, media_type, ingest_state, ingest_error, unit_count }, units: FileUnit[], notice?, next_cursor, truncated, chars, max_chars }` | `file_not_found`, `invalid_input`, `invalid_cursor` | a file whose units are not ready answers its state and a `notice`, no units. The server first reads the file row (`files.get`) to find `session_id`, because `readHistory` takes it. The same as `history.read` with `scopes: ["file_units"]` and `file_id` |

**Gaps (files).** `getSessionFile` has no host method. The upload ceiling is `min(session type's max_bytes, 32 MiB)`: a larger limit in settings has no effect (the store takes `Math.min(policy.maxBytes, DEFAULT_FILE_MAX_BYTES)`): the doctor's `files.limits` shows the policy, not the ceiling. `host.readFile` throws a plain `RangeError` on an inverted range. A presigned download (`IFileStore.presign`, only on `s3`) exists in the store and is not in the protocol: the server streams.

### 4.6 Search and read

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `history.search` | rest | `POST /api/v1/harness/history/search` (safe) | `searchHistory` | EXISTS | search_history, then visibility in the query |
| `history.read` | rest | `POST /api/v1/harness/sessions/{session_id}/history/read` (safe) | `readHistory` | EXISTS | view; `turn_full` also read_full |
| `memory.search` | rest | `POST /api/v1/harness/memory/search` (safe) | `searchMemory` | EXTEND | search_memory, then each type's `memory.visibility` |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `history.search` | `mode` (`hybrid`, `semantic`, `keyword`, `grep`, `glob`) = `hybrid` with an embedding, else `keyword`; `query` string (modes `hybrid`, `semantic`, `keyword`); `pattern` string, at most 200 characters (`grep`, case-insensitive JavaScript regex); `glob` string, at most 200 characters, over `sessions/<session_id>/turns/<position>/first\|last\|summary` and `sessions/<session_id>/files/<file_id>/<unit_index>` (`glob`); `sources` list of `turn_edges`, `turn_summaries`, `file_units` = all three; `edge` (`first`, `last`; edges only); `session_types` list; `labels` map string to list of strings (each key must hold one of its values); `since`, `until` (ISO; when the turn started, or the file was attached); `timeline` (`active` or `all`) = `active`; `exclude_session_ids` list; `limit` 1 to 100 = 20 | `{ hits: HistoryHit[], mode, semantic, truncated, bound: { reason (`scan_bound`, `scan_budget`, `timeout`), limit } or null, notice?, next_cursor: null }` | `history_search_forbidden`, `invalid_input`, `mode_unavailable` (`details.allowed`), `bad_pattern`, `pattern_too_long` | the tenant is the host's; each scan joins the sessions and applies the caller's `Visibility` in SQL, so a guessed id finds nothing. Reads the newest 5000 candidates (`SCAN_BOUND`); `truncated` and `bound` say when something was left unread. A model that cannot embed the query costs the semantic channel and never the search (`semantic: false`). `scan_budget` is not a param. The host's `embedding` and tenant are filled by the host |
| `history.read` | `turns` (`{ from, to }` positions from 1, inclusive, a side left out is open; or `{ ids }` of at most 100 turn ids) = all; `scopes` *req*, at least one of `turn_edges`, `turn_summaries`, `turn_full`, `file_units` (`file_units` stands alone); `file_id` (`file_units`); `units` (`{ from, to }`); `timeline` (`active` or `all`) = `active`; `limit` 1 to 100 = 20 turns; `max_chars` 200 to 100000 = 20000; `cursor` | `{ session_id, turns: ReadTurn[], file?, units?, notice?, next_cursor, truncated, chars, max_chars }`. A `ReadTurn` is `{ turn_id, position, edges?, summary?, summaries?, messages?, messages_omitted?, truncated }`; an edge or message is `{ id, role, parts, truncated }` (`edge`: `first` or `last` on an edge) with parts as a model reads them: `text`, `file` described (`media_type`, `name`, `source`, `bytes` or `uri` or `file_id`), `tool_use` (`tool_use_id`, `name`, `input` as a string), `tool_result` (`tool_use_id`, `is_error`, `output`), `reasoning` (`chars` only) | `session_not_found`, `turn_not_found`, `read_full_forbidden`, `invalid_input`, `invalid_cursor`, `file_not_found` | bounded by `limit` turns and `max_chars` characters a page; a text cut to fit says so, a turn that does not fit waits for the next page. The parts are already snake_case in the service. Files are described, never their bytes |
| `memory.search` | `text` string; `mode` (as above); `keywords` list (at most 20), `keywords_mode` (`any`, `all`); `pattern` (at most 256), `glob`; `scope` `{ agent_refs, session_types, owner_ids, session_ids, team_refs }` (each `null` = any, a list = one of these, an empty list = none); `kinds` list; `since` (ISO); `include_superseded` boolean = false; `tags` list (at most 12), `tags_mode` (`any`, `all`); `limit` 1 to 100 = 20; `min_relevance` number or `"auto"` | `{ hits: MemoryHit[], semantic, truncated?, bound?, notice? }` | `memory_search_forbidden`, `invalid_input`, `mode_unavailable`, `bad_pattern`, `pattern_too_long`, `search_timeout` | **EXTEND**: `HostMemorySearch` carries only `text` and `sessionId`, and `MemorySearched` only `hits` and `semantic`. The host must take the rest of `MemoryQuery` (`MemoryQuerySchema` is already a strict schema: the wire params are its fields in snake_case) and return `MemorySearchResult`. `session_id` (the service's `ownSessionId`: that session's facts are found whatever the scope and visibility) is **not a param**: the service never checks that the caller may view it, and `host.searchMemory` passes the caller's `sessionId` straight through (open point 5). The audience is fixed to `{ owner_id: caller.id, privileged: false }` and is not a param (`privileged` would show every person's `owner`-visibility facts). A hit collapses the facts that are one fact into its current fact |

**Gaps (search).** `searchMemory` needs the fields above. Neither history search nor memory search pages: they answer the best `limit` and a `truncated` flag. `history.read` and `history.search` take `since` and `until` as `Date` in the services: the server parses the ISO string.

### 4.7 Memory facts

Facts are kept per session, so list, add, remove and import take a session; get, edit, history and members take only the fact's id and find the session through it.

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `memory.facts.add` | rest | `POST /api/v1/harness/sessions/{session_id}/memory/facts` | `addMemory` | EXISTS | admin |
| `memory.facts.list` | rest | `GET /api/v1/harness/sessions/{session_id}/memory/facts` | NEW over `listSessionMemory` | NEW | view |
| `memory.facts.get` | rest | `GET /api/v1/harness/memory/facts/{memory_id}` | NEW over `getSessionMemory` | NEW | view |
| `memory.facts.edit` | rest | `PATCH /api/v1/harness/memory/facts/{memory_id}` | NEW over `editSessionMemory` | NEW | admin |
| `memory.facts.remove` | rest | `DELETE /api/v1/harness/sessions/{session_id}/memory/facts/{memory_id}` | NEW over `removeSessionMemory` | NEW | admin |
| `memory.facts.history` | rest | `GET /api/v1/harness/memory/facts/{memory_id}/history` | NEW over `readSessionMemory` | NEW | search_memory |
| `memory.facts.members` | rest | `GET /api/v1/harness/memory/facts/{memory_id}/members` | NEW over `sessionMemoryMembers` | NEW | view |
| `memory.facts.import` | rest | `POST /api/v1/harness/sessions/{session_id}/memory/facts/import` | NEW over `importSessionMemories` | NEW | admin |
| `memory.labels.list` | rest | `GET /api/v1/harness/memory/labels` | NEW over `listMemoryLabels` | NEW | view |
| `memory.labels.create` | rest | `POST /api/v1/harness/memory/labels` | NEW over `createMemoryLabel` | NEW | tenant admin or operator |
| `memory.labels.update` | rest | `PATCH /api/v1/harness/memory/labels/{label_id}` | NEW over `updateMemoryLabel` | NEW | tenant admin or operator |
| `memory.labels.delete` | rest | `DELETE /api/v1/harness/memory/labels/{label_id}` | NEW over `deleteMemoryLabel` | NEW | tenant admin or operator |
| `memory.admin.tombstones.list` | rest | `GET /api/v1/harness/admin/memory/tombstones` | NEW over `listMemoryTombstones` | NEW | tenant admin |
| `memory.admin.tombstones.lift` | rest | `DELETE /api/v1/harness/admin/memory/tombstones/{tombstone_id}` | NEW over `liftMemoryTombstone` | NEW | who removed it everywhere, its boundary's owner, or tenant admin |
| `memory.admin.embeddings.status` | rest | `GET /api/v1/harness/admin/memory/embeddings` | NEW over `memoryEmbeddingStatus` | NEW | tenant admin (the service checks nothing: the host must) |
| `memory.admin.export` | rest | `GET /api/v1/harness/admin/memory/export` | NEW over `exportMemories` | NEW | tenant admin |
| `memory.admin.tag` | rest | `POST /api/v1/harness/admin/memory/tags` | NEW over `tagSessionMemories` | NEW | tenant admin (the service checks nothing: the host must) |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `memory.facts.add` | `kind` *req* (one the session's type allows); `statement` *req*; `timeline_id` = the active one | `{ memory: Fact }`, `201` | `memory_kind_not_allowed`, `memory_label_invalid`, `nothing_to_remember_from` (the branch has no turn to attach it to), `invalid_input` | a person's fact: `origin: manual`, `source_turn_id` the timeline's head, a tombstone of its statement cleared. Embedding and resolution follow. Not idempotent (use `memory.facts.import` for that) |
| `memory.facts.list` | `include_superseded` boolean = false; `tags` list; `tags_mode` (`any`, `all`) = `any` (REST: repeated `tags`) | `{ items: Fact[], next_cursor: null }`, oldest first | `invalid_input` | `tags` keeps facts with any or all; a listed history goes with the fact that stands |
| `memory.facts.get` | none | `{ memory: Fact }` | `memory_not_found` | the fact's session decides visibility (view) |
| `memory.facts.edit` | `statement`, `kind`, `tags` (the whole list; `[]` takes every tag off); at least one | `{ memory: Fact (the one that stands now), replaced: id }` | `nothing_to_edit`, `memory_superseded` (`details.current_memory_id`), `memory_not_found`, `memory_kind_not_allowed`, `memory_label_invalid` | an edit writes a new fact in the old one's place (`origin: edited`) and supersedes the old one; only a fact nobody superseded can be edited |
| `memory.facts.remove` | `with_history` boolean = false (also the chain of facts this one replaced); `everywhere` boolean = false (every member of its cluster in its sharing boundary, each with its history, and a tombstone so extraction does not keep it again) | `{ removed: boolean, removed_ids: [..], reinstated_ids: [..] }` | `memory_not_found`, `not_resolved`, `memory_not_shared`, `memory_busy`, `memory_remove_forbidden` | `everywhere` is refused `not_resolved` before the embedder resolved the fact and `memory_not_shared` for a fact of a `session`-visibility type. Preview with `memory.facts.members` first |
| `memory.facts.history` | none | `{ fact: Fact, cluster: { id, members: Fact[], sessions } or null, history: Fact[] }`; `history` is the line of versions, oldest first | `memory_not_found`, `memory_search_forbidden` | read under the **search's** rules: the fact is shown only where a search would find it (type visibility, scope), and so is every other fact named. The service takes `owner_id` (the person the read is for) and `scope`: the host sets `owner_id` to the caller and the scope to open |
| `memory.facts.members` | none | `{ items: Fact[], hidden: number }`; the fact first | `memory_not_found`, `not_resolved`, `memory_not_shared` | what `memory.facts.remove` with `everywhere` would take now; `hidden` counts those in sessions the caller may not view (not listed, not theirs to remove) |
| `memory.facts.import` | `timeline_id`; `items` *req*, 1 to 500 of `{ external_key (1 to 200 chars) *req*, kind *req*, statement *req*, tags, created_at, superseded_by_key }` | `{ items: [{ external_key, memory: Fact, created: boolean }] }`, `201` | `memory_kind_not_allowed`, `memory_label_invalid`, `nothing_to_remember_from`, `invalid_input` | idempotent on `external_key` in the session. The service's output is a list of `[key, fact, made]` tuples: the wire is an object |
| `memory.labels.list` | none | `{ items: MemoryLabel[] }`, by name; each with `usage` (the standing facts that carry it) | none | the registry of the tenant, the seeded system labels (`fact`, `preference`, `decision`, `procedure`) included |
| `memory.labels.create` | `name` *req* (normalised: lower case, at most 64 characters, letters, digits and `. _ : / -`, not `repo:`); `purpose` (`category`, `tag`) = `tag`; `description` at most 300 characters | `{ label: MemoryLabel }`, `201` | `memory_admin_forbidden`, `memory_label_exists`, `memory_label_invalid` | origin `user`; a `category` may be a fact's kind |
| `memory.labels.update` | `name`, `purpose`, `description`; at least one | `{ label: MemoryLabel, rewritten: number }` | `memory_admin_forbidden`, `memory_label_not_found`, `memory_label_exists`, `memory_label_system`, `memory_label_in_use`, `memory_label_invalid` | a system label's description only; a rename rewrites the kind and tags of the facts that carry it (`rewritten`); a category made a tag while facts use it as their kind is `memory_label_in_use` |
| `memory.labels.delete` | `reassign_to` (another label's name); `strip` boolean = false | `{ removed: boolean, rewritten: number }` | `memory_admin_forbidden`, `memory_label_not_found`, `memory_label_system`, `memory_label_in_use` (`details.facts`, `details.as_kind`), `memory_label_invalid` | while facts carry it: `reassign_to` gives them the other label, `strip` takes it off their tags (a fact that has it as its kind needs `reassign_to`); never a system label |
| `memory.admin.tombstones.list` | `agent_ref`; `visibility` (`owner`, `tenant`); `team_ref`; `cursor`; `limit` 1 to 500 = 100 | `{ items: Tombstone[], next_cursor }` | `memory_admin_forbidden`, `bad_cursor`, `invalid_input` | a tombstone makes extraction drop a statement removed everywhere |
| `memory.admin.tombstones.lift` | none | `{ tombstone: Tombstone, lifted: boolean }` | `tombstone_not_found`, `tombstone_lift_forbidden` | extraction may keep the statement again; nothing removed comes back. The service takes an `admin` flag ("the host vouches"): the host computes it with `canAdminTenant` and **never reads it from params** |
| `memory.admin.embeddings.status` | `max_attempts` integer = the embedding's own | `{ pending, given_up, by_model (map model to count), kinds: { memory_fact, edge, turn_summary, file_unit: { pending, given_up, embedded, by_model } } }` | `memory_admin_forbidden` | the embedder's queue and what is embedded, by the model that made each vector. Reads the host's tenant |
| `memory.admin.export` | `session_id`; `agent_ref`; `with_history` boolean = false; `cursor`; `limit` 1 to 1000 = 200 | `{ items: [{ memory: Fact, history: [fact ids, newest first] }], next_cursor }`, oldest first | `memory_admin_forbidden`, `bad_cursor`, `invalid_input` | every fact of the tenant, superseded ones too; never a vector |
| `memory.admin.tag` | `tags` *req*: a map from session id to the list of tags each of its facts gains (at most 500 sessions; a fact holds at most 12 tags of at most 64 characters) | `{ sessions, memories }` | `invalid_input`, `memory_admin_forbidden` | adds tags the facts lack; the host commits (the service does not) |

**Gaps (memory).** Every method but `memory.facts.add` is NEW as a host method. `tombstones.lift`, `embeddings.status`, `export` and `tag` take `tenant` from the host and, except `lift`, have no `caller` check in the service: the host method is where the **tenant admin** rule is enforced (`canAdminTenant`, which needs the access seam, today read only inside the services). `memory.watch` is NEW ([4.14](#414-subscriptions-websocket)).

### 4.8 Models and cost

The catalogue is deployment-wide data, not a tenant's: any caller may read it. The host has no method for it; its `models` registry (`kernel.root.get("models")`) holds one `IModelCatalogueEntry` per offering (`providerModel`, `lab`, `labModel`, `pricing`, `discount`, `key`, `capabilities`), which the doctor already reads.

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `models.list` | rest | `GET /api/v1/harness/models` | NEW over the `models` registry | NEW | any caller |
| `models.get` | rest | `GET /api/v1/harness/models/{address}` | NEW over `resolveAddress` | NEW | any caller |
| `usage.report` | rest | `GET /api/v1/harness/usage` | NEW over `usageReport` | NEW | view (over the sessions the caller may view) |
| `tokens.count` | rest | `POST /api/v1/harness/tokens/count` | NEW | NEW | any caller |
| `usage.active` | rest | `GET /api/v1/harness/usage/active` | NEW over `countActiveTurns` | NEW | view |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `models.list` | `provider_id` string | `{ items: ModelOffering[], next_cursor: null }` | none | every enabled offering that resolves, with its capabilities and its price (the lab model's list price with the offering's own laid over it, `mergePricing`; `pricing` absent means unpriced, which the doctor lists as `models.unpriced`). The provider's `connection` and `credential_ref` are never sent |
| `models.get` | none (`address` is the path, URL-encoded: it holds a colon) | **ModelOffering** | `malformed_address`, `unknown_provider`, `provider_disabled`, `unknown_model`, `model_disabled`, `unknown_lab_model`, `unresolvable_settings` | a model past its `expires_on` still resolves, flagged `deprecated`. The first six are codes of `core/models/Lookup.ts` that are **not** in `AiErrorCode`: add them to the shared home (statuses: 422, 404, 409, 404, 409, 422). Address resolution splits on the first colon only (`qwen3.5:4b`, `eu.amazon.nova-2-lite-v1:0`) |
| `usage.report` | `owner_id`, `agent_ref`, `session_type`, `trigger`, `source`, `labels` (REST: repeated `label=key:value`); `group_by` (`none`, `owner`, `agent`, `type`, `trigger`, `source`, `label`, `aspect`, `operation`) = `none`; `label_key` (with `group_by=label`, and only then); `started_from` (inclusive), `started_to` (exclusive), ISO | `{ rows: UsageRow[] }`, largest cost first; one row for the total when ungrouped (none when nothing was used) | `invalid_input` | a turn counts in the window it started in. Cost counts **priced turns only**: a turn that ended with no price is in `unpriced_turns`, not `$0`. A caller who may view no session gets no rows |
| `tokens.count` | `texts` (1 to 100 texts, each at most 500000 characters) | `{ method: "estimate", counts: number[] }` in the order of `texts` | `invalid_input` | an estimate, never exact; no model is called |
| `usage.active` | the same scope as `usage.report` | `{ by_state: { <TurnState>: n }, total }` | | the turns not ended (`pending`, `running`, `awaiting_*`) over the visible sessions: what a cap on active runs reads |

**Cost per session and per turn.** A session's total is `sessions.usage`; a turn's is on its `Turn` view (`input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_write_tokens`, `cost_usd`, `unpriced_messages`). A turn's `cost_usd` is `null` when any message of it is unpriced. **Gap:** per-message usage and its items (`SessionMessageUsage`, `SessionUsageItem`: `purpose`, `step`, `model`, `provider`, `latency_ms`, `priced`, and per item `kind`, `quantity`, `unit`, `price_id`, `cost_usd`) are written by the journal but the repository interface reads only sums (`totalsOfTurns`): a cost breakdown by model call needs a new read.

**Gaps (models and cost).** `models.list`, `models.get` have no host method: the host needs `models(provider_id?)` and `model(address)`, built from the registry entries (the registry catalogue in `plugin-providers/src/Resolve.ts` is not exported). `usageReport`, `countActiveTurns` and `getSessionUsage` have no host method.

### 4.9 Configuration

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `config.describe` | rest | `GET /api/v1/harness/config/describe` | `describe()` | EXISTS | any caller (`seams` for a tenant admin) |
| `config.explain` | rest | `POST /api/v1/harness/config/explain` (safe) | `explain(key, scope)` | EXISTS | any caller |
| `config.doctor` | rest | `GET /api/v1/harness/config/doctor` | `doctor()` | EXISTS | tenant admin |
| `embedding.get` | rest | `GET /api/v1/harness/config/embedding` | NEW over `embeddingState()` | NEW | tenant admin (`config:admin`) |
| `embedding.set` | rest | `PUT /api/v1/harness/config/embedding` | NEW over `setEmbedding()` and the host-owned choice file | NEW | tenant admin (`config:admin`) |
| `config.keys` | rest | `GET /api/v1/harness/config/keys` | NEW over `settingKeys()` | NEW | any caller |
| `session_types.list` | rest | `GET /api/v1/harness/session_types` | NEW over `listSessionTypes` | NEW | any caller |
| `session_types.get` | rest | `GET /api/v1/harness/session_types/{code}` | NEW over `getSessionType` | NEW | any caller |
| `session_types.settings.get` | rest | `GET /api/v1/harness/session_types/{code}/settings` | NEW over `getSessionTypeSettings` | NEW | any caller |
| `session_types.settings.versions` | rest | `GET /api/v1/harness/session_types/{code}/settings/versions` | NEW over `listSessionTypeSettingsVersions` | NEW | any caller |
| `session_types.settings.restore` | rest | `PUT /api/v1/harness/session_types/{code}/settings/restore` | NEW over `restoreSessionTypeSettings` | NEW | operator (as `session_types.settings.update`) |
| `session_types.settings.diff` | rest | `GET /api/v1/harness/session_types/{code}/settings/diff` | NEW over `diffSessionTypeSettings` | NEW | any caller |
| `session_types.settings.update` | rest | `PUT /api/v1/harness/session_types/{code}/settings` | NEW over `updateSessionTypeSettings` | NEW | tenant admin (the service checks nothing) |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `config.describe` | none | `IHostDescription`: `storage`, `concurrent_units`, `embedding` (a model or `none`), `tenant`, `files` (a store kind or `none`), `extractors` (`default`, `custom`, `empty` or `none`), `seams` (map seam to the plugin row id or `default`), `loops` (list of running loops) | none | `worker` is not sent. This is the same object `meta.info` embeds |
| `config.explain` | `key` *req* (a dotted setting path in either spelling, or a host key: `embedding`, `tenant`, `storage`, `worker`); `session_type` = `chat` (whose latest stored settings are the `type` layer); `session_id` (a session the caller may view: its own settings are the `session` layer and its type the `type` layer); `call` object (what one call asks for: the keys under `agent.` and a `files` group; E1) | `Explained`: `{ key, value, layer (`code`, `file`, `type`, `session`, `call`, `unset`), origin, offered: [{ layer, origin, value, applied }] }`; `value` is absent when `layer` is `unset` | `unknown_setting` (`details.matches`: the closest keys) | why a setting has its value, and what every layer offered, lowest first. A wider `files.*` value is listed and not applied. Not shown: the agent definition's own values and the models files'. The host throws a plain `UnknownSettingError`: it must become the coded error |
| `config.doctor` | none | `IHostReport`: `seams` (list of `key`, `provider`, `required`), `missing`, `embedding` (`mode` `none` or `model`, `model`, `dimensions`, `judge`), `storage` (`kind`, `concurrent_units`), `files` (`kind`, `limits`, `ingest` (`extractors`, `by_state`, `failures`), `collector_every_seconds`), `models` (`count`, `unpriced`), `prompts` (list of `id`, `source` (`config`, `builtin`), `origin`, `setting_in`), `warnings` | none | a read: no network, no write. It names plugin rows, prompt origins and the tenant's files by ingest state, hence tenant admin |
| `embedding.get` | none | `model` (`none` or `<provider>:<model>`), `dimensions`, `chosen`, `max_dimensions`, `change` (`state`, `reason`), `progress` (`pending`, `given_up`, `embedded`, `total`; null for `none`) | none | the one embedding model of the host; `chosen` is true once a person set it |
| `embedding.set` | `model` *req* (`none` or an address of the embeddings catalogue), `dimensions` (probed when absent), `confirm` (default false) | `status` (`unchanged`, `needs_confirm`, `applied`), `queued`, `embedding` (the `embedding.get` object) | `invalid_input`, `unknown_embedding_model`, `embedding_dimensions_too_large`, `embedding_probe_failed` | a change to a model without `confirm` stores nothing; confirmed, it keeps the choice, switches the seam and requeues every owner (docs/MEMORY.md) |
| `config.keys` | none | `{ keys: [dotted setting paths of SessionConfig], host_keys: [..] }` | none | read from `SessionConfigSchema`, so a new setting is a key at once |
| `session_types.list` | `active_only` boolean = false | `{ items: SessionType[] }` | none | types are configuration, shared by every tenant (`owner_tenant` is not sent) |
| `session_types.get` | none | `{ session_type: SessionType }` | `session_type_not_found` | |
| `session_types.settings.get` | `version` integer = the latest | `{ settings: TypeSettings or null }` | `session_type_not_found`, `settings_version_not_found` | `null` while the type has none: a valid state. This is layer 3 of `docs/CONFIGURATION.md` |
| `session_types.settings.versions` | none | `{ items: TypeSettings[] }`, newest first | `session_type_not_found` | every change is a new version |
| `session_types.settings.update` | `config` (sparse `SessionConfig`, E1); `runtime` (`{ graph, harness }`); `replace` boolean = false (the new version is exactly this; otherwise it is merged over the latest); `expected_version` integer (0 for none; a stale one is refused) | `{ settings: TypeSettings, changed: boolean }` | `settings_version_conflict`, `session_type_not_found`, `session_graph_fixed`, `session_graph_required`, `unknown_session_graph`, `unknown_harness`, `graph_setting_not_allowed`, `invalid_input` | a layer cannot clear a value by naming it (`null` means left out; use `replace`). No new version is written when nothing changed. **Who may write is the server's decision** (`SessionTypes.ts`: "the controller's to decide"): a type is shared by every tenant, so this needs a role above tenant admin (open point 14) |
| `session_types.settings.restore` | `code`; `version` integer *req*; `expected_version` integer (0 for none; a stale one is refused) | `{ settings: TypeSettings, changed: boolean }` | `settings_version_conflict`, `settings_version_not_found`, `session_type_not_found`, `type_settings_forbidden`, `session_graph_fixed`, `session_graph_required`, `unknown_session_graph`, `unknown_harness`, `graph_setting_not_allowed`, `invalid_input` | a new version with that version's config and `runtime`, written by the update path: every guard of `session_types.settings.update` runs again. The `config_change` hook carries `restored_from`. Restoring what is already the latest changes nothing |
| `session_types.settings.diff` | `code`; `from` integer = `to` minus one (0 is the empty layer); `to` integer = the latest | `VersionDiff` (as `versions.diff`; the paths are dotted setting keys, plus `runtime.*`) | `session_type_not_found`, `settings_version_not_found`, `invalid_input` | what changed between two versions of a type's settings, either direction |

Settings by layer: layer 3 (the session type's, in the database) and layer 4 (a session's own, `sessions.settings.update`; docs/CONFIGURATION.md) are writable through the protocol. Layers 1 and 2 (code defaults, the deployment's files) are read-only and visible through `config.explain`; layer 5 is the `settings` of one turn. Creating, retiring and deleting session types (`createSessionType`, `updateSessionType`, `deleteSessionType`) are not in v1.

**Gaps (configuration).** `config.keys` needs a one-line host method over `settingKeys()`; `explain` must raise a coded error. The six session type and settings services need host wrappers and an access rule.

### 4.10 Traces

A turn's trace is the full event log of the turn in a trace store outside the database (`ITraceStore`); the database holds one `SessionTurnTrace` row per span. With no trace store configured (the host option `trace`) there is none to read (`trace_not_configured`).

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `traces.turn.get` | rest | `GET /api/v1/harness/sessions/{session_id}/turns/{turn_id}/trace` | NEW over `getTurnTrace` | NEW | view |
| `traces.turn.read` | rest | `GET /api/v1/harness/sessions/{session_id}/turns/{turn_id}/trace/lines` | NEW over `streamTurnTrace` | NEW | view |
| `traces.session.build` | rest | `GET /api/v1/harness/sessions/{session_id}/trace` | NEW over `buildSessionTrace` | NEW | view |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `traces.turn.get` | none | `{ turn_id, spans: [{ id, attempt, format, event_count, size_bytes, started_at, ended_at, complete }] }` | `turn_not_found`, `trace_not_configured` | `complete` is whether the writing process closed the span; one still open after its turn ended was killed: what it flushed is there, the last `flushSeconds` are not. The span's `blob_ref` and part keys (store paths) are not sent |
| `traces.turn.read` | `attempt` integer = every span; `include_deltas` boolean = true | `200 application/x-ndjson`: one trace line `{ v, c, e }` per line, in `seq` order | `turn_not_found`, `trace_not_configured` | a streamed REST response (a lifetime of one request), not a subscription; for a turn that is still running use `turns.follow`, which reads the same lines and then the live ones. Lines are those of E2; a `trace.dropped` marker (`{ kind, seq, count }`) says the writer dropped lines past its bound |
| `traces.session.build` | none | `{ session_id, nodes: TraceNode[], sessions: [{ id, parent_session_id, agent_ref, session_type }], problems: [..] }` | `session_not_found`, `trace_not_configured` | the explanation of a session from stored data alone: turns, model requests and responses, tool calls and results, approvals (the loop's, and those sub-agents raised at the origin), sub-agent sessions and jobs, each step naming its parent and the plugin (row, bundle hash, version) that served it. `problems` is empty for a sound trace. `data` of a node is an open map with the builder's own keys (camelCase: `agentRef`, `askId`) |

**Gaps (traces).** The three have no host method; the host also needs the provenance archive (`TraceArchive.read`, the builder's `provenanceOf`). **`buildSessionTrace` does not check that the caller may view the root session**: it reads `uow.sessions.get` and writes `owner_id`, `agent_ref` and `session_type` into the first node before any turn is read, so any caller who knows the id of a session with no turn gets those three fields (a session with turns fails on its first turn's access check, by accident). It also throws a plain `Error("no session ...")`. The host method must `loadSession(view)` first (open point 5).

### 4.11 Jobs

A job is a background tool call (`SessionJob`); a job that runs a sub-agent has a `child_session_id`. Jobs are not cancelled when their turn ends.

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `jobs.list` | rest | `GET /api/v1/harness/sessions/{session_id}/jobs` | NEW over `listJobs` | NEW | view |
| `jobs.get` | rest | `GET /api/v1/harness/jobs/{job_id}` | NEW over `getJob` | NEW | view (of the job's session) |
| `jobs.cancel` | rest | `POST /api/v1/harness/jobs/{job_id}/cancel` | NEW over `cancelJob` | NEW | run |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `jobs.list` | `states` list of `running`, `succeeded`, `failed`, `canceled`, `lost` (REST: repeated); `limit` = 200 | `{ items: Job[], next_cursor: null }`, newest first | `session_not_found` | |
| `jobs.get` | none | **Job** | `job_not_found` | |
| `jobs.cancel` | none | `{ job: Job, canceled: boolean }` | `job_not_found`, `session_forbidden` | `canceled: false` when it had ended already. A job running in this process is aborted and its host writes the end and delivers it; one running in another process is closed `canceled` in the store, **the work there is not signalled**, and its result is delivered by the next `recoverLostJobs` sweep. The service does not commit: the host must |

**Gaps (jobs).** The three have no host method. `jobs.watch` is NEW ([4.14](#414-subscriptions-websocket)).

### 4.11a Timers

A timer is a stored schedule that wakes a session with the variables of an `agent_wake` ([TIMERS.md](../TIMERS.md)): `session_id`, `template`, the exact `tools` and `access`. Creating it is the approval; the woken turn never asks.

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `timers.create` | rest | `POST /api/v1/harness/sessions/{session_id}/timers` | NEW over `createTimer` | NEW | run |
| `timers.list` | rest | `GET /api/v1/harness/sessions/{session_id}/timers` | NEW over `listTimers` | NEW | view |
| `timers.get` | rest | `GET /api/v1/harness/timers/{timer_id}` | NEW over `getTimer` | NEW | view (of the timer's session) |
| `timers.pause` | rest | `POST /api/v1/harness/timers/{timer_id}/pause` | NEW over `pauseTimer` | NEW | run |
| `timers.resume` | rest | `POST /api/v1/harness/timers/{timer_id}/resume` | NEW over `resumeTimer` | NEW | run |
| `timers.cancel` | rest | `POST /api/v1/harness/timers/{timer_id}/cancel` | NEW over `cancelTimer` | NEW | run |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `timers.create` | `name`, `schedule`, `template`, `tools`, `access` | `{ timer: Timer, approval: { tools, access } }` | `session_not_found`, `session_forbidden`, `invalid_input`, `limit_reached` | `schedule` is `{ kind: "at", at }`, `{ kind: "every", every_seconds, starts_at? }` (60 or more) or `{ kind: "cron", expression, timezone? }`. `limit_reached`: 20 timers that are active or paused per session. |
| `timers.list` | `state` of `active`, `paused`, `done`, `canceled`, `failed` (optional) | `{ items: Timer[] }`, oldest first | `session_not_found` | |
| `timers.get` | none | **Timer** | `timer_not_found`, `session_not_found` | |
| `timers.pause` | none | **Timer** | `timer_not_found`, `session_not_found`, `session_forbidden` | A timer that is not active is answered unchanged. |
| `timers.resume` | none | **Timer** | `timer_not_found`, `session_not_found`, `session_forbidden` | The next time is computed from now. |
| `timers.cancel` | none | **Timer** | `timer_not_found`, `session_not_found`, `session_forbidden` | A timer that has ended is answered unchanged. |

### 4.12 Admin

Operator actions on the host as a whole. Both are host-wide today (neither takes a tenant), so they need an operator role, not only a tenant admin.

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `admin.files.collect` | rest | `POST /api/v1/harness/admin/files/collect` | `collectFiles` | EXISTS | operator |
| `admin.drain` | rest | `POST /api/v1/harness/admin/drain` | `drain` | EXISTS | operator |
| `host.drain` | rest | `POST /api/v1/harness/host/drain` | `hostDrain` | EXISTS | operator |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `admin.files.collect` | `limit` integer = 100 (blobs a pass takes) | `{ examined, released, kept, rows_purged, failed: number }` | `files_not_configured` | deletes the blobs no live file references, once, now: what the `files` loop does at each tick (every 600 s). The host result is `null` with no file store, and its `failed` holds `{ tenant, storeKey, error: unknown }` (an in-process `Error`): the wire carries the count only. Safe to run twice and from two processes. Host-wide: `unreferenced(limit)` takes no tenant |
| `admin.drain` | none | `null` when the host has neither an embedding nor extractors, else `{ claimed, embedded, failed, given_up, calls, vectors, skipped, resolved, unresolved, judged, superseded, tombstoned, scan_cut, by_kind (map of `memory_fact`, `edge`, `turn_summary`, `file_unit` to `{ claimed, embedded, failed, given_up }`), passes, extraction: { claimed, ready, failed, unsupported, retried, left, units, passes } or null }` | none | extracts attached documents, then embeds what the journal and the extractions queued, once, now: what the `embedding` loop does every 30 s |
| `host.drain` | `timeout_seconds` integer = 30, `cancel_after_timeout` boolean = true, `restart` boolean = false, `pending_swap` string (optional) | `{ draining, turns_ended, turns_waiting, turns_cancelled, delegates_cancelled, jobs_cancelled, turns_running, timed_out, restarting, errors }` | none | gets the host ready to stop (docs/SELF_EDIT.md): refuses new turns (`shutting_down`), waits for running turns to end or wait, cancels the rest after the timeout with the delegates and jobs; with `restart` it publishes `host.restarting` first. Idempotent: a second call answers with the first outcome. Not `admin.drain` (the embedder) |

**Gaps (admin).** None in the host; both need the operator role in the token's scope.

### 4.13 Left out of the catalogue on purpose

| Service or host method | Why it is not a method |
|---|---|
| `host.generate`, `generate`, `regenerate`, `editAndRegenerate` (as they are) | they hold the request, and the unit of work, for the whole turn, and return an in-process `AiAgentResponse`. Their start-then-follow forms are `turns.start`, `sessions.regenerate`, `sessions.edit_and_regenerate` |
| `executeTurn`, `executeNextTurn`, `drainQueue`, `recoverStaleTurns`, `expireApprovals`, `expireWaitingTurns`, `expireQueuedRequests`, `recoverLostJobs` | workers and sweeps: the server runs them (the host loops `turns`, `recovery`) |
| `resolveTurn` | `turns.answer` covers it (`answerTurn` calls it for an `awaiting_input` turn). Expiries are the sweep's, not a person's |
| `createSessionType`, `updateSessionType`, `deleteSessionType`, `seedSessionTypes`, `assignSessionTeams` | deployment administration, not v1 |
| `requeueEmbeddings`, `requeueMemories`, `embedJobs`, `drainEmbeddings` | `admin.drain` covers the operator's need |
| `addSessionMemory`'s tombstone-on-write, `lookUpSessionMemory`, `readSessionMemory`'s `memoryReadWire` | model-tool shapes; `memory.search` and `memory.facts.history` are the people's |
| `host.kernel`, `host.env`, `host.withEnv`, `host.client`, `host.embedding()`, `host.start()`, `host.dispose()`, `host.agentRefFor()` | the host's assembly, not an operation (the server owns `start` and `dispose`) |

**A route of the server that is not a method.** `POST /api/v1/harness/shutdown` (`SHUTDOWN_PATH`; scope `admin:operator`) stops the server gracefully: it answers `202 { "stopping": true }`, then refuses new requests (`shutting_down`), lets the requests in flight finish and disposes the host. It has no method name, no WebSocket form and no SDK function (the desktop shell and an operator call it); it is in `openapi.json` as the operation `server_shutdown`. The method count stays 80.
### 4.14 Subscriptions (WebSocket)

A subscription is a request frame whose method has transport `ws`; its response is `{ sub, cursor }` and notifications follow ([2.2.2](#222-the-four-message-kinds)). `after` resumes: it is the `cursor` of the last notification the client processed. Every subscription is ended by `unsubscribe`, by the socket closing, by `closed` from the server, and by access lost.

| Method | Params | Event payload (`event`) | Cursor, replay | Access | Host | Status |
|---|---|---|---|---|---|---|
| `turns.follow` | `session_id`, `turn_id`, `after`, `include_deltas` | a **FeedLine** `{ v, c, e }` (below) | `seq` as a string; exact replay from the feed and the trace | view | NEW over `followTurn` | NEW |
| `sessions.watch` | `session_id` (one session's changes) or none (every session the caller may view); `after` | `{ change: "created" \| "updated" \| "deleted", session: Session }` (`deleted` carries `{ id }` only), or `{ change: "turn_changes", session_id, turn_id, files }` once the end-of-turn snapshot is taken (`files` is how many files the turn changed; refresh `sessions.turn_changes.list`) | `updated_at` of the session with its id, as the list's own cursor; replay is possible for `created` and `updated` (a session list newest first has no "newer than"), not for `deleted` | view | NEW (no source) | NEW |
| `approvals.watch` | `session_id` (asks raised at or below it) or none (every viewable session); `after` | `{ change: "raised" \| "settled", approval: PendingApproval }` for stored asks; `{ change: "raised", turn: { session_id, turn_id, kind, ask_id, tool, input, title, deadline } }` and `{ change: "settled", turn_id, ask_id }` for a turn's own asks | none; on subscribe the server sends the current waiting items first (`result.replayed: true`) | view | NEW (stored asks and the feed's `tool.approval_requested`) | NEW |
| `jobs.watch` | `session_id`; `after` | `{ change: "started" \| "settled", job: Job }` | none; the current running jobs first | view | NEW (jobs table) | NEW |
| `ui.watch` | `after` | `{ revision? }` (event `ui_changed`) | none | any caller | NEW (the `ui` registry's `registry/changed`) | NEW |
| `memory.watch` | `session_id` or none (a tenant admin: every session of the tenant); `after` | `{ id, session_id, action (`extracted`, `added`, `edited`, `removed`), memory_ids, at, source_turn_id?, old_statement?, new_statement?, by? }` (a `MemoryChangedEvent`) | `at` with `id` | view (or tenant admin) | NEW (the `session_memory_changes` rows have `published_at` and no reader) | NEW |
| `presence.watch` | `session_id` | `{ kind: "snapshot" \| "changed", viewers: PresenceViewer[] }`: the viewers now, then the whole list after each change | none: a reconnect gets a new snapshot (the cursor is a local counter) | view | NEW | NEW |
| `host.events` | none | `{ kind: "ran" \| "failed", loop (`embedding`, `files`, `recovery`, `turns`), result?, error? }` (`HostEvent`) | none | operator | `onEvent` | EXISTS |
| `events.subscribe` | `types` (topic patterns: words, `*` for one word, `**` as the last word); `after` | the event envelope `{ seq, id, type, source, subject, time, data }` (ids and small state only), or a gap marker `{ kind: "gap", floor, head }` | `seq` as a string; replay from `after`, a gap first when it is older than the log keeps; without `after` live only, and the result cursor is the head | events:read (each event of a session only when the caller may view it) | NEW over the event bus (`events`) | NEW |

**Where the sources stand.** Only the turn feed has a source that replays. `sessions.watch`, `approvals.watch`, `jobs.watch` and `memory.watch` have none: the host has no event bus for domain changes (`host.onEvent` carries only the ticks of its own loops). The least that works is a server-side poll of the stores with the cursors above, until a host event source exists (gap **G9**). The turn feed's `session.state_changed` and `request.queued` events say when a session changes state *during a turn*, and nothing says it otherwise.

`host.events` is not tenant-scoped: `result` is the loop's return value (the embedding drain's counters, the recovery sweep's) for the whole host, and `error` is an in-process `Error` (sent as `{ message }`, never a stack). It is an operator's subscription.

#### The turn feed: a FeedLine

```json
{ "v": 1, "c": "commit", "e": { "id": "<turnId>:<seq>", "kind": "tool.result", "seq": 19, "at": "...", "turnId": "...", "agentId": "...", "conversationId": null, "caller": { }, "messageId": null, "call": { } } }
```

`v` is 1. `c` is the line class: `commit` (awaited by the journal before observers see it), `observe` (best effort), `session` (the session layer's events), `marker` (the feed's own). `e` is the event; its envelope is `id` (`<turnId>:<seq>`), `kind`, `seq` (from 1, rising by one across the loop **and** the session layer), `at`, `agentId`, `conversationId`, `caller`, `turnId`, `messageId`, and, on a session event, `sessionId`. The rest of `e` is the kind's own payload (E2: field names as written below). A client reads a feed line and a stored trace line the same way. A client that does not know a `kind` ignores it.

**Markers** (`c: "marker"`)

| `kind` | Payload | Meaning |
|---|---|---|
| `feed.gap` | `after`, `through` | the events with `seq` in `(after, through]` are in neither the feed nor the trace; never skipped silently |
| `feed.end` | `state`, `seq` | the turn ended (or stopped waiting) in `state`; `seq` is the last one; the subscription closes |
| `trace.dropped` | `seq`, `count` | in a stored trace only: the writer dropped `count` lines up to `seq` |

**Loop events** (`AiAgentEventKind`, 45 kinds, `agent/src/events/Kinds.ts`; `c` is the class shown). `step` is an integer; `node` a graph node's name.

| Group | `kind` (class) and payload |
|---|---|
| Turn | `request.received` (commit): `agent`, `modelId`, `budget`, `enabled`, `userMessageId`, `previousId`, `metadata`, `routing`, `routingModel`, `autoApprove`, `permissions`, `withheld`. `request.refused` (observe, `seq` 1, the only event of a refused request): `error`, `stage`, `modelId`, `requestedTools`, `previousId`, `metadata`. `turn.started` (commit): `step`. `turn.ended` (observe): `state`, `spend`, `answerMessageId`, `exhaustedBy`, `reason`, `error`, `cause`. `turn.suspended` (commit): `node`, `step`, `waiting`, `deadline`, `spend`. `turn.resumed` (commit): `node`, `step`, `waitedMs`, `resolved` |
| Context | `context.building` (observe): `step`. `context.built` (commit): `step`, `messages`, `tools`, `unavailable` |
| Model | `model.requested` (commit): `step`, `purpose`, `node`, `address`, `providerId`, `wireId`, `messageId`, `context`. `model.delta` (observe): `messageId`, `delta`. `model.generated` (commit): `step`, `purpose`, `node`, `generation`, `address`. `model.retrying` (observe): `step`, `purpose`, `node`, `attempt`, `delayS`, `error`, `reason`, `maxOutputTokens`, `reasoning`, `shrunk`. `model.failed` (observe): `step`, `purpose`, `node`, `error`. `model.cache_miss_suspected` (observe): `step`, `node`, `model`, `inputTokens`, `cacheWriteTokens`. `skill.tools_checked` (observe): `skill`, `loaded`, `unavailable` (`[{ name, why }]`, `why` is `denied`, `disabled`, `missing` or `deferred_refused`). `message.appended` (commit): `message`, `index`, `producedBy` |
| Tools | `tool.calls_requested` (commit): `step`, `calls`. `tool.approval_requested` (commit): `call`, `access`, `askId`, `accessReason`. `tool.approval_accepted` (commit): `call`, `decidedBy`, `automatic`. `tool.approval_denied` (commit): `call`, `decidedBy`, `reason`. `tool.started` (commit): `call`. `tool.repair_requested` (commit): `calls`, `attempt`, `requestMessageId`. `tool.repaired` (commit): `call`, `repaired`, `hidden`. `tool.result` (commit): `call`, `why`. `tool.redacted` (observe): `call`, `findings`. `tool.mock_applied` (observe): `call`, `mock`, `sequence` |
| Asks | `ask.requested` (commit): `ask`, `call`, `deadline`. `ask.answered` (commit) and `ask.declined` (commit): `ask`, `call`, `answer`. `ask.expired` (commit): `ask`, `call`, `seconds`. `permission.requested` (commit): `ask`, `call`, `deadline`. `permission.approved` (commit): `ask`, `call`, `decidedBy`, `duration`. `permission.denied` (commit): `ask`, `call`, `decidedBy`, `reason` |
| Graph | `graph.entered` (observe): `node`, `step`, `enteredBy`. `graph.exited` (observe): `node`, `step`, `outcome`, `elapsedMs`. `graph.routed` (observe): `step`, `fromNode`, `edge`, `label`, `toNode`, `ends`, `condition`, `by`. `graph.budget_checked` (observe): `step`, `remaining`, `spent` |
| Operations | `operation.started` (observe): `node`, `runId`, `operation`, `trigger`. `operation.completed` (commit), `operation.failed` (commit) and `operation.skipped` (commit): `node`, `run`, `attempts`, `error`, `required`; one event per run of an operation, carrying the run record (`sessions.operations.get`) and one attempt per executor tried. The title, the memories, a summary and the permission decision are written from it |
| Control and jobs | `control.accepted` (commit): `commandId`, `command`, `by`, `ref`. `control.applied` (commit): `commandId`, `command`, `atBoundary`, `by`, `ref`. `control.rejected` (observe): `command`, `reason`, `ref`. `job.started` (observe) and `job.settled` (observe): `jobId`, `tool`, `callId`, `state` |

**Session events** (`SessionEventKind`, 13 kinds, `c: "session"`, written from rows the session services already wrote; `sessionId` is in the envelope)

| `kind` | Payload |
|---|---|
| `session.created` | `sessionType`, `ownerId`, `trigger`, `source`, `labels`, `idempotencyKey`, `parentSessionId`, `parentTurnId` (the first turn of a session only) |
| `session.state_changed` | `fromState`, `toState` |
| `request.queued` | `requestId`, `requestKind`, `disposition`, `authorId`, `authorKind`, `position` |
| `request.applied` | `requestId`, `coalescedInto` |
| `request.edit_started` | `requestId`, `holder`, `expiresAt` (not a turn's: no `turnId` or `seq`; `onQueueEvent`) |
| `request.edit_ended` | `requestId`, `outcome` (`committed`, `cancelled` or `expired`) |
| `request.promoted` | `requestId` (a queued message became a steer) |
| `request.updated` | `requestId` (the text of a queued message was replaced in place) |
| `turn.appended` | `depth`, `timelineId`, `parentTurnId`, `state`, `metadata` |
| `turn.claimed` | `worker`, `queuedMs`, `attempt` (2 and on: taken up again after waiting for a person) |
| `turn.prepared` | `sessionType`, `graph`, `harness`, `typeSettingsVersion`, `agentRevision`, `model`, `historyTurns`, `memories`, `settings` |
| `turn.separator` | `separator` (`settings_changed`, `day_gap`, `branched`, `folder_added` or `branch_changed`; one per changed folder besides the first three, on its first run only) |
| `skill.loaded` | `skills` (`[{ name, size }]`, the skills whose body was appended), `unresolved` (skill names a client sent as references that the host could not resolve: a warning, the turn ran), `tools` (none yet); 0 or 1 per turn, on its first run only, after the separators |
| `turn.persisted` | `state`, `inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheWriteTokens`, `steps`, `toolCalls`, `durationMs`, `waitedMs`, `costUsd`, `errorCode`, `errorMessage`, `cause` |

Reading a feed for a UI: `model.delta` for the typing effect (drop it with `include_deltas: false`), `message.appended` for each stored message, `tool.started`, `tool.result` and `tool.approval_requested` for the tool cards, `turn.suspended` and `feed.end` for the state. What a UI must know about the payloads that are large or sensitive is in open point 7.

**Gaps (subscriptions).** The host needs `followTurn` as a method (the plan's "long-standing gap") and an event source for sessions, approvals, jobs and memory (G9).

### 4.15 Counts

Current registry (2026-12-16): **277 methods**: **241 rest**, **14 ws**, **22 rest+ws**, including `projects.orchestrator.ensure`, the automation script catalogue and the nine `speech.*` methods (4.27). The section breakdown below is the earlier catalogue snapshot; the registry/document parity tests check the current method tables.

| Section | Methods | EXISTS | EXTEND | NEW | SERVER | rest | ws | rest+ws |
|---|---|---|---|---|---|---|---|---|
| 4.1 Meta | 3 | 1 | 0 | 0 | 2 | 3 | 0 | 0 |
| 4.2 Sessions | 31 | 0 | 2 | 29 | 0 | 31 | 0 | 0 |
| 4.3 Turns | 18 | 0 | 0 | 18 | 0 | 13 | 1 | 4 |
| 4.4 Approvals | 3 | 0 | 0 | 3 | 0 | 2 | 0 | 1 |
| 4.5 Files | 6 | 5 | 0 | 1 | 0 | 6 | 0 | 0 |
| 4.6 Search and read | 3 | 2 | 1 | 0 | 0 | 3 | 0 | 0 |
| 4.7 Memory facts, labels and admin | 17 | 1 | 0 | 16 | 0 | 17 | 0 | 0 |
| 4.8 Models and cost | 4 | 0 | 0 | 4 | 0 | 4 | 0 | 0 |
| 4.9 Configuration and session types | 11 | 3 | 0 | 8 | 0 | 11 | 0 | 0 |
| 4.10 Traces | 3 | 0 | 0 | 3 | 0 | 3 | 0 | 0 |
| 4.11 Jobs | 3 | 0 | 0 | 3 | 0 | 3 | 0 | 0 |
| 4.12 Admin | 2 | 2 | 0 | 0 | 0 | 2 | 0 | 0 |
| 4.14 Subscriptions (besides `turns.follow`) | 5 | 1 | 0 | 4 | 0 | 0 | 5 | 0 |
| 4.16 Commands and the lists of the menus | 21 | 0 | 0 | 21 | 0 | 21 | 0 | 0 |
| 4.17 Marketplace and skill imports | 7 | 0 | 0 | 7 | 0 | 7 | 0 | 0 |
| 4.18 MCP servers | 5 | 0 | 0 | 5 | 0 | 5 | 0 | 0 |
| 4.19 Workspace folders | 3 | 0 | 0 | 3 | 0 | 3 | 0 | 0 |
| 4.20 Operation prompts | 4 | 0 | 0 | 4 | 0 | 4 | 0 | 0 |
| 4.21 Operations | 1 | 0 | 0 | 1 | 0 | 1 | 0 | 0 |
| 4.22 Model catalogue | 3 | 0 | 0 | 3 | 0 | 3 | 0 | 0 |
| 4.23 Version history | 6 | 0 | 0 | 6 | 0 | 6 | 0 | 0 |
| 4.24 Projects | 16 | 0 | 0 | 16 | 0 | 16 | 0 | 0 |
| 4.25 Issues | 6 | 0 | 0 | 6 | 0 | 6 | 0 | 0 |
| 4.26 UI, plugins and the file tree (`ui.*`, `files.tree`, `files.view`, `files.find`) | 13 | 0 | 0 | 13 | 0 | 12 | 1 | 0 |
| **Total** | **194** | **15** | **3** | **174** | **2** | **182** | **7** | **5** |

Counted on 2026-12-08 in `packages/protocol/src/methods`: `grep -rh '^    method: "' packages/protocol/src/methods | wc -l` gives 189 methods (the 144 of 2026-12-08 plus the 6 of the version history, section 4.23, `skills.put` and the 5 settings-history methods of 4.2 and 4.9, plus the 16 of the projects, section 4.24 (10, then the 3 task folder methods, then the 3 people methods), plus `sessions.project.get`, plus `sessions.delegates` and `sessions.mark_seen`, plus the 6 issue methods of section 4.25, plus the 8 methods of the UI plugins plan: `ui.watch`, `ui.slots.list`, `ui.contributions.list`, the 5 `ui.plugins.*` and `files.tree`; `files.view` followed on 2026-12-15); `grep -rh 'transport: ' packages/protocol/src/methods | sort | uniq -c` gives 177 `rest`, 7 `ws` and 5 `rest+ws`, so 182 methods have a REST route. `packages/protocol/generated/openapi.json` holds 139 paths and 181 operations (87 GET, 56 POST, 10 PUT, 8 PATCH, 20 DELETE); that is more operations than REST methods because a method may have an alternative route (`alt`, for example the message-level feedback routes), and the table above is by method.

Of the 170 methods, **18 have a host method today** (15 usable as they are, 3 that must change), **2 need none** (the server answers them), and **150 are NEW**. Of the 150, 4 are subscriptions that need one new event source (G9), so the NEW host methods are 145 plus that source ([5](#5-the-host-gaps-summary)).

### 4.16 Commands and the lists of the menus

What a person starts by name (`/rename`, `/theme`), reusable user prompt templates (`!review`), and the read-only lists the composer's menus show (docs/COMMANDS.md). A command is an `action` or `client` entry of the kernel's `commands` registry; `commands.run` resolves it with a pure state machine (resolved, unknown, disabled, forbidden, invalid arguments, needs confirmation) and carries out what it resolved. Reusable prompt templates live in `ctx.userPrompts` (`user_prompts.*`) and expand as `!name` pills via `turns.start` / `turns.steer`.

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `commands.list` | rest | `GET /api/v1/harness/commands` | NEW over the `commands` registry and the session's settings | NEW | any caller; with `session_id`, view |
| `commands.run` | rest | `POST /api/v1/harness/commands/run` (and `POST /api/v1/harness/sessions/{session_id}/commands`) | NEW over the resolver of `plugin-commands` | NEW | what the command needs: view, run or admin |
| `user_prompts.list` | rest | `GET /api/v1/harness/user-prompts` | NEW over the `userPrompts` registry and the session's settings | NEW | any caller; with `session_id`, view |
| `user_prompts.get` | rest | `GET /api/v1/harness/user-prompts/{prompt_id}` | NEW over the `userPrompts` registry | NEW | any caller |
| `user_prompts.save` | rest | `POST /api/v1/harness/user-prompts` | NEW over `parseUserPromptFile` of `plugin-prompts` | NEW | tenant admin (configuration) |
| `user_prompts.delete` | rest | `DELETE /api/v1/harness/user-prompts/{prompt_id}` | NEW | NEW | tenant admin (configuration) |
| `user_prompts.import` | rest | `POST /api/v1/harness/user-prompts/import` | NEW over `parseUserPromptFile` of `plugin-prompts` | NEW | tenant admin (configuration) |
| `user_prompts.export` | rest | `POST /api/v1/harness/user-prompts/{prompt_id}/export` | NEW | NEW | any caller |
| `skills.list` | rest | `GET /api/v1/harness/skills` | NEW over the `skills` registry | NEW | any caller |
| `skills.get` | rest | `GET /api/v1/harness/skills/{name}` | NEW over the `skills` registry | NEW | any caller |
| `skills.export` | rest | `POST /api/v1/harness/skills/{name}/export` | NEW over the `skills` registry and `exportSkill` | NEW | any caller |
| `skills.put` | rest | `PUT /api/v1/harness/skills/{name}` | NEW over the authored-skill writer of `plugin-skills` | NEW | tenant admin (configuration) |
| `tools.get` | rest | `GET /api/v1/harness/tools/{name}` | NEW over the `tools` registry | NEW | any caller |
| `tools.list` | rest | `GET /api/v1/harness/tools` | NEW over the `tools` registry | NEW | any caller; with `session_id`, view |
| `plugins.list` | rest | `GET /api/v1/harness/plugins` | NEW over the kernel's snapshot | NEW | any caller |
| `plugins.set_enabled` | rest | `POST /api/v1/harness/plugins/{id}/enabled` | NEW over the kernel's `replace` and the override file | NEW | tenant admin (`config:admin`) |
| `plugins.reset` | rest | `POST /api/v1/harness/plugins/{id}/reset` | NEW over the override file | NEW | tenant admin (`config:admin`) |
| `plugins.grants.approve` | rest | `POST /api/v1/harness/plugins/{id}/grants/approve` | NEW over the grant service | NEW | tenant admin (`config:admin`) |
| `plugins.grants.deny` | rest | `POST /api/v1/harness/plugins/{id}/grants/deny` | NEW over the grant service | NEW | tenant admin (`config:admin`) |
| `plugins.grants.revoke` | rest | `POST /api/v1/harness/plugins/{id}/grants/revoke` | NEW over the grant service | NEW | tenant admin (`config:admin`) |
| `ui.contributions.list` | rest | `GET /api/v1/harness/ui/contributions` | NEW over the `ui` registry | NEW | any caller; an entry that names a scope is served only to a token that holds it |
| `ui.plugins.list` | rest | `GET /api/v1/harness/ui/plugins` | NEW over the plugin folders (`ui-plugins`) | NEW | tenant admin (`config:admin`) |
| `ui.plugins.validate` | rest | `POST /api/v1/harness/ui/plugins/validate` | NEW over the plugin Store | NEW | tenant admin (`config:admin`) |
| `ui.plugins.install` | rest | `POST /api/v1/harness/ui/plugins` | NEW over the plugin Store | NEW | tenant admin (`config:admin`); always asks a person when an agent calls it |
| `ui.plugins.set_status` | rest | `POST /api/v1/harness/ui/plugins/{id}/status` | NEW over the plugin Store | NEW | tenant admin (`config:admin`) |
| `ui.plugins.restore` | rest | `POST /api/v1/harness/ui/plugins/{id}/restore` | NEW over `versions` (kind `ui_plugin`) | NEW | tenant admin (`config:admin`) |
| `ui.plugins.remove` | rest | `POST /api/v1/harness/ui/plugins/{id}/remove` | NEW over the plugin Store and `versions` (kind `ui_plugin`) | NEW | tenant admin (`config:admin`) |
| `ui.slots.list` | rest | `GET /api/v1/harness/ui/slots` | NEW over the slot tables of the protocol | NEW | any caller |
| `files.tree` | rest | `GET /api/v1/harness/files/tree` | NEW over the granted folders of a session or project | NEW | any caller (the access policy gates the session or project) |
| `files.view` | rest | `GET /api/v1/harness/files/view` | NEW over the granted folders of a session or project | NEW | any caller (the access policy gates the session or project) |
| `files.find` | rest | `GET /api/v1/harness/files/find` | NEW over the granted folders of a session or project | NEW | any caller (the access policy gates the session or project) |
| `sessions.turn_changes.list` | rest | `GET /api/v1/harness/sessions/{session_id}/turn-changes` | NEW over the turn snapshots (`turnChangesList`) | NEW | view |
| `sessions.turn_changes.diff` | rest | `GET /api/v1/harness/sessions/{session_id}/turn-changes/{turn_id}` | NEW over the turn snapshots (`turnChangesDiff`) | NEW | view |
| `sessions.turn_changes.undo` | rest | `POST /api/v1/harness/sessions/{session_id}/turn-changes/{turn_id}/undo` | NEW over the turn snapshots (`turnChangesUndo`) | NEW | run |
| `sessions.branch_changes.list` | rest | `GET /api/v1/harness/sessions/{session_id}/branch-changes` | NEW over the repo worktrees (`branchChangesList`) | NEW | view |
| `sessions.branch_changes.diff` | rest | `GET /api/v1/harness/sessions/{session_id}/branch-changes/diff` | NEW over the repo worktrees (`branchChangesDiff`) | NEW | view |
| `sessions.branches.list` | rest | `GET /api/v1/harness/sessions/{session_id}/branches` | NEW over the repo folders (`branchesList`) | NEW | view |
| `sessions.branches.switch` | rest | `POST /api/v1/harness/sessions/{session_id}/branches/switch` | NEW over the repo folders (`branchesSwitch`) | NEW | write |
| `projects.branches.history` | rest | `GET /api/v1/harness/projects/{project_id}/branches/history` | NEW over the project repo folders (`projectBranchesHistory`) | NEW | view |
| `git.status` | rest | `POST /api/v1/harness/git/status` | NEW over the git folders of a `GitTarget` (`gitStatus`) | NEW | view |
| `git.diff` | rest | `POST /api/v1/harness/git/diff` | NEW over the git folders of a `GitTarget` (`gitDiff`) | NEW | view |
| `git.stage` | rest | `POST /api/v1/harness/git/stage` | NEW over the git folders of a `GitTarget` (`gitStage`) | NEW | write |
| `git.unstage` | rest | `POST /api/v1/harness/git/unstage` | NEW over the git folders of a `GitTarget` (`gitUnstage`) | NEW | write |
| `git.discard` | rest | `POST /api/v1/harness/git/discard` | NEW over the git folders of a `GitTarget` (`gitDiscard`) | NEW | write |
| `git.commit` | rest | `POST /api/v1/harness/git/commit` | NEW over the git folders of a `GitTarget` (`gitCommit`) | NEW | write |
| `git.sync` | rest | `POST /api/v1/harness/git/sync` | NEW over the git folders of a `GitTarget` (`gitSync`) | NEW | write |
| `git.branches.create` | rest | `POST /api/v1/harness/git/branches/create` | NEW over the git folders of a `GitTarget` (`gitCreateBranch`) | NEW | write |
| `git.commit_message` | rest | `POST /api/v1/harness/git/commit-message` | NEW over the git folders and the `summaries.commit` operation (`gitCommitMessage`) | NEW | write |
| `git.pr.current` | rest | `POST /api/v1/harness/git/pr/current` | NEW over the forge adapter (`ForgeAdapter`, `gh` CLI) of the git folders of a `GitTarget` (`gitPrCurrent`) | NEW | view |
| `git.pr.checks` | rest | `POST /api/v1/harness/git/pr/checks` | NEW over the forge adapter (`ForgeAdapter`, `gh` CLI) of the git folders of a `GitTarget` (`gitPrChecks`) | NEW | view |
| `git.pr.detail` | rest | `POST /api/v1/harness/git/pr/detail` | NEW over the forge adapter (`ForgeAdapter`, `gh` CLI) of the git folders of a `GitTarget` (`gitPrDetail`) | NEW | view |
| `git.pr.watch` | rest | `POST /api/v1/harness/git/pr/watch` | NEW forge watcher of the host (`gitPrWatch`) | NEW | view |
| `git.pr.unwatch` | rest | `POST /api/v1/harness/git/pr/unwatch` | NEW forge watcher of the host (`gitPrUnwatch`) | NEW | view |
| `git.pr.comments` | rest | `POST /api/v1/harness/git/pr/comments` | NEW over the forge adapter (`ForgeAdapter`, `gh` CLI) of the git folders of a `GitTarget` (`gitPrComments`) | NEW | view |
| `git.pr.create` | rest | `POST /api/v1/harness/git/pr/create` | NEW over the forge adapter (`ForgeAdapter`, `gh` CLI) of the git folders of a `GitTarget` (`gitPrCreate`) | NEW | write |
| `git.pr.update_branch` | rest | `POST /api/v1/harness/git/pr/update-branch` | NEW over the forge adapter (`ForgeAdapter`, `gh` CLI) of the git folders of a `GitTarget` (`gitPrUpdateBranch`) | NEW | write |
| `git.pr.merge` | rest | `POST /api/v1/harness/git/pr/merge` | NEW over the forge adapter (`ForgeAdapter`, `gh` CLI) of the git folders of a `GitTarget` (`gitPrMerge`) | NEW | write |
| `git.pr.comment` | rest | `POST /api/v1/harness/git/pr/comment` | NEW over the forge adapter (`ForgeAdapter`, `gh` CLI) of the git folders of a `GitTarget` (`gitPrComment`) | NEW | write |
| `git.pr.resolve_thread` | rest | `POST /api/v1/harness/git/pr/resolve-thread` | NEW over the forge adapter (`ForgeAdapter`, `gh` CLI) of the git folders of a `GitTarget` (`gitPrResolveThread`) | NEW | write |
| `git.issues.list` | rest | `POST /api/v1/harness/git/issues/list` | NEW over the issue tracker (`IssueTracker`, GitHub through the `gh` CLI) of a git folder of a `GitTarget` (`gitIssuesList`) | NEW | view |
| `git.issues.get` | rest | `POST /api/v1/harness/git/issues/get` | NEW over the issue tracker (`IssueTracker`, GitHub through the `gh` CLI) of a git folder of a `GitTarget` (`gitIssuesGet`) | NEW | view |
| `git.issues.comments` | rest | `POST /api/v1/harness/git/issues/comments` | NEW over the issue tracker (`IssueTracker`, GitHub through the `gh` CLI) of a git folder of a `GitTarget` (`gitIssuesComments`) | NEW | view |
| `agents.list` | rest | `GET /api/v1/harness/agents` | NEW over the `agents` registry (docs/AGENTS.md) | NEW | any caller |
| `agents.get` | rest | `GET /api/v1/harness/agents/{agent_id}` | NEW over the `agents` registry | NEW | any caller |
| `agents.save` | rest | `POST /api/v1/harness/agents` | NEW over `writeAgent` (docs/AGENTS.md) | NEW | tenant admin (configuration) |
| `agents.delete` | rest | `DELETE /api/v1/harness/agents/{agent_id}` | NEW over the agents folder | NEW | tenant admin (configuration) |
| `agents.import` | rest | `POST /api/v1/harness/agents/import` | NEW over `parseAgentYaml` and `writeAgent` | NEW | tenant admin (configuration) |
| `agents.export` | rest | `POST /api/v1/harness/agents/{agent_id}/export` | NEW over the `agents` and `skills` registries | NEW | any caller |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `commands.list` | `session_id` (a query parameter: with it, `enabled` and `allowed` are the session's and the caller's) | `{ items: Command[], next_cursor: null }`; a command is `{ id, name, namespace, description, kind, arguments, argument_hint, plugin, origin, enabled, disabled_reason, allowed, requires, access, confirm, standing, client_action }` | `session_not_found` | every command (`action` or `client`) is listed, also one that is off (`enabled: false` and why) |
| `commands.run` | `command` *req* (the name, with or without the slash); `arguments` (the text after the name, or an object by argument name); `confirmed` boolean = false | `{ kind: "action", command, ok, message, effects }` or `{ kind: "client", command, client_action, arguments }` (the app does it) | `session_not_found`, `command_not_found`, `command_disabled`, `command_forbidden`, `command_invalid_arguments`, `command_needs_confirmation`, `session_forbidden` | `command_not_found` carries `details.suggestions`; `command_invalid_arguments` carries `details.hint` and `details.problems`. A command with `confirm` is refused until `confirmed` is true. An action runs with the caller's identity and the access checks of the host method it wraps; the token must hold the scope of the command's requirement (view: `sessions:read`, run: `turns:run`, admin: `sessions:write`) |
| `user_prompts.list` | `session_id` (a query parameter: with it, `enabled` is the session's, including workspace prompts when allowed) | `{ items: UserPrompt[], next_cursor: null }`; a prompt is `{ id, name, namespace, description, arguments, argument_hint, plugin, origin, can_edit, enabled, disabled_reason, override, standing }` | `session_not_found` | every reusable prompt (`shipped`, `plugin`, `user` or `workspace`) is listed |
| `user_prompts.get` | `prompt_id` *req* (the path: the `id` of `user_prompts.list`; a name, with or without `!`, is also taken) | `{ prompt }`: a prompt of the list with `template` and `file_text` | `user_prompt_not_found` | `can_edit` is true only for a file directly in the host's user prompts folder (`userPromptsDir`) |
| `user_prompts.save` | `text` *req* (the whole file: front matter and body); `prompt_id` (update this prompt; left out, a new one is made and `name` is needed in the front matter) | `{ prompt }` as `user_prompts.get` gives it | `user_prompt_invalid`, `user_prompt_exists`, `user_prompt_read_only`, `user_prompt_not_found`, `user_prompts_not_configured` | checked with `parseUserPromptFile` before anything is written, then: a flat name (`USER_PROMPT_NAME`, no namespace), no `override: true`, no `confirm: true`, no `model`, no `allowed-tools`; written atomically as `<name>.md` |
| `user_prompts.delete` | `prompt_id` *req* (the path) | `{}` | `user_prompt_not_found`, `user_prompt_read_only`, `user_prompts_not_configured` | only a file of the user's folder (`can_edit`) |
| `user_prompts.import` | `text` *req*; `save` (boolean) = false | `{ valid, errors: [{ path, message }], preview, exists, saved }` | `user_prompt_exists`, `user_prompts_not_configured` | the same checks as `user_prompts.save`; nothing is written without `save` |
| `user_prompts.export` | `prompt_id` *req* (the path) | `{ text, file_name }`: `file_name` is `<name>.md` (a `:` becomes `-`) | `user_prompt_not_found` | the file as written for a prompt of the user's folder that names itself, else the canonical markdown file |
| `skills.list` | `session_id` (query; with it `found` and `disabled` mean in that session) | `{ items: Skill[], next_cursor: null }`: `{ name, description, loading, plugin, inputs: [{ name, description }], origin, editable, reference_count, broken_count, scope, linked_tools }` | `session_not_found` | `origin` is `user`, `bundle:<name>`, `internal`, `shipped`, or the harness folder it was read from, read-only: `claude`, `dsh`, `agents`, `codex` or `antigravity`; `editable` is true for a user-owned skill (it can be written with `skills.put` and has a history) |
| `skills.get` | `name` *req* (the path: the skill's name as `skills.list` gives it); `session_id` (query) | `{ skill }`: a skill of the list with `body` (its instructions, as the model reads them), `user_invocable`, `allowed_tools` and `references` (`{ tools: [{ name, source, status, server, plugin, candidates }], mcp_servers: [{ id, source, status }] }`; `source` is `declared`, `detected` or `own`, `status` is `found`, `disabled`, `missing` or `ambiguous`) | `skill_not_found`, `session_not_found` | the page of an app that inspects a skill |
| `skills.put` | `name` *req* (the path: the skill's folder; with `previous_name`, the new name, which must match the `skill_md` front matter); `skill_md` *req* (the whole SKILL.md); `files` (path to text, the other text files of the folder; the files not named are removed; with `previous_name`, the existing files are kept and those named here are added or replaced) = `{}`; `expected_revision` (the `content_hash` the caller read; with `previous_name`, of the skill being renamed); `note` (500 characters); `previous_name` (the old name of a user-owned skill to rename to `name`) | `{ skill, content_hash, version, history }`: `skill` as `skills.get` gives it, `content_hash` the hash of the SKILL.md plus the files as written, `version` the version recorded (null when no history is kept), `history` `skipped_too_large` when the save worked and the version was not recorded | `invalid_input`, `skill_not_found`, `version_conflict` | writes the folder of a user-owned skill, gated as `skill_create` is; a skill of another origin is refused (copy it to edit); a script is never run; `expected_revision` omitted: the last write wins; with `previous_name`, moves the skill (supporting files preserved), refuses a taken new name, a missing old skill and a stale revision, leaves the old skill as it was on failure, and moves the history to the new name (tombstone under the old name, version 1 under the new with `renamed_from`) |
| `skills.export` | `name` *req* (the path); `format` (`zip` or `inline`) = `zip` | `{ file_name, format, text, data }`: `data` is the zip in base64, `text` the inline form (YAML to paste under `skills:`); the other is null | `skill_not_found`, `agent_invalid` | a zip has `<name>/SKILL.md` and its text files; machine-specific secret references become `secret:env:NAME`; the inline form is refused when it does not fit the inline skill caps |
| `tools.get` | `name` *req* (the path: the registry id, `server___tool` for an MCP server's) | `{ tool }`: a tool of the list with `input_schema`, `output_schema` (null: it returns text; an MCP server's `outputSchema` when it declares one) `server` (the MCP server's id, or null) and `used_by_skills` (the names of the skills that declare or mention it) and `groups` | `tool_not_found` | `workspace` is always null and `enabled` true here: a session's view is `tools.list` |
| `tools.list` | `session_id` (query) | `{ items: Tool[], next_cursor: null }`: `{ name, description, access, enabled, workspace, plugin, server, tokens, groups }`; `groups` are the ids of the tool groups the tool is in (derived and custom, sorted) | `session_not_found` | `enabled` is the session's `agent.tools.enabled` (unset: every tool); `workspace` (the working folder of a file tool) is given to the session's owner only |
| `plugins.list` | none | `{ items: Plugin[], next_cursor: null }`: `{ id, module, registries, version, status, origin, enabled, can_disable }`, `status` `mounted`, `failed`, `disabled` or `loading`, `origin` `builtin` or `system_modified` | none | never the row's options: they may hold secrets |
| `plugins.set_enabled` | `id`, `enabled` | the row of `plugins.list` | `invalid_input` | the person's override of the shipped row (docs/specs/PLUGINS_MANAGER_PLAN.md); refused for a row that provides a seam |
| `plugins.reset` | `id` | the row of `plugins.list` | `invalid_input` | drops the override: the row is as shipped |
| `plugins.grants.approve` | `id`, `capability`, `confirmation_id`, `expiry` | the row of `plugins.list` | `invalid_input`, `forbidden_scope`, `capability_denied` | a person approves a declared capability (docs/PLUGIN_CAPABILITIES.md); `replace_seam` needs two confirmation ids |
| `plugins.grants.deny` | `id`, `capability` | the row of `plugins.list` | `invalid_input`, `forbidden_scope` | a person denies a requested capability |
| `plugins.grants.revoke` | `id`, `capability` | the row of `plugins.list` | `invalid_input`, `forbidden_scope` | a person takes back a granted capability; the plugin is remounted without it |
| `ui.contributions.list` | `include_preview`, `safe` | `{ items: [{ id, owner, entry }], revision, contract, manifestVersion, owners: [{ owner, rev }], refusals: [{ owner, path, message, plugin? }] }`: `entry` is the validated manifest entry of docs/specs/UI_SLOTS.md, its keys as the manifest spells them (`verbatim`) | none | `revision` changes when the served set does, an owner's `rev` when only its entries do; `refusals` are the manifest files refused now; `contract` is the manifest version served; an entry for a higher contract, or that names a scope the token lacks, is left out |
| `ui.plugins.list` | none | `{ items: [{ id, name, version, status, last_error, refusals: [{ path, message }], entries: [{ id, slot, kind, label? }], has_module, origin }] }`, `status` `preview`, `active`, `disabled` or `failed` | none | the installed plugin folders of docs/specs/UI_PLUGINS_PLAN.md |
| `ui.plugins.validate` | `path` (a folder) or `files` (path to text), not both | `{ ok, problems: string[], refusal?, plugin?, version?, entries, has_module }` | none | writes nothing; `problems` are the validator's exact lines; `refusal` is `{ code: "incompatible", unmet: { contract?, engines?, scope? } }` |
| `ui.plugins.install` | `path` or `files`, `status` `preview` (default) or `active`, `accept_risk` `{ plugin, version, host }` | `{ application: "applied" \| "restart_required" \| "failed", next_step?, problems?, plugin?, version?, document_version?, refusal? }` | none | an incompatible plugin is refused before any file is written (`refusal`) unless `accept_risk` names exactly this plugin, version and host; the integrity is written at install; a failure keeps the previous version; records a `ui_plugin` version |
| `ui.plugins.set_status` | `id`, `status` | `{ application, next_step?, problems? }` | none | the status lives in the plugin's `.status` file |
| `ui.plugins.restore` | `id`, `version` (a `ui_plugin` document version) | `{ application, next_step?, problems? }` | none | goes through the install path again; the result is a new version |
| `ui.plugins.remove` | `id` | `{ application, document_version?, next_step?, problems? }` | `invalid_input` | records the state, deletes the folder, records a tombstone; `ui.plugins.restore` with `document_version` puts it back; refused when the host keeps no history |
| `ui.slots.list` | none | `{ contract, slots: [{ id, since, kinds, bindings, cardinality, scope, context, replaceable }] }`: the slot catalogue, one row per slot | none | built from the protocol tables by `uiSlotCatalog()`, never hand-written |
| `files.tree` | `session_id` and/or `project_id` (at least one), `path` (an absolute folder under a root) | `{ roots: [{ name, path, kind?, branch? }], task_folder?: { name, missing } }` without `path`, else `{ path, entries: [{ name, path, kind, size? }], truncated }`, `kind` `dir`, `file` or `link` | `session_not_found`, `project_not_found`, `path_not_granted`, `invalid_params` | one level, never file content; folders first, then files, by name without case, at most 1000; a link is listed and never followed; a path outside the real roots, not a folder or missing is `path_not_granted` |
| `files.view` | `session_id` and/or `project_id` (at least one), `path` (an absolute file under a root), `max_bytes` (optional: default 1 MiB, clamped to 2 MiB) | `{ path, content, size, mtime_ms, truncated, encoding, bom, line_ending }`, `encoding` always `utf8`, `line_ending` `lf`, `crlf` or `mixed` | `session_not_found`, `project_not_found`, `path_not_granted`, `binary_file`, `file_too_large`, `invalid_params` | the text of one file, a leading BOM stripped (`bom`), never cut: a NUL byte in the first 8 KB is `binary_file` (422) and a file over the cap `file_too_large` (413), neither with content; a path outside the real roots, a folder or missing is `path_not_granted`; named `view` because `files.read` is the attachment download |
| `files.find` | `session_id` and/or `project_id` (at least one), `query`, `kind` (optional: `file` or `folder`), `limit` (optional: default 30, at most 100) | `{ items: [{ name, path, dir, kind, root }], truncated }` | `session_not_found`, `project_not_found`, `invalid_params` | files and folders by name under the granted roots, never content; name prefix, then name contains, then path contains, shorter paths first; skipped folders left out, links never listed or followed; bounded in entries and time (`truncated`) |
| `sessions.turn_changes.list` | none | `{ turns: [{ turn_id, files: [{ path, status, from?, added, removed }], added, removed }] }`, or `{ off, detail? }` | `session_not_found`, `session_forbidden` | what each ended turn changed in the session's working folder, oldest first; `added` and `removed` are line counts (null for a binary file). `off` (`no_folder`, `disabled`, `too_many_files`, ...) is a result, not an error: there are no snapshots. Scope `turn_changes:read`; the feed is the `turn_changes` change of `sessions.watch` |
| `sessions.turn_changes.diff` | `turn_id`, `path` (one file of the turn; all without it) | `{ turn_id, files: [{ path, status, from?, added, removed, binary, hunks: [{ header, lines: [{ kind, text }] }] }] }`, or `{ off, detail? }` | `session_not_found`, `session_forbidden`, `turn_not_found` | the unified hunks of one turn; a `kind` is `same`, `removed` or `added` (the `DiffLine` of the protocol). Scope `turn_changes:read` |
| `sessions.turn_changes.undo` | `turn_id`, `after` (default false: this turn and every turn after it) | `{ undone: [{ path, status, from? }] }`, or `{ off, detail? }` | `session_not_found`, `session_forbidden`, `turn_not_found`, `turn_changes_conflict`, `task_folder_required` | puts the files of the turn back by checkpoint ref in every repo of the task folder, all or nothing: a file changed since the turn ended, or a turn still running, is refused `turn_changes_conflict` (its `details` name the files) and nothing is written; a session that is not in a task folder is refused `task_folder_required`. Needs the right to run the session, scope `turn_changes:undo`, and records a `turn_changes.undone` event |
| `sessions.branch_changes.list` | none | `{ repos: [{ repo, branch, base, files: [{ path, status, added, removed }], truncated, omitted }] }`, or `{ off, detail? }` | `session_not_found`, `session_forbidden` | what the branch of each repo of the task folder changed since its recorded base; `repo` is the worktree folder name, `base` is null when none resolves, and at most 500 files are listed (`truncated`, `omitted`). `off` (`no_folder`) is a result: the session is not in a task folder. Scope `turn_changes:read` |
| `sessions.branch_changes.diff` | `path`, `repo` (the worktree folder name) | `{ repo, path, status, added, removed, binary, hunks: [{ header, lines: [{ kind, text }] }], truncated }`, or `{ off, detail? }` | `session_not_found`, `session_forbidden` | the unified hunks of one file of the branch against its base, cut at 1 MB (`truncated`). Scope `turn_changes:read` |
| `sessions.branches.list` | none | `{ repos: [{ path, current, dirty, branches: [{ name, current, checked_out_in }] }] }` | `session_not_found`, `session_forbidden` | the local git branches of each repo folder the session reaches; `current` is null on a detached head, `dirty` is true when a tracked file changed, `checked_out_in` is the path of the OTHER worktree that holds the branch, else null. Scope `sessions:read` |
| `sessions.branches.switch` | `repo` *req* (a `path` from the list), `branch` *req* (a local branch) | `{ path, current, dirty, branches }` (the entry of the list, after the switch) | `session_not_found`, `session_forbidden`, `branch_not_found`, `branch_checked_out_elsewhere`, `working_tree_dirty`, `switch_busy`, `invalid_input` | a plain `git switch`, never forced; `invalid_input` when `repo` is not a folder of the session; `switch_busy` while a turn of the session runs; publishes `session.branch_switched`. Scope `sessions:write` |
| `projects.branches.history` | `workspace` (a task folder name; omit for the project root repos) | `{ repos: [{ path, branch, commits: [{ id, parent_ids, subject, author, committed_at }] }] }` (the shape of `sessions.branches.history`) | `project_not_found`, `project_forbidden`, `workspace_name_invalid`, `worktree_not_found` | the latest 50 commits reachable from HEAD of each Git checkout of the project (or of one task folder), in topological order. Scope `projects:read` |
| `git.status` | `target` *req* (`GitTarget`: `{ session_id }` or `{ project_id, workspace? }`), `repo` | `{ repos: [{ path, branch, detached, upstream: { name, ahead, behind } or null, merge_base: { ref, behind_base } or null, state, files: [{ path, old_path?, staged_status, unstaged_status, added, removed, binary }], truncated, omitted }] }`; `state` is `clean`, `dirty`, `merging`, `rebasing` or `cherry_picking`; at most 500 files | `session_not_found`, `session_forbidden`, `project_not_found`, `project_forbidden`, `workspace_name_invalid`, `worktree_not_found`, `invalid_input` | at most two git calls per repo; a view of the working tree, not of a branch |
| `git.diff` | `target` *req*, `repo` *req*, `scope` *req* (`unstaged`, `staged`, `all`), `path` | `{ files: [{ path, status, added, removed, binary, hunks, truncated }] }` (the diff file of `sessions.branch_changes.diff`; untracked files are all-added) | as `git.status` | each file is cut at 1 MiB |
| `git.stage` | `target` *req*, `repo` *req*, `paths` (all changes when left out) | the status of the repo (an entry of `git.status`) | as `git.status`, `turn_in_progress`, `git_failed` | refused while a turn of the session runs; publishes `git.working_tree_changed` |
| `git.unstage` | `target` *req*, `repo` *req*, `paths` | the status of the repo | as `git.stage` | as `git.stage` |
| `git.discard` | `target` *req*, `repo` *req*, `paths` *req*, `include_untracked` | the status of the repo | as `git.stage` | named untracked files are deleted only with `include_untracked`; never `git clean`; a path outside the repo is `invalid_input` |
| `git.commit` | `target` *req*, `repo` *req*, `message` *req*, `amend`, `stage_all` | `{ sha, subject, status }` | as `git.stage`, `nothing_to_commit` | an empty message is `invalid_input` |
| `git.sync` | `target` *req*, `repo` *req*, `action` *req* (`fetch`, `pull`, `push`), `set_upstream` | the status of the repo | as `git.stage` | `pull` is `--ff-only`; no password prompt (`GIT_TERMINAL_PROMPT=0`); only `pull` is refused during a turn |
| `git.branches.create` | `target` *req*, `repo` *req*, `name` *req*, `base`, `checkout` (true) | the status of the repo | as `git.stage` | an invalid name is `invalid_input`; a checkout publishes `session.branch_switched` or `project.branch_switched` |
| `git.commit_message` | `target` *req*, `repo` *req*, `scope` (`staged`, `all`) | `{ message }` | as `git.status`, `nothing_to_commit`, `no_model_configured`, `operation_failed` | runs the `summaries.commit` operation on the diff (cut at 32 KiB) |
| `git.pr.current` | `target` *req*, `repo` *req* | `{ status: "ok", pr }`, `{ status: "none", branch, default_branch, remote }` or `{ status: "unavailable", reason, detail }` (`reason`: `no_remote`, `unsupported_forge`, `cli_missing`, `auth_required`); `pr`: `{ number, title, url, state, author, head_ref, base_ref, updated_at, linked_issues, mergeable, merge_state_status, review_decision, counts }` | as `git.status`, `git_failed` | a missing forge is a value, not an error |
| `git.pr.checks` | `target` *req*, `repo` *req*, `pr_number` *req* | `{ checks: [{ id, name, status, conclusion, duration_ms, completed_at, details_url, app_name }] }` | as `git.status`, `git_failed` | CI checks of the pull request |
| `git.pr.detail` | `target` *req*, `repo` *req*, `pr_number` *req* | `{ pr, checks, threads, stack }` (the shapes of `git.pr.current`, `git.pr.checks` and `git.pr.comments`; `pr.counts` has the full comment counts; `stack` is `{ key, members: [{ number, title, url, state, head_ref, base_ref, is_current }], position, size }` or null) | as `git.status`, `git_failed` | one forge read; `git.pr.current` is the slim read with zero comment counts |
| `git.pr.watch` | `target` *req*, `repo` *req*, `pr_number` *req*, `client_id` *req* | `{ ok: true, revision }` | as `git.status`, `git_failed` | holds a watch for this client; the host publishes `forge.pr_changed` with a revision on a real change; renew by calling again |
| `git.pr.unwatch` | `target` *req*, `repo` *req*, `pr_number` *req*, `client_id` *req* | `{ ok: true }` | as `git.status` | releases the watch of this client; the watch stops 30 s after the last client |
| `git.pr.comments` | `target` *req*, `repo` *req*, `pr_number` *req* | `{ threads: [{ id, kind, is_resolved, is_outdated, path, line, comments: [{ id, author, avatar_url, is_bot, body, created_at, updated_at, url, reactions }] }] }` | as `git.status`, `git_failed` | bodies are untrusted text |
| `git.pr.create` | `target` *req*, `repo` *req*, `title` *req*, `body` *req*, `base`, `draft` | the `pr` of `git.pr.current` | as `git.stage` | pushes the branch if needed; refused while a turn runs |
| `git.pr.update_branch` | `target` *req*, `repo` *req*, `pr_number` *req* | `{ ok: true }` | as `git.stage` | `gh pr update-branch` |
| `git.pr.merge` | `target` *req*, `repo` *req*, `pr_number` *req*, `method` *req* (`merge`, `squash`, `rebase`), `delete_branch` | `{ ok: true }` | as `git.stage` | refused while a turn runs |
| `git.pr.comment` | `target` *req*, `repo` *req*, `pr_number` *req*, `body` *req*, `reply_to_thread_id` | `{ ok: true }` | as `git.stage` | a new comment, or a reply in a review thread |
| `git.pr.resolve_thread` | `target` *req*, `repo` *req*, `pr_number` *req*, `thread_id` *req*, `resolved` *req* | `{ ok: true }` | as `git.stage` | GraphQL resolve or unresolve |
| `git.issues.list` | `target` *req*, `repo` *req*, `source` (`provider`, `host`, `project`, `remote`: `origin` or `upstream`), `query`, `state` (`open`, `closed`, `all`), `assignee`, `labels`, `author`, `sort` (`updated`, `created`, `comments`), `cursor`, `limit` (1 to 100, default 25) | `{ status: "ok", items: [{ ref: { provider, id, key }, title, url, state, author, assignees, labels, comment_count, updated_at }], next_cursor, total, capabilities, source: { provider, host, project } }` or `{ status: "unavailable", reason, detail }` (`reason` as `git.pr.current`); `capabilities`: `checks`, `review_threads`, `stack`, `resolve_thread`, `issue_search`, `issue_comment`, `issue_transition`, `labels`, `milestones` | as `git.status`, `git_failed` | read only; the source is `source`, else the tracker setting of the project (`projects.update` `tracker`), else the remote of the repo; a missing tracker is a value, not an error |
| `git.issues.get` | `target` *req*, `repo` *req*, `source`, `ref` *req* (`provider`, `id`, `key`) | the item of `git.issues.list` plus `body`, `created_at`, `milestone` | as `git.status`, `git_failed` | an unknown issue is `invalid_input`; the body is untrusted text |
| `git.issues.comments` | `target` *req*, `repo` *req*, `source`, `ref` *req*, `cursor` | `{ items: [{ id, author, avatar_url, is_bot, body, created_at, updated_at, url }], next_cursor }` | as `git.status`, `git_failed` | bodies are untrusted text |
| `agents.list` | none | `{ items: Agent[], next_cursor: null }`: `{ id, name, description, origin, can_edit, revision, version, model, requires: { skills: [{ name, hash }], mcp, tools }, missing: { skills, mcp, tools } }`; `origin` is `shipped`, `user`, `project` or `bundle:<name>`; `version` is the agent's revision number in this host's history (`versions.list`), null for a shipped or bundle agent and one never recorded | none | `missing` is what `requires` names that this host lacks: skills not in the `skills` registry, MCP servers not connected, tools not in the `tools` registry; the file path is never sent |
| `agents.get` | `agent_id` *req* (the path: the catalogue id, `bundle:slug` for a bundle's agent) | `{ agent }`: an agent of the list with `definition` (the normalised definition, keys as the file spells them: `verbatim`) and `yaml` (the text of its `.agent.yaml`) | `agent_not_found` | the page of an app that shows or edits an agent |
| `agents.save` | `yaml` or `definition` (exactly one; `definition` is `verbatim`); `agent_id` (update this agent; left out, a new one is made); `scope` (`user` or `project`) = `user`; `expected_revision` (the `revision` the caller read); `note` (500 characters) | `{ agent, version, history }`: `agent` as `agents.get` gives it, `version` the version recorded (null when no history is kept), `history` `skipped_too_large` when the version was not recorded | `agent_invalid`, `agent_exists`, `agent_read_only`, `agent_not_found`, `agents_not_configured`, `invalid_input`, `version_conflict` | an `expected_revision` that is not the file's revision now is `version_conflict` and nothing is written (left out, the last write wins);  writes `<slug>.agent.yaml` atomically with the loader's rules; the catalogue shows it at once; a changed name renames the file; `agent_invalid` names each key in `detail.errors` |
| `agents.delete` | `agent_id` *req* (the path) | `{ version }`: the tombstone version that makes the agent restorable, null when no history is kept | `agent_not_found`, `agent_read_only`, `agents_not_configured`, `version_record_failed` | the tombstone is recorded before the file is removed, and a failed record refuses the delete; only a user or project file; a session bound to it keeps its snapshot |
| `agents.import` | `yaml` or `definition` (exactly one); `save` (boolean) = false; `scope` (`user` or `project`) = `user` | `{ valid, errors: [{ path, message }], preview, exists, saved }`: `preview` is `{ name, description, revision, model, requires, missing, definition, yaml }` or null; `saved` is an agent of `agents.get` or null | `agent_exists`, `agents_not_configured`, `invalid_input` | a file that does not read is `valid: false`, not an error; `missing` is what this host lacks; it never creates an MCP server and never runs anything |
| `agents.export` | `agent_id` *req* (the path); `include_skills` (boolean) = false | `{ yaml, file_name, inlined: string[], omitted: [{ name, reason }] }` | `agent_not_found` | with `include_skills`, the skills named by reference that this host has are written inline within the skill caps; machine-specific secret references (`secret:file`, `secret:db`) become `secret:env:NAME` placeholders; no command, address or path is in the text |

**Gaps.** None: all are thin over the host (`listCommands`, `getCommand`, `saveCommand`, `deleteCommand`, `importCommand`, `exportCommand`, `runCommand`, `listSkills`, `listTools`, `listPlugins`, `listUi`, `listAgents`, `getAgent`, `saveAgent`, `deleteAgent`, `importAgent`, `exportAgent`, `exportSkill`).

### 4.17 Marketplace and skill imports

What the desktop app's Skills tab does (docs/MARKETPLACE.md, "The app"): the same as the `/plugin:*` commands, with structured answers. A `kind` says what an entry is: a `marketplace` (a catalogue of plugins), a `plugin` (`plugin@marketplace`) or `skills` (a repository that is only a tree of `SKILL.md` folders, imported as a bundle). Nothing that brings code in is accepted without `trusted`; `marketplace.inspect` tells the person what they would be trusting. All of it is tenant administration.

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `marketplace.list` | rest | `GET /api/v1/harness/marketplace` | NEW over the `marketplace` service | NEW | tenant admin (configuration) |
| `marketplace.inspect` | rest | `POST /api/v1/harness/marketplace/inspect` | NEW over the `marketplace` service | NEW | tenant admin (configuration) |
| `marketplace.add` | rest | `POST /api/v1/harness/marketplace/add` | NEW over the `marketplace` service | NEW | tenant admin (configuration) |
| `marketplace.update` | rest | `POST /api/v1/harness/marketplace/update` | NEW over the `marketplace` service | NEW | tenant admin (configuration) |
| `marketplace.remove` | rest | `POST /api/v1/harness/marketplace/remove` | NEW over the `marketplace` service | NEW | tenant admin (configuration) |
| `marketplace.upload` | rest | `POST /api/v1/harness/marketplace/upload` | NEW over the `marketplace` service | NEW | tenant admin (configuration) |
| `marketplace.set_enabled` | rest | `POST /api/v1/harness/marketplace/enabled` | NEW over the `marketplace` service | NEW | tenant admin (configuration) |
| `plugins.catalogue.list` | rest | `GET /api/v1/harness/plugins/catalogue` | NEW over the community catalogue | NEW | tenant admin (configuration) |
| `marketplace.community.inspect` | rest | `POST /api/v1/harness/marketplace/community/inspect` | NEW over the engine installer | NEW | tenant admin (configuration) |
| `marketplace.community.install` | rest | `POST /api/v1/harness/marketplace/community/install` | NEW over the engine installer | NEW | tenant admin (configuration) |
| `marketplace.community.add_url` | rest | `POST /api/v1/harness/marketplace/community/add-url` | NEW over the engine installer | NEW | tenant admin (configuration) |
| `marketplace.community.update_check` | rest | `POST /api/v1/harness/marketplace/community/update-check` | NEW over the engine installer | NEW | tenant admin (configuration) |
| `marketplace.community.update` | rest | `POST /api/v1/harness/marketplace/community/update` | NEW over the engine installer | NEW | tenant admin (configuration) |
| `marketplace.community.uninstall` | rest | `POST /api/v1/harness/marketplace/community/uninstall` | NEW over the engine installer | NEW | tenant admin (configuration) |
| `plugins.community_gate.get` | rest | `GET /api/v1/harness/plugins/community-gate` | NEW over the gate file | NEW | tenant admin (configuration) |
| `plugins.community_gate.set` | rest | `POST /api/v1/harness/plugins/community-gate` | NEW over the gate file and the kernel's mount | NEW | tenant admin (configuration) |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `marketplace.list` | none | `{ marketplaces: [{ name, source, kind, plugins }], plugins: [{ plugin, marketplace, description, version, installed }], installed: [{ spec, scope, version, commit, enabled, install_path, present }], imports: [{ name, source, id, commit, added_at, skills }], scopes }` | `marketplace_not_configured` | `scopes` are the scopes an install may use here: `user`, and `project` and `local` when the host has a project |
| `marketplace.inspect` | `kind` *req* (`plugin` or `skills`); `ref` *req* | `{ kind, ref, name, version, source, commit, contents, skill_names }`; `contents` is `{ name, version, skills, commands, scripts, hooks, mcp, apps, agents }` | `marketplace_not_configured`, `marketplace_not_found`, `marketplace_needs_trust`, `marketplace_invalid`, `marketplace_source_not_allowed`, `marketplace_pin_mismatch`, `marketplace_unsupported_source`, `marketplace_git_failed`, `marketplace_already`, `marketplace_in_use` | fetches into a temporary folder and deletes it; `hooks`, `mcp`, `apps` and `agents` are what the bundle ships that this harness does not load |
| `marketplace.add` | `kind` *req*; `ref` *req* (a folder, `owner/repo` or a git URL; `plugin@marketplace` for a plugin); `scope` (`user`, `project` or `local`); `trusted` boolean = false | `{ kind, ref, name, message, changed }` | `marketplace_not_configured`, `marketplace_not_found`, `marketplace_needs_trust`, `marketplace_invalid`, `marketplace_source_not_allowed`, `marketplace_pin_mismatch`, `marketplace_unsupported_source`, `marketplace_git_failed`, `marketplace_already`, `marketplace_in_use` | a plugin or a skill repository without `trusted` is refused with `marketplace_needs_trust`, whose `details.contents` say what it ships |
| `marketplace.update` | `kind` *req*; `ref` *req* (the marketplace, the plugin spec or the import by name); `scope`; `trusted` boolean = false | `{ kind, ref, name, message, changed }` | as `marketplace.add` | a source pinned with `sha` does not move |
| `marketplace.remove` | `kind` *req*; `ref` *req*; `scope` | `{ kind, ref, name, message, changed }` | as `marketplace.add` | a marketplace with something installed from it is refused with `marketplace_in_use` |
| `marketplace.upload` | `name` *req* (query: the file name); the body is the zip's raw bytes | `{ ref, name, bytes }` | as `marketplace.add` | keeps a zip of skills (one the person chose, or a folder the app zipped) as a source: `ref` is then given to `marketplace.inspect` and `marketplace.add` with kind `skills`; the zip is read with limits and into a folder it cannot leave; one never imported is removed after a day; a policy that lists allowed sources must allow `upload:*` |
| `marketplace.set_enabled` | `ref` *req* (`plugin@marketplace`); `enabled` *req* boolean; `scope` | `{ kind, ref, name, message, changed }` | as `marketplace.add` | the most specific scope that names a plugin decides whether it is on; for `<id>@community` the install state decides, and enabling needs the community gate `allowed` |
| `plugins.catalogue.list` | `query` (text in the id, title, author, description or category) | `{ gate, items: [{ id, title, author, description, repo, category, installed, update_available, version, enabled, state, actions }] }` | `marketplace_not_configured`, `marketplace_invalid`, `marketplace_git_failed`, `marketplace_source_not_allowed` | read only: works while the gate is restricted; the list is empty when the host names no catalogue |
| `marketplace.community.inspect` | `id` *req*; `version` | `{ id, title, description, version, repo, capabilities, entry, sha256, files, state }` | `marketplace_not_configured`, `marketplace_not_found`, `marketplace_invalid`, `marketplace_source_not_allowed`, `marketplace_git_failed`, `marketplace_release_failed`, `marketplace_hash_mismatch`, `marketplace_manifest_invalid`, `community_restricted`, `invalid_input` | fetches and checks the release; keeps nothing |
| `marketplace.community.install` | `id` *req*; `version`; `sha256` (the approved hash: another hash is refused with `marketplace_hash_mismatch`); `trusted` boolean = false | `{ id, state, actions, changed, message, needs_trust }` | `marketplace_not_configured`, `marketplace_not_found`, `marketplace_invalid`, `marketplace_source_not_allowed`, `marketplace_git_failed`, `marketplace_release_failed`, `marketplace_hash_mismatch`, `marketplace_manifest_invalid`, `community_restricted`, `invalid_input` | without `trusted`, `needs_trust` is `{ version, repo, sha256, capabilities, hash_changed, capabilities_changed }` and nothing is kept; with it the plugin is kept and off |
| `marketplace.community.add_url` | `url` *req* (`https://github.com/owner/repo`, `github:owner/repo` or `owner/repo`); `version`; `sha256`; `trusted` boolean = false | `{ id, state, actions, changed, message, needs_trust }` | as `marketplace.community.install`, plus `marketplace_not_found` | installs from a repo the catalogue does not list; the id comes from the release `plugin.json`; same approval flow as install |
| `marketplace.community.update_check` | `id` *req* | as install, plus `latest` | `marketplace_not_configured`, `marketplace_not_found`, `marketplace_invalid`, `marketplace_source_not_allowed`, `marketplace_git_failed`, `marketplace_release_failed`, `marketplace_hash_mismatch`, `marketplace_manifest_invalid`, `community_restricted`, `invalid_input` | a new version, JS file or capability set makes the state `update_available` |
| `marketplace.community.update` | `id` *req*; `trusted` boolean = false | `{ id, state, actions, changed, message, needs_trust }` | `marketplace_not_configured`, `marketplace_not_found`, `marketplace_invalid`, `marketplace_source_not_allowed`, `marketplace_git_failed`, `marketplace_release_failed`, `marketplace_hash_mismatch`, `marketplace_manifest_invalid`, `community_restricted`, `invalid_input` | a new JS file hash or capability set needs a new approval; an enabled plugin is mounted again |
| `marketplace.community.uninstall` | `id` *req* | `{ id, state, actions, changed, message, needs_trust }` | `marketplace_not_configured`, `marketplace_not_found`, `marketplace_invalid`, `marketplace_source_not_allowed`, `marketplace_git_failed`, `marketplace_release_failed`, `marketplace_hash_mismatch`, `marketplace_manifest_invalid`, `community_restricted`, `invalid_input` | unmounts, then deletes the files and the record; allowed while the gate is restricted |
| `plugins.community_gate.get` | none | `{ gate }` (`restricted` or `allowed`) | none | the default is `restricted` |
| `plugins.community_gate.set` | `gate` *req* (`restricted` or `allowed`) | `{ gate }` | `invalid_input` | writes an audit fact of kind `community_gate`; restricted unmounts the community plugins now, allowed mounts the enabled ones (safe mode and the global kill still win) |

**Gaps.** None: all seven are thin over the host (`marketplaceList`, `marketplaceInspect`, `marketplaceAdd`, `marketplaceUpdate`, `marketplaceRemove`, `marketplaceUpload`, `marketplaceSetEnabled`).

### 4.18 MCP servers

The MCP servers the `mcp-servers` plugin declares and connects (docs/MCP.md): the settings screen lists them and a person connects or disconnects one. A server is shown by where it points (the URL without credentials or query, or the command) and never by a header, a variable or a token. Reading or changing them needs the configuration scope (`config:admin`).

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `mcp.servers.list` | rest | `GET /api/v1/harness/mcp/servers` | NEW over the `mcp` service | NEW | tenant admin (configuration) |
| `mcp.servers.connect` | rest | `POST /api/v1/harness/mcp/servers` | NEW over the `mcp` service | NEW | tenant admin (configuration) |
| `mcp.servers.disconnect` | rest | `POST /api/v1/harness/mcp/servers/{server_id}/disconnect` | NEW over the `mcp` service | NEW | tenant admin (configuration) |
| `mcp.servers.remove` | rest | `DELETE /api/v1/harness/mcp/servers/{server_id}` | NEW over the `mcp` service | NEW | tenant admin (configuration) |
| `mcp.session_servers.attach` | rest | `POST /api/v1/harness/sessions/{session_id}/mcp-servers` | NEW over the `mcp` service | NEW | session write (`sessions:write`) |
| `mcp.session_servers.detach` | rest | `DELETE /api/v1/harness/sessions/{session_id}/mcp-servers` | NEW over the `mcp` service | NEW | session write (`sessions:write`) |
| `mcp.servers.set_loading` | rest | `PATCH /api/v1/harness/mcp/servers/{server_id}` | NEW over the `mcp` service | NEW | tenant admin (configuration) |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `mcp.servers.list` | none | `{ items: McpServer[], next_cursor: null }`: `{ id, transport, target, origin, status, enabled, error, tools: [{ name, description, access }], connected_at }` | `mcp_not_configured` | `status` is `disabled`, `idle`, `connecting`, `connected` or `failed` (with `error`); `origin` is `config`, `user` or `bundle:<name>` |
| `mcp.servers.connect` | `server_id` *req* (lowercase words joined by hyphens); `url`; `headers` (name to value); `trust_annotations` boolean = false | `McpServer` | `mcp_not_configured`, `mcp_server_invalid`, `mcp_server_refused`, `mcp_connect_failed` | `url` is needed for a server not declared yet; a declared server is connected as it is. A header that carries a secret must be a reference (`secret:env:NAME`), never the value. A person may connect only an http server (a command is declared in the plugins file or shipped by a bundle); the deployment's policy may restrict the URLs. A server that does not connect stays declared as `failed` and the error says why |
| `mcp.servers.disconnect` | `server_id` *req* | `McpServer` | `mcp_not_configured`, `mcp_server_not_found` | its tools leave the `tools` registry; the server stays declared |
| `mcp.servers.remove` | `server_id` *req* | `{ version }`: the tombstone version, null when no history is kept | `mcp_not_configured`, `mcp_server_not_found`, `mcp_server_refused`, `version_record_failed` | the tombstone is recorded before the server is removed; only a server a person connected; one of the plugins file or a bundle is refused (disconnect it) |
| `mcp.servers.set_loading` | `server_id` *req*; `loading` *req* (`always` or `on_demand`) | `McpServer` | `mcp_not_configured`, `mcp_server_not_found` | how the server's tools reach the model: always sent, or loaded on demand; kept across restarts and in force from the next turn |
| `mcp.session_servers.attach` | `session_id` *req*; `servers` *req* (at most 16): `{ name, url, headers, command, args, env, cwd }`, exactly one of `url` or `command` | `{ items: McpServer[], next_cursor: null }`, one per server, `origin` `session:<id>` | `mcp_not_configured`, `mcp_server_invalid`, `mcp_server_exists`, `session_not_found` | the client's own servers (an editor over ACP), connected for this session only: not kept, no history, no URL policy; ids are `acp-<short session id>-<name>`; header and env values are held for the session and never shown. A server that does not connect comes back `failed`, the attach still succeeds |
| `mcp.session_servers.detach` | `session_id` *req* | `{ removed: string[] }`: the ids | `mcp_not_configured`, `session_not_found` | disconnects and forgets every server of the session; deleting the session does the same |

**Gaps.** None: thin over the host (`listMcpServers`, `connectMcpServer`, `disconnectMcpServer`, `removeMcpServer`).

### 4.19 Workspace folders

The folders a person gave the model's file tools besides each session's own (docs/PLUGINS.md, "Folders you add"): one list for every session, kept by the host in a file. Reading it needs view, changing it the right to write sessions; letting the model write in a folder without asking (`full` access) is an operator's.

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `workspace.folders.list` | rest | `GET /api/v1/harness/workspace/folders` | NEW | NEW | view |
| `workspace.folders.add` | rest | `POST /api/v1/harness/workspace/folders` | NEW | NEW | none (the caller owns what it creates); `full` access: operator |
| `workspace.folders.remove` | rest | `DELETE /api/v1/harness/workspace/folders` | NEW | NEW | none (the caller owns what it creates) |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `workspace.folders.list` | none | `{ items: WorkspaceFolder[], next_cursor: null }`: `{ path, access, project? }` | `workspace_folders_not_configured` | `access` is `ask` or `full`; `project` is `{ id, kind }` (`coding` or `folder`) when the folder is in a project |
| `workspace.folders.add` | `path` *req* (an absolute path); `access` (`ask` or `full`) = ask | `WorkspaceFolder` (with `project: { id, kind }` when one was made or found) | `workspace_folders_not_configured`, `workspace_folder_invalid`, `workspace_folder_forbidden` | the folder must exist; a whole drive and a folder that holds keys by its name (`.ssh`, `.aws`, `.git` ...) are refused; adding one that is given already changes its access; the folder is also made a project (`coding` when it holds git, else `folder`; none new when it is already in one; a project failure never fails the add); `full` is refused to a caller who is not an operator |
| `workspace.folders.remove` | `path` *req* (as listed) | `{}` | `workspace_folders_not_configured`, `workspace_folder_not_found` | the next tool call cannot reach the folder; its project stays |

**Gaps.** None: thin over the host (`listWorkspaceFolders`, `addWorkspaceFolder`, `removeWorkspaceFolder`).

### 4.20 Operation prompts

The prompts of the operations (the title, the summaries, the facts, the memory judge, the decide call ... : `op_<operation>`, config/prompts/README.md) a person may replace: one `op_<operation>.md` file each in the host's prompts folder (`promptsDir`, `AGENT_HARNESS_PROMPTS_DIR`), read by the `prompts` directory plugin. The ids are the shared list `OPERATION_PROMPT_IDS` of the core operations table. All four are a tenant admin's (configuration).

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `prompts.list` | rest | `GET /api/v1/harness/prompts` | NEW | NEW | tenant admin (configuration) |
| `prompts.get` | rest | `GET /api/v1/harness/prompts/{id}` | NEW | NEW | tenant admin (configuration) |
| `prompts.set` | rest | `PUT /api/v1/harness/prompts/{id}` | NEW | NEW | tenant admin (configuration) |
| `prompts.reset` | rest | `DELETE /api/v1/harness/prompts/{id}` | NEW | NEW | tenant admin (configuration) |
| `system_prompt.get` | rest | `GET /api/v1/harness/system_prompt` | NEW over `getSystemPrompt()` | NEW | tenant admin (configuration) |
| `system_prompt.set` | rest | `PUT /api/v1/harness/system_prompt` | NEW over `setSystemPrompt()` | NEW | tenant admin (configuration) |
| `system_prompt.reset` | rest | `DELETE /api/v1/harness/system_prompt` | NEW over `resetSystemPrompt()` | NEW | tenant admin (configuration) |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `prompts.list` | none | `{ items: PromptListed[], next_cursor: null }`: `{ id, description, parameters: [{ name, required, description }], overridden, refused, version }` | `prompts_not_configured` | `version` is the latest version of the prompt in the history, 0 when the built-in runs and no override was recorded, null when no history is kept;  `overridden`: a file for the prompt is in the folder (good or not); `refused`: the message that says why that file is refused (the previous prompt keeps running), else `null`; `description` and `parameters` are those of the prompt that runs now |
| `prompts.get` | `id` *req* | `PromptDetail`: `{ id, builtin: { description, template, parameters }, current: { description, template, parameters }, overridden, file_text, refused, version }` | `prompt_not_found`, `prompts_not_configured` | `current` is what runs now (the last good override while a bad edit is refused, else the built-in); `file_text` is the override file exactly as it is, or the built-in written as a file when there is none |
| `prompts.set` | `id` *req*; `text` *req* (the whole file: front matter and body); `expected_revision` (the `content_hash` of the version the caller read); `note` (500 characters) | `PromptDetail`, whose `version` is the version this write recorded (null when no history is kept), and `history` (`skipped_too_large`) | `prompt_not_found`, `prompt_invalid`, `prompts_not_configured`, `version_conflict` | a file that hashes differently from `expected_revision` is `version_conflict` and nothing is written (left out, the last write wins);  checked with the plugin's own `parsePromptFile` and `checkPrompt` before anything is written; a refused text is `prompt_invalid` with the refusal as its message and the file is untouched; written atomically (temporary file, rename); the next call of the operation uses it |
| `prompts.reset` | `id` *req* | `PromptDetail`, whose `version` is the tombstone version recorded (null when no history is kept) | `prompt_not_found`, `prompts_not_configured`, `version_record_failed` | records the tombstone first (a failed record refuses the reset), then removes the override file (none is no error): the built-in runs again |
| `system_prompt.get` | none | `builtin`, `replacement` (null: no file), `addition` (null: no file), `effective` (the text the model gets), `writable` (a system prompt folder is set), `revision` (a hash of the two files), `versions` (the last 8: `version`, `at`, `source`, `replacement`, `addition`, newest first) | none | reads the shipped file and the two files of the system prompt folder (`system_prompt.md` replaces the shipped text, `system_prompt.append.md` is added after it); works with no folder (`writable` false) |
| `system_prompt.set` | `replacement` (the whole prompt; null or blank removes the file), `addition` (text added after; null or blank removes the file), `expected_revision` (the `revision` the caller read) | the `system_prompt.get` object | `system_prompt_not_configured`, `system_prompt_too_large`, `system_prompt_invalid`, `version_conflict` | a key left out stays as it is; a text above 64 KiB is `system_prompt_too_large` and nothing is written; a `revision` that differs is `version_conflict`; written atomically (temporary file, rename) and never through a link or a folder of the file's name (`system_prompt_invalid`); adds a version to `versions` when a text changed (the last 8 are kept in `system_prompt.history.json`); publishes `system_prompt.changed`; every session reads the files at its next message, which costs one cold turn |
| `system_prompt.reset` | none | the `system_prompt.get` object | `system_prompt_not_configured`, `system_prompt_invalid` | removes the replacement file (none is no error); the built-in prompt runs again and the addition file stays |

**Gaps.** None: thin over the host (`listPrompts`, `getPrompt`, `setPrompt`, `resetPrompt`).

### 4.21 Operations

The table of the core (`packages/core/src/operations/Names.ts`) described for a client: the six aspects (`title`, `memory`, `decisions`, `permission`, `summaries`, `catalogue`) and their operations, so a UI or a script draws and checks the operation settings from data and keeps no copy of the table. The runs of a session are `sessions.operations.*` ([4.2](#42-sessions)).

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `operations.catalogue` | rest | `GET /api/v1/harness/operations/catalogue` | NEW (`operationsCatalogue`) | NEW | any caller |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `operations.catalogue` | none | `OperationCatalogue`: `{ endpoint_kinds, aspects }`; an aspect is `{ id, title, description, options_schema, operations }`; an operation is `{ id, aspect, operation, prompt_id, endpoints, implemented_endpoints, default_executors, enabled_by_default, inherits_aspect_options, default_settings, options_schema, option_defaults, prompt_parameters }` | | `id` is `<aspect>.<operation>`, the operation's name in events, runs and its purpose in the usage ledger; `endpoints` are the kinds it may run on and `implemented_endpoints` the kinds a call runs on now (`chat`); `default_executors` is the chain in force when no layer sets one; `options_schema` is the JSON Schema of the options (the aspect's, and each operation's own); `prompt_parameters` are the `{ name, required }` of the prompt `prompt_id` |

### 4.22 Model catalogue

The three lists of the model catalogue (models, providers, links) and the labs, read and edited through the user layer (`models.user.yaml`, [MODELS.md](../MODELS.md), [MODELS_EDITING_PLAN.md](MODELS_EDITING_PLAN.md)). `models.*` ([4.8](#48-models-and-cost)) lists what can be called now; these methods list every row, a hidden or a broken one too. All three are a tenant admin's (configuration).

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `model_catalogue.read` | rest | `GET /api/v1/harness/model_catalogue` | NEW (`modelCatalogueRead`) | NEW | tenant admin (configuration) |
| `model_catalogue.apply` | rest | `POST /api/v1/harness/model_catalogue/apply` | NEW (`modelCatalogueApply`) | NEW | tenant admin (configuration) |
| `model_catalogue.test` | rest | `POST /api/v1/harness/model_catalogue/test` | NEW (`modelCatalogueTest`) | NEW | tenant admin (configuration) |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `model_catalogue.read` | `kind` (`model`, `provider`, `link`, `lab`); `id` (with `kind`) | `{ labs, models, providers, links }`: each a list of rows `{ kind, id, fields, origin, hidden, enabled, refused, inherited? }` | `models_not_configured` | `fields` are the merged fields (snake_case keys as in the YAML files, not converted); `origin` is `shipped`, `user` or `patched`; `refused` says why a row cannot be used, else `null`; `inherited` (links only) maps a field path to the layer its value comes from: `model`, `provider_default`, `link` or `user` |
| `model_catalogue.apply` | `ops` *req* (at least one edit: a kind, a verb, the row id and a `patch`; the verbs are `upsert` (merge `patch` into the user layer), `unset` (`patch` names the keys to clear, their values null), `hide` or `reset` (drop the user layer's change of the row) | `{ rows }`: the rows touched, in the shape of `read` | `model_invalid`, `models_not_configured` | all or none: every row is checked before the file is written (atomically); a refusal is `model_invalid` with a message per row in the detail, and anything that looks like a key where a credential reference belongs is refused |
| `model_catalogue.test` | exactly one of `provider`, `link` (an id as `read` gives it) | `{ ok, latency_ms, checks: [{ name, ok, detail }] }` | `model_invalid`, `models_not_configured` | the connection only: never a model call, no tokens (Ollama: the tags endpoint, and the model installed for a link; Bedrock: the credential chain and the region's endpoint); a target that is not exactly one, or not a row, is `model_invalid` |

**Gaps.** None: thin over the host (`modelCatalogueRead`, `modelCatalogueApply`, `modelCatalogueTest`).

### 4.23 Version history

The history of the four file-backed kinds (`agent`, `prompt`, `skill`, `mcp_server`): one append-only list of full versions per document, kept beside the files (the plan is [VERSION_HISTORY_AND_PICKERS_PLAN.md](VERSION_HISTORY_AND_PICKERS_PLAN.md)). Keys: an agent `<scope>:<slug>`, a prompt `op_<operation>`, a skill its name, an MCP server its id. The history is host-wide (no tenant). The six methods are a tenant admin's (configuration): the stored content carries instructions, skill bodies and MCP specs, so a history endpoint returns stored content to a ConfigAdmin caller. Kinds and sources are `DocumentKind` and `VersionSource` of `@agent-harness/protocol`. A host without a database answers `versions_not_configured`.

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `versions.keys` | rest | `GET /api/v1/harness/versions/{kind}` | NEW over `versionKeys` | NEW | tenant admin (configuration) |
| `versions.list` | rest | `GET /api/v1/harness/versions/{kind}/{key}` | NEW over `listVersions` | NEW | tenant admin (configuration) |
| `versions.get` | rest | `GET /api/v1/harness/versions/{kind}/{key}/{version}` | NEW over `getVersion` | NEW | tenant admin (configuration) |
| `versions.diff` | rest | `GET /api/v1/harness/versions/{kind}/{key}/diff` | NEW over `diffVersions` | NEW | tenant admin (configuration) |
| `versions.restore` | rest | `POST /api/v1/harness/versions/{kind}/{key}/{version}/restore` | NEW over `restoreVersion` | NEW | tenant admin (configuration) |
| `versions.purge` | rest | `DELETE /api/v1/harness/versions/{kind}/{key}/{version}` | NEW over `purgeVersion` | NEW | tenant admin (configuration) |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `versions.keys` | `kind` *req* (the path); `prefix`; `cursor`; `limit` | `{ items: [{ key, latest_version, deleted, updated_at }], next_cursor }` | `version_kind_unsupported`, `versions_not_configured` | `deleted`: the latest version is a tombstone (the document can be restored) |
| `versions.list` | `kind` *req*, `key` *req* (the path); `cursor`; `limit` | `{ items: [{ kind, key, version, content_hash, parent_version, restored_from, renamed_from, author, source, note, redacted, purged, created_at }], next_cursor }` | `version_kind_unsupported`, `versions_not_configured` | newest first, never the content |
| `versions.get` | `kind` *req*, `key` *req*, `version` *req* (the path: a number or `latest`) | a summary of the list with `content` (`verbatim`: keys as the kind spells them; null for a tombstone or a purged version) | `version_not_found`, `version_kind_unsupported`, `versions_not_configured` | |
| `versions.diff` | `kind` *req*, `key` *req* (the path); `from` (a number, `latest` or, for a prompt, `builtin`) = `to` minus one; `to` = `latest` | `{ from, to, identical, changes: [{ path, op, before, after }], text: [{ path, hunks: [{ old_start, old_lines, new_start, new_lines, lines }] }] }` | `version_not_found`, `version_kind_unsupported`, `versions_not_configured` | `op` is `add`, `remove` or `replace`; `text` holds the line hunks of text values; either direction |
| `versions.restore` | `kind` *req*, `key` *req*, `version` *req* (the path); `expected_version` (the latest the caller saw); `note` (500 characters) | `{ restored_from, version, changed }`: `version` is a summary of the new version | `version_not_found`, `version_kind_unsupported`, `versions_not_configured`, `version_conflict`, `agent_read_only`, `agent_invalid`, `agent_exists`, `prompt_invalid`, `mcp_server_refused`, `mcp_server_invalid`, `mcp_not_configured`, `agents_not_configured`, `prompts_not_configured` | re-applies the old content through the kind's own write path (its checks run again) and appends a NEW version (`source: restore`, `restored_from`); a restore equal to the latest is `changed: false`; a stale `expected_version` or a file changed on disk since is `version_conflict`; a redacted version is refused with `version_kind_unsupported`; the kind's own refusal is returned and nothing is written |
| `versions.purge` | `kind` *req*, `key` *req*, `version` *req* (the path: a number) | `{ purged }` | `version_not_found`, `version_kind_unsupported`, `versions_not_configured`, `invalid_input` | hard-deletes the content of one version (the row stays, `purged: true`); the latest version is refused with `invalid_input` |

**Gaps.** None: thin over the host (`versionKeys`, `listVersions`, `getVersion`, `diffVersions`, `restoreVersion`, `purgeVersion`). The session and session-type settings history is not here (it keeps its own tables and routes).

### 4.24 Projects

A project is a named folder under the projects base (`projects` option, `AGENT_HARNESS_PROJECTS_DIR`, else `projects` in the working directory) that holds one or many repos: existing folders linked in place, probed with git (docs/PROJECTS.md). Its kind is `coding` when a repo is git, else `folder`. A project belongs to the caller that made it (`owner_id`) and to the host's tenant; the access policy (`canProject`) decides who may view and who may change it. A project the caller may not view is `project_not_found`.

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `projects.create` | rest | `POST /api/v1/harness/projects` | NEW | NEW | none (the caller owns what it creates) |
| `projects.add` | rest | `POST /api/v1/harness/projects/add` | NEW | NEW | none (the caller owns what it creates) |
| `projects.get` | rest | `GET /api/v1/harness/projects/{project_id}` | NEW | NEW | view (a project) |
| `projects.orchestrator.ensure` | rest | `POST /api/v1/harness/projects/{project_id}/orchestrator` | `ensureProjectOrchestrator` | EXISTS | project view and session view/run for reuse; project admin for creation; token `sessions:write` |
| `projects.list` | rest | `GET /api/v1/harness/projects` | NEW | NEW | view (a project) |
| `projects.summaries` | rest | `GET /api/v1/harness/project-summaries` | NEW | NEW | view (a project) |
| `projects.folders.shared` | rest | `GET /api/v1/harness/projects/folders/shared` | NEW | NEW | view (a project) |
| `projects.update` | rest | `PATCH /api/v1/harness/projects/{project_id}` | NEW | NEW | admin (a project) |
| `projects.remove` | rest | `DELETE /api/v1/harness/projects/{project_id}` | NEW | NEW | admin (a project) |
| `projects.repos.list` | rest | `GET /api/v1/harness/projects/{project_id}/repos` | NEW | NEW | view (a project) |
| `projects.repos.add` | rest | `POST /api/v1/harness/projects/{project_id}/repos` | NEW | NEW | admin (a project) |
| `projects.repos.inspect` | rest | `POST /api/v1/harness/projects/{project_id}/repos/inspect` | NEW | NEW | admin (a project) |
| `projects.repos.remove` | rest | `DELETE /api/v1/harness/projects/{project_id}/repos/{repo_id}` | NEW | NEW | admin (a project) |
| `projects.repos.redetect` | rest | `POST /api/v1/harness/projects/{project_id}/repos/{repo_id}/redetect` | NEW | NEW | admin (a project) |
| `projects.people.list` | rest | `GET /api/v1/harness/projects/{project_id}/people` | NEW | NEW | view (a project) |
| `projects.people.add` | rest | `POST /api/v1/harness/projects/{project_id}/people` | NEW | NEW | admin (a project) |
| `projects.people.remove` | rest | `DELETE /api/v1/harness/projects/{project_id}/people/{person}` | NEW | NEW | admin (a project) |
| `projects.workspaces.create` | rest | `POST /api/v1/harness/projects/{project_id}/workspaces` | NEW | NEW | admin (a project) |
| `projects.workspaces.list` | rest | `GET /api/v1/harness/projects/{project_id}/workspaces` | NEW | NEW | view (a project) |
| `projects.workspaces.setup_approve` | rest | `POST /api/v1/harness/projects/{project_id}/workspaces/setup/approve` | NEW | NEW | admin (a project) |
| `projects.workspaces.recreate` | rest | `POST /api/v1/harness/projects/{project_id}/workspaces/{name}/recreate` | NEW | NEW | admin (a project) |
| `projects.workspaces.status` | rest | `GET /api/v1/harness/projects/{project_id}/workspaces/status` | NEW | NEW | view (a project) |
| `projects.workspaces.lineage` | rest | `GET /api/v1/harness/projects/{project_id}/workspaces/lineage` | NEW | NEW | view (a project) |
| `projects.workspaces.remove` | rest | `DELETE /api/v1/harness/projects/{project_id}/workspaces/{name}` | NEW | NEW | admin (a project) |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `projects.create` | `name` *req*; `repos` (absolute paths of existing folders, in order) | `ProjectDetail`: a `Project` with `repos: ProjectRepo[]` | `project_path_invalid`, `project_repo_duplicate` | the folder `<base>/<slug>` is made with `workspaces`, `repos` and `scratch` inside; a refused path leaves nothing behind; the slug comes from the name and a taken one gets `-2`, `-3` |
| `projects.add` | `path` *req* (an absolute path) | `ProjectDetail` | `project_path_invalid` | one call: a project named for the folder, with that folder as its one repo |
| `projects.get` | none (`project_id` in the path: the id or the slug) | `ProjectDetail` | `project_not_found` | |
| `projects.orchestrator.ensure` | `project_id` *req* (the path: id or slug) | `{ session: Session, created: boolean }` | `project_not_found`, `project_forbidden`, `project_conflict`, `agent_not_found`, `agent_unresolved`, `session_settings_forbidden`, `session_being_made` | reuses an accessible active root project chat bound to the primary Orchestrator; otherwise creates a real session and root timeline with agent/project bindings, idempotently per project/caller; no provider turn; preserves existing identities and titles |
| `projects.list` | none | `{ items: Project[], next_cursor: null }`, oldest first | none | only the projects the caller may view |
| `projects.summaries` | none | `{ items: ProjectSummary[], next_cursor: null }`, in the order of `projects.list` | none | `project_id`, `repos` (`name`, `path`, `kind`), `session_count` and `open_session_count` (top-level chats), `last_active_at` (null with none) |
| `projects.folders.shared` | `exclude_project_id` (a project id or slug whose folders are left out) | `{ items: SharedFolder[], next_cursor: null }` | none | `path` (the first spelling), `projects` (`id`, `name`; two or more, in the order of `projects.list`); a project counts once per folder; only projects the caller may view count |
| `projects.update` | `name`; `kind` (`folder`, `coding` or null); `tracker` (`{ provider, host, project }` or null); `expected_updated_at` | `ProjectDetail` | `project_not_found`, `project_forbidden`, `project_conflict` | the slug and folder stay on rename; `kind` pins a kind (null removes the pin); `tracker` pins the issue tracker of the project the same way (`ProjectDetail.tracker`), and the two pins are independent; `expected_updated_at` is the `updated_at` the caller read: another write since is `project_conflict` (409); left out, the stored one |
| `projects.remove` | none | `{}` | `project_not_found`, `project_forbidden` | removes the row and the folder the engine made (only inside the base); a linked repo is never touched |
| `projects.repos.list` | none | `{ items: ProjectRepo[], next_cursor: null }`, in order | `project_not_found` | |
| `projects.repos.add` | `path` (an absolute path); `url` (https, ssh, `user@host:path` or an absolute local path); `name` | `ProjectRepo` | `project_not_found`, `project_forbidden`, `project_path_invalid`, `project_url_invalid`, `project_clone_failed`, `project_repo_duplicate` | exactly one of `path` (link a folder in place) or `url` (git clones it into `<project>/repos/<name>`, source `cloned`; no credential is echoed in an error); probed with git; the same path, a subfolder of a repo's top level and a linked worktree of it are duplicates; the name defaults to the folder's (a taken default gets a number, a taken given name is refused); the project's kind is recomputed |
| `projects.repos.inspect` | `path` *req* (an absolute path) | `ProjectRepoInspection`: `{ path, kind, name, git_root, branch, already_linked }` | `project_not_found`, `project_forbidden`, `project_path_invalid` | read-only preflight for a repo link, with the canonical requested folder path; `git_root` reports Git metadata but never widens the path; detects the same duplicate cases as Add; contains no remote details; project admin access matches Add |
| `projects.repos.remove` | `force` (the id or the name is in the path) | `{}` | `project_not_found`, `project_forbidden`, `project_repo_not_found`, `project_repo_dirty` | a linked folder is never touched; a clone under the project's `repos` folder is deleted, a dirty one is refused unless `force`; the project's kind is recomputed |
| `projects.repos.redetect` | none | `ProjectRepo` | `project_not_found`, `project_forbidden`, `project_repo_not_found`, `project_path_invalid` | probes again: a folder that became a git working tree is `git` now |
| `projects.people.list` | none | `{ items: ProjectPerson[], next_cursor: null }` | `project_not_found` | the owner is implicit and is not a row |
| `projects.people.add` | `person` *req*; `role` (`owner`, `editor` or `viewer`; default `viewer`) | `ProjectPerson`: `{ project_id, person, role }` | `project_not_found`, `project_forbidden`, `project_owner_required` | adds or changes a role: a viewer reads, an editor reads and changes; the project's owner cannot be added as a person |
| `projects.people.remove` | none (`person` in the path) | `{}` | `project_not_found`, `project_forbidden`, `project_owner_required` | a person who is not listed is a no-op; the owner cannot be removed |
| `projects.workspaces.create` | `name` *req*; `repos` (names or ids; default all); `branch` (default the name, made git-safe); `base` (pinned to a commit; default the default branch of the repo, then HEAD); `include_folders` (default true); `shared_directories` (gitignored folders linked into each new worktree); `setup` (a command; never run by the backend) | `WorkspaceCreated`: `{ name, path, repos: [{ name, kind, path, branch, mode, created, base, setup, warnings }] }` (`base`: the ref the new branch started from, null for a link, a reused branch or an existing worktree; `warnings`: what the `.worktreeinclude` copy and the shared directory links could not do) | `project_not_found`, `project_forbidden`, `project_repo_not_found`, `workspace_name_invalid`, `path_too_long`, `base_missing` | makes the task folder `<project>/workspaces/<name>/`: a git worktree per git repo on the branch and a link per folder repo (`mode`: `worktree`, `linked`, `marker` or `skipped`); idempotent, only what is missing is made (`created: false` for the rest); `setup` is judged once per worktree this call made: `setup: { state, command, hash }` per repo, `state` is `none`, `approved`, `needs_approval` or `refused` (an empty command); the backend never runs it |
| `projects.workspaces.list` | none | `{ items: Workspace[], next_cursor: null, external: [{ repo, path, branch\|null, head, detached, locked, prunable, main, bare }], warnings: string[] }`: `{ name, path, repos: [{ name, kind, path, branch, dirty, unmerged }], dirty, unmerged, sessions }` | `project_not_found` | read from disk and `git worktree list`; `sessions` are the ids of the sessions bound to the folder that are not closed; `external` holds the git worktrees of the project's git repos that are not the main checkout and not under `workspaces/`; a repo that fails to list adds one line to `warnings` and no row |
| `projects.workspaces.setup_approve` | `repo` *req*; `command` *req* | `{ repo, hash }` | `project_not_found`, `project_forbidden`, `project_repo_not_found` | stores the sha256 hex of the trimmed command for the project and repo; idempotent |
| `projects.workspaces.recreate` | none (the name is in the path) | `WorkspaceCreated` | `project_not_found`, `project_forbidden`, `workspace_name_invalid`, `worktree_not_found`, `path_too_long` | re-adds the worktrees of a missing task folder on their recorded branches through the create path; a ready folder is a no-op (`created: false`) |
| `projects.workspaces.status` | `name` (one task folder); `refresh` (read git now) | `{ items: WorkspaceStatus[], next_cursor: null }`: `{ name, phase, freshness, repos: [{ name, branch, head_id, dirty_count, ahead, behind, base }] }` | `project_not_found`, `workspace_name_invalid`, `worktree_not_found` | the host's watched snapshot; `freshness` is `live` or `cached`; `ahead` and `behind` are local against `base`; a change is announced by `task_folder.changed` |
| `projects.workspaces.lineage` | none | `{ items: WorkspaceLineage[], next_cursor: null }`: the lineage rows of the project, oldest first | `project_not_found` | which parent (a task folder or a session) made which child task folder, how, and who asked; a row is kept when the parent is removed |
| `projects.workspaces.remove` | `force` (the name is in the path) | `{ repos: [{ repo, branch: { name, deleted } \| { name, kept, reason } }] }` | `project_not_found`, `project_forbidden`, `workspace_name_invalid`, `worktree_not_found`, `worktree_dirty`, `worktree_unmerged`, `worktree_at_risk`, `protected_path`, `worktree_in_use` | removes the worktrees, the links and the empty folder; ignored files with no copy in the main checkout are `worktree_at_risk` (409), overridden by `force`; a protected path (a repo, a drive root, the home folder) is `protected_path` (422), never overridden; a detached HEAD is kept as `preserved/<name>`; uncommitted files are `worktree_dirty` (409) and unmerged commits `worktree_unmerged` (409), both overridden by `force`; a folder a live session works in is `worktree_in_use` (409), never overridden |

**Views (people).** `ProjectPerson`: `{ project_id, person, role }`; `role` is `owner`, `editor` or `viewer` (`ProjectRole`).

**Views (task folders).** `Workspace`: `{ name, path, repos: WorkspaceRepo[], dirty, unmerged, sessions }`; `WorkspaceRepo`: `{ name, kind, path, branch, dirty, unmerged }`; `WorkspaceCreated`: `{ name, path, repos: WorkspaceCreatedRepo[] }`.

**Views.** `Project`: `{ id, tenant, owner_id, name, slug, kind, root_path, created_at, updated_at }`. `ProjectRepo`: `{ project_id, id, name, path, source (linked or cloned), kind (git or folder), position, detected, created_at }`; `detected` is null for a plain folder, else `{ git_root, branch, default_branch, remotes: [{ name, url, host, owner, repo, forge }], probe?, warning? }` (`probe` is `git`, or `marker` when git could not run and the data was read from the `.git` files, then `warning` says why; absent on a record made before: read as `git`) where `forge` is `github`, `gitlab`, `bitbucket` or null.

**Gaps.** None: thin over the host (`createProject`, `addProject`, `getProject`, `listProjects`, `updateProject`, `removeProject`, `listProjectRepos`, `addProjectRepo`, `removeProjectRepo`, `redetectProjectRepo`, `createProjectWorkspace`, `listProjectWorkspaces`, `removeProjectWorkspace`).

### 4.25 Issues

An issue (the app's task) is a unit of work on a project: a state, an assignee, labels and an append-only log (docs/ISSUES.md). A board is a query: the issues of a project, or the subset of one chat (`session_id`). Access is the project's: an issue of a project the caller may not view is `issue_not_found`; one it may view and not change is `project_forbidden`.

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `issues.create` | rest | `POST /api/v1/harness/issues` | NEW | NEW | admin (a project) |
| `issues.get` | rest | `GET /api/v1/harness/issues/{issue_id}` | NEW | NEW | view (an issue's project) |
| `issues.list` | rest | `GET /api/v1/harness/issues` | NEW | NEW | view (a project) |
| `issues.update` | rest | `PATCH /api/v1/harness/issues/{issue_id}` | NEW | NEW | admin (an issue's project) |
| `issues.comment` | rest | `POST /api/v1/harness/issues/{issue_id}/comments` | NEW | NEW | admin (an issue's project) |
| `issues.events` | rest | `GET /api/v1/harness/issues/{issue_id}/events` | NEW | NEW | view (an issue's project) |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `issues.create` | `title` *req* (200); `body` (20000); `project_id` or `session_id` (one is needed; with a session it must be the chat's project); `parent_id`; `assignee` `{ kind, ref }`; `labels` (20, each 50); `position`; `external_ref` | `Issue` | `issue_invalid`, `project_not_found`, `project_forbidden` | `open`; the number is the next of the project |
| `issues.get` | none (`issue_id` in the path) | `Issue` | `issue_not_found` | |
| `issues.list` | `project_id` or `session_id`; `state`; `assignee` (`person:<id>` or `agent:<name>`); `label`; `cursor`; `limit` (1 to 200, default 50) | `{ items: Issue[], next_cursor }`, by `position` then `number` | `issue_invalid`, `project_not_found`, `invalid_cursor`, `invalid_input` | |
| `issues.update` | `state`; `close_reason` (`completed`, `not_planned`, `duplicate`); `assignee` (null removes); `labels` (the whole set); `title`; `body`; `position`; `expected_updated_at` | `Issue` | `issue_not_found`, `issue_invalid`, `issue_transition_invalid`, `issue_review_required`, `issue_conflict`, `project_forbidden` | the transition table of docs/ISSUES.md; an agent closing an `in_review` task while `delegation.review` is `reviewer` is `issue_review_required` (a person is not refused); `closed` needs a reason, no other state takes one; leaving `closed` is a `reopened` event; `expected_updated_at` is the `updated_at` the caller read: another write since is `issue_conflict` (409) |
| `issues.comment` | `text` *req* (10000) | `IssueEvent` | `issue_not_found`, `issue_invalid`, `project_forbidden` | |
| `issues.events` | none | `{ items: IssueEvent[], next_cursor }`, oldest first | `issue_not_found` | |

**Views.** `Issue`: `{ id, tenant, project_id, session_id, parent_id, number, title, body, state, close_reason, assignee_kind, assignee_ref, created_by_kind, created_by_ref, external_ref, position, labels, links, created_at, updated_at, closed_at }`. `IssueLink`: `{ role (origin, worker, reviewer), session_id, turn_id, job_id, agent_ref, created_at }`, oldest first, `[]` for an old issue. `IssueEvent` (`kind` includes `linked`): `{ id, issue_id, seq, kind, actor_kind, actor_ref, data, created_at }`.

**Gaps.** None: thin over the host (`createIssue`, `getIssue`, `listIssues`, `updateIssue`, `commentIssue`, `listIssueEvents`).

### 4.25b Plugin data

The public API of the collections plugins declare (docs/PLUGIN_DATA.md). The collection is a path segment, so a hot-loaded plugin needs no new method. A collection is served only when its plugin set `api` to `read` or `read_write` and the user allowed it (`apiAllow` of the `data` plugin); any other is `plugin_data_not_found`. The methods call the same `PluginCollection` service plugin code calls. `data` is the plugin's own JSON: it is not case-mapped. Every method also works as a WebSocket request.

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `plugin_data.openapi` | rest | `GET /api/v1/harness/plugin-data/openapi.json` | NEW | NEW | view (plugin data) |
| `plugin_data.collections` | rest+ws | `GET /api/v1/harness/plugin-data`, `GET /api/v1/harness/plugin-data/{plugin}` | NEW | NEW | view (plugin data) |
| `plugin_data.schema` | rest+ws | `GET /api/v1/harness/plugin-data/{plugin}/{collection}/schema` | NEW | NEW | view (plugin data) |
| `plugin_data.list` | rest+ws | `GET /api/v1/harness/plugin-data/{plugin}/{collection}/records` | NEW | NEW | view (plugin data) |
| `plugin_data.query` | rest+ws | `POST /api/v1/harness/plugin-data/{plugin}/{collection}/records/query` | NEW | NEW | view (plugin data) |
| `plugin_data.get` | rest+ws | `GET /api/v1/harness/plugin-data/{plugin}/{collection}/records/{id}` | NEW | NEW | view (plugin data) |
| `plugin_data.create` | rest+ws | `POST /api/v1/harness/plugin-data/{plugin}/{collection}/records` | NEW | NEW | run (plugin data) |
| `plugin_data.update` | rest+ws | `PATCH /api/v1/harness/plugin-data/{plugin}/{collection}/records/{id}` | NEW | NEW | run (plugin data) |
| `plugin_data.delete` | rest+ws | `DELETE /api/v1/harness/plugin-data/{plugin}/{collection}/records/{id}` | NEW | NEW | run (plugin data) |
| `plugin_data.batch` | rest+ws | `POST /api/v1/harness/plugin-data/{plugin}/{collection}/records/batch` | NEW | NEW | run (plugin data) |
| `plugin_data.files.put` | rest | `PUT /api/v1/harness/plugin-data/{plugin}/{collection}/records/{id}/files/{field}` | NEW | NEW | run (plugin data) |
| `plugin_data.files.get` | rest | `GET /api/v1/harness/plugin-data/{plugin}/{collection}/records/{id}/files/{field}` | NEW | NEW | view (plugin data) |
| `plugin_data.files.delete` | rest | `DELETE /api/v1/harness/plugin-data/{plugin}/{collection}/records/{id}/files/{field}` | NEW | NEW | run (plugin data) |
| `plugin_data.vector_search` | rest+ws | `POST /api/v1/harness/plugin-data/{plugin}/{collection}/records/search` | NEW | NEW | view (plugin data) |
| `plugin_data.reactions.create` | rest+ws | `POST /api/v1/harness/plugin-data/{plugin}/{collection}/reactions` | NEW | NEW | admin (plugin data) |
| `plugin_data.reactions.list` | rest+ws | `GET /api/v1/harness/plugin-data/{plugin}/{collection}/reactions` | NEW | NEW | admin (plugin data) |
| `plugin_data.reactions.get` | rest+ws | `GET /api/v1/harness/plugin-data/{plugin}/{collection}/reactions/{id}` | NEW | NEW | admin (plugin data) |
| `plugin_data.reactions.delete` | rest+ws | `DELETE /api/v1/harness/plugin-data/{plugin}/{collection}/reactions/{id}` | NEW | NEW | admin (plugin data) |
| `plugin_data.subscribe` | ws | none | NEW | NEW | view (plugin data) |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `plugin_data.openapi` | none | the OpenAPI document (an open JSON object) | none | the fixed routes plus, per served collection, its paths and a record schema whose `data` is the collection's JSON Schema |
| `plugin_data.collections` | `plugin` | `{ items: PluginDataCollection[], next_cursor }` | none | only collections the API serves |
| `plugin_data.schema` | `plugin` *req*; `collection` *req* | `PluginDataSchema` | `plugin_data_not_found` | |
| `plugin_data.list` | `plugin` *req*; `collection` *req*; `scope_kind`; `scope_id`; `filter` (JSON text); `order` (JSON text); `after`; `limit` (1 to 200, default 50) | `{ items: PluginDataRecord[], next_cursor }` | `plugin_data_not_found`, `invalid_input`, `forbidden_scope`, `invalid_cursor` | on one id the later scope wins |
| `plugin_data.query` | `plugin` *req*; `collection` *req*; `scope_kind`; `scope_id`; `filter` (object); `order`; `after`; `limit` (1 to 200, default 50) | `{ items: PluginDataRecord[], next_cursor }` | `plugin_data_not_found`, `invalid_input`, `forbidden_scope`, `invalid_cursor` | a safe `POST`: the same as `list`, with the filter in the body |
| `plugin_data.get` | `plugin` *req*; `collection` *req*; `id` *req*; `scope_kind`; `scope_id` | `PluginDataRecord` | `plugin_data_not_found`, `invalid_input`, `forbidden_scope` | |
| `plugin_data.create` | `plugin` *req*; `collection` *req*; `data` *req*; `id`; `scope_kind`; `scope_id` | `PluginDataRecord` (201) | `plugin_data_not_found`, `invalid_input`, `forbidden_scope`, `version_conflict`, `plugin_data_quota` | version 1; an id that exists is `version_conflict`; the quota is 429 |
| `plugin_data.update` | `plugin` *req*; `collection` *req*; `id` *req*; `data` *req*; `version`; `merge`; `scope_kind`; `scope_id` | `PluginDataRecord` | `plugin_data_not_found`, `invalid_input`, `forbidden_scope`, `version_conflict`, `plugin_data_quota` | `version` is the version the caller read; a stale one is `version_conflict` (409); REST: `If-Match: "<version>"` is the same, and `get`, `create` and `update` answer `ETag: "<version>"` |
| `plugin_data.delete` | `plugin` *req*; `collection` *req*; `id` *req*; `scope_kind`; `scope_id` | `{ deleted }` | `plugin_data_not_found`, `invalid_input`, `forbidden_scope`, `version_conflict`, `plugin_data_quota` | soft delete |
| `plugin_data.batch` | `plugin` *req*; `collection` *req*; `ops` *req* (1 to 100 of `{ op, id, data, version, merge, scope_kind, scope_id }`) | `{ results }`, one per op | `plugin_data_not_found`, `invalid_input`, `forbidden_scope`, `version_conflict`, `plugin_data_quota` | one transaction: all or none |
| `plugin_data.files.put` | `plugin` *req*; `collection` *req*; `id` *req*; `field` *req*; `name` (query); `scope_kind`; `scope_id` | `{ record_id, field, sha256, bytes, media_type, name }` (201) | `plugin_data_not_found`, `invalid_input`, `forbidden_scope`, `version_conflict`, `plugin_data_quota`, `file_too_large`, `file_unsupported` | raw body, `Content-Type` is the media type |
| `plugin_data.files.get` | `plugin` *req*; `collection` *req*; `id` *req*; `field` *req*; `scope_kind`; `scope_id` | the bytes (binary) | `plugin_data_not_found`, `invalid_input`, `forbidden_scope`, `range_not_satisfiable` | 200, or 206 for a `Range` request |
| `plugin_data.files.delete` | `plugin` *req*; `collection` *req*; `id` *req*; `field` *req*; `scope_kind`; `scope_id` | `{ deleted }` | `plugin_data_not_found`, `invalid_input`, `forbidden_scope`, `version_conflict`, `plugin_data_quota` | metadata rows; the blob goes with the sweep |
| `plugin_data.vector_search` | `plugin` *req*; `collection` *req*; `scope_kind`; `scope_id`; `mode` (`vector`, `text`, `hybrid`, default `hybrid`); `text`; `vector`; `limit` (1 to 200, default 10) | `{ items: [{ id, score, record }] }` | `plugin_data_not_found`, `invalid_input`, `forbidden_scope` | a safe `POST`; the mode needs its input |
| `plugin_data.reactions.create` | `plugin` *req*; `collection` *req*; `ops` *req* (`create`, `update`, `delete`); `filter` (object); `scope_kind`; `scope_id`; `enabled`; `max_attempts`; `backoff_seconds`; `action` *req* (`{ kind: automation, grant_id }`, `{ kind: webhook, url }` or `{ kind: agent_wake, session_id, template, tools, access }`, snake_case kept) | `{ reaction, secret?, approval? }` (201); `approval` is `{ session_id, tools, access, asks_permission: false }` | `plugin_data_not_found`, `invalid_input`, `forbidden_scope`, `reaction_invalid`, `webhook_url_invalid` | the binding is the one approval of an `agent_wake`: the woken turn gets exactly `tools` up to `access` and never asks; a webhook's `secret` is answered once |
| `plugin_data.reactions.list` | `plugin` *req*; `collection` *req*; `enabled` | `{ reactions }` | `plugin_data_not_found`, `forbidden_scope` | |
| `plugin_data.reactions.get` | `plugin` *req*; `collection` *req*; `id` *req* | `{ reaction }` | `reaction_not_found`, `forbidden_scope` | a reaction of another collection is `reaction_not_found` |
| `plugin_data.reactions.delete` | `plugin` *req*; `collection` *req*; `id` *req* | `{}` | `reaction_not_found`, `forbidden_scope` | |
| `plugin_data.subscribe` | `plugin` *req*; `collection` *req*; `scope_kind`; `scope_id`; `ops`; `include` (`ids` or `full`, default `ids`); `filter` (object); `after` | `{ sub, cursor }`; events `PluginDataChangeEvent` or a gap `{ kind: "gap", floor, head }` | `plugin_data_not_found`, `invalid_input`, `forbidden_scope` | the change events of the collection from `after`, then live; also Server-Sent Events at `GET /api/v1/harness/plugin-data/{plugin}/{collection}/events` |

**Views.** `PluginDataRecord`: `{ id, version, data, created_at, updated_at, scope_kind, scope_id }`. `PluginDataCollection`: `{ plugin, name, tier, scopes, schema_version, api }`. `PluginDataSchema`: the collection plus `schema` and `fields`.

**Gaps.** Thin over the host (`pluginDataCollections`, `pluginDataSchema`, `pluginDataList`, `pluginDataGet`, `pluginDataCreate`, `pluginDataUpdate`, `pluginDataDelete`, `pluginDataBatch`). The `If-Match` and `ETag` headers are not read yet (`version` is a param). Reactions are a later step.

### 4.26 Terminals

A terminal is a shell on a pty that the host runs ([DOCK_WORKSPACE_PLAN.md](DOCK_WORKSPACE_PLAN.md), 5.3 and 6). Access is the operator's: a token needs `terminals:run` to open, type into and close a terminal and `terminals:read` to list and watch; a caller that is not an operator is refused, and a host with `terminals.enabled` off answers `terminals_not_configured` to every method. The bytes travel as base64 in the JSON frames of the existing WebSocket: `terminals.attach` pushes `output` events whose cursor is the byte offset, `terminals.input` sends the typed bytes, and `terminals.ack` reports the characters the client has written to its screen so the host can pause the pty above 100000 unacked characters and resume below 5000. One client owns the size (`terminals.resize` with `intent: claim`); the others letterbox. A socket that falls behind is closed with `closed.reason: lagged` and subscribes again from its last cursor.

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `terminals.create` | rest+ws | `POST /api/v1/harness/terminals` | NEW | NEW | operator (`terminals:run`) |
| `terminals.list` | rest | `GET /api/v1/harness/terminals` | NEW | NEW | operator (`terminals:read`) |
| `terminals.get` | rest | `GET /api/v1/harness/terminals/{id}` | NEW | NEW | operator (`terminals:read`) |
| `terminals.close` | rest | `DELETE /api/v1/harness/terminals/{id}` | NEW | NEW | operator (`terminals:run`) |
| `terminals.update` | rest | `PATCH /api/v1/harness/terminals/{id}` | NEW | NEW | operator (`terminals:run`) |
| `terminals.resize` | rest+ws | `POST /api/v1/harness/terminals/{id}/resize` | NEW | NEW | operator (`terminals:run`) |
| `terminals.input` | ws | none | NEW | NEW | operator (`terminals:run`) |
| `terminals.attach` | ws | none | NEW | NEW | operator (`terminals:run`) |
| `terminals.ack` | ws | none | NEW | NEW | operator (`terminals:run`) |
| `terminals.watch` | ws | none | NEW | NEW | operator (`terminals:read`) |
| `terminals.shells` | rest | `GET /api/v1/harness/terminal-shells` | NEW | NEW | operator (`terminals:read`) |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `terminals.create` | `cols` *req*; `rows` *req*; `cwd` (a granted workspace folder or inside one); `session_id` (the chat the terminal is for: its folder is the working folder); `project_id`; `shell` (an id of `terminals.shells`); `title`; `idempotency_key` | `Terminal` | `terminals_not_configured`, `terminal_cwd_invalid`, `terminal_shell_not_found`, `terminal_limit_reached`, `session_not_found`, `project_not_found`, `invalid_input` | the working folder: `cwd`, else the chat's task or working folder, else the project's, else the default (`cwd_source` says which); at most 8 terminals per session and 16 in the host; a repeat with the same `idempotency_key` answers the terminal it made |
| `terminals.list` | `session_id`; `project_id`; `status` (`running`, `exited`) | `{ items: Terminal[] }`, newest first | `terminals_not_configured`, `invalid_input` | |
| `terminals.get` | none (`id` in the path) | `Terminal` | `terminals_not_configured`, `terminal_not_found` | |
| `terminals.close` | none (`id` in the path) | `{ closed }` | `terminals_not_configured`, `terminal_not_found` | the shell and its child processes are killed first, then the pty is closed |
| `terminals.update` | `shared` boolean; `title` | `Terminal` | `terminals_not_configured`, `terminal_not_found`, `invalid_input` | `id` in the path; `shared: true` lets the agent of a chat read the terminal and type into it (a terminal of the user is private until shared); an agent-opened terminal is the agent's own and ignores `shared`; sends an `updated` change on `terminals.watch` |
| `terminals.resize` | `cols` *req*; `rows` *req*; `intent` (`claim`, `update`; default `update`) | `{ cols, rows, owner }` | `terminals_not_configured`, `terminal_not_found`, `invalid_input` | `id` in the path; `claim` takes the size; `update` changes it only for the owner |
| `terminals.input` | `id` *req*; `data_b64` *req* | `{ bytes }` | `terminals_not_configured`, `terminal_not_found`, `terminal_input_too_large`, `invalid_input` | at most 65536 bytes decoded; the host rate-limits |
| `terminals.attach` | `id` *req*; `after` (the offset to continue from); `restore` (`tail`, `none`) | `{ sub, cursor }`; events below | `terminals_not_configured`, `terminal_not_found` | events: `{ kind: "output", data_b64, offset }`, `{ kind: "resized", cols, rows }`, `{ kind: "exit", exit_code, signal }`, and the gap marker `{ kind: "gap", floor, head }` when `after` is older than the ring (about 1 MB); with `restore: tail` the kept screen follows the marker; the cursor is the byte offset after the event |
| `terminals.ack` | `id` *req*; `chars` *req* | `{}` | `terminals_not_configured`, `terminal_not_found`, `invalid_input` | the characters written to the screen since the last ack, sent about every 5000 |
| `terminals.watch` | `session_id`; `after` | `{ sub, cursor }`; events `{ change: "created" \| "updated" \| "closed", terminal: Terminal }` | `terminals_not_configured` | the current terminals first, then live |
| `terminals.shells` | none | `{ items: TerminalShell[] }` | `terminals_not_configured` | the first is the default |

**Views.** `Terminal`: `{ id, title, cwd, cwd_source (explicit, session, project, default), shell, pid, status (running, exited), exit_code, cols, rows, head, session_id?, project_id?, opener (user, agent), owner_session_id? (the chat of the agent that owns an agent-opened terminal), shared (a terminal of the user the agent may read and type into), created_at? }`. `TerminalShell`: `{ id, kind, label, executable, args? }`. `meta.info` `features.terminals` says whether the host runs terminals; a client hides the terminal kind when it is false.

**Gaps.** None: the host methods are NEW (the terminal registry and the pty driver).

### 4.15 Events

The stored events of the host ([EVENT_BUS.md](../EVENT_BUS.md)), by topic pattern; `events.subscribe` is in [4.14](#414-subscriptions-websocket). An event of a session is told only to a caller who may view it; an event with no session goes to any caller holding the scope.

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `events.read` | rest+ws | `GET /api/v1/harness/events` | NEW over `readEvents` | NEW | events:read |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `events.read` | `types` list of topic patterns (REST: repeated); `after` = 0; `limit` = 100 (1 to 500) | `{ events: Event[], floor, head }` | none | a page of the caller's events with seq above `after`, in order; it never fails on a gap: it starts at `floor`. Continue with `after` = the last event's seq |

### 4.15 Notifications and presence

The inbox of the host, its preferences and the presence a client reports ([EVENT_BUS.md](../EVENT_BUS.md), "Notifications"). A row names a kind and a session, never content; `notifications.list` returns only the rows of sessions the caller may view.

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `notifications.list` | rest+ws | `GET /api/v1/harness/notifications` | NEW over `listNotifications` | NEW | notifications:read |
| `notifications.mark_seen` | rest+ws | `POST /api/v1/harness/notifications/seen` | NEW over `markNotificationsSeen` | NEW | notifications:write |
| `notifications.dismiss` | rest+ws | `POST /api/v1/harness/notifications/dismiss` | NEW over `dismissNotifications` | NEW | notifications:write |
| `notifications.answer_self_edit` | rest+ws | `POST /api/v1/harness/notifications/self-edit-answer` | NEW | NEW | notifications:write |
| `notifications.settings.get` | rest+ws | `GET /api/v1/harness/notifications/settings` | NEW over `getNotificationSettings` | NEW | notifications:read |
| `notifications.settings.set` | rest+ws | `PUT /api/v1/harness/notifications/settings` | NEW over `setNotificationSettings` | NEW | notifications:write |
| `presence.set` | rest+ws | `PUT /api/v1/harness/presence` | NEW over `setPresence` | NEW | notifications:write |
| `presence.watch` | ws | none | NEW | NEW | view (`sessions:read`) |
| `client.log` | rest+ws | `POST /api/v1/harness/client-log` | NEW | NEW | notifications:write |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `notifications.list` | `include_seen` = false; `limit` = 100 (1 to 100) | `{ items: { id, kind, title, session_id, session_title, session_kind, project_name, created_at, seen_at, dismissed_at }[], unseen_count }` | none | newest first; the count is of the caller's own unseen rows |
| `notifications.mark_seen` | `ids` list, or `all` = false | `{ marked }` | none | neither or both of `ids` and `all` is invalid_params; publishes `notification.seen` per row, so every window clears its badge |
| `notifications.dismiss` | `ids` list | `{ dismissed }` | none | the row leaves the inbox and counts as seen |
| `notifications.answer_self_edit` | `approval_id` *req*; `decision` *req* (`approve`, `reject`) | `{ ok }` | `self_edit_not_found`, `self_edit_conflict` | Answers only a retained approval card in the visible session at its current attempt and proof pins; missing/private cards return 404 and stale cards return 409 |
| `notifications.settings.get` | none | `{ preferences }`: kind to channel (`inbox`, `os`, `webhook`) to boolean | none | everything on by default |
| `notifications.settings.set` | `preferences`: the same shape, partial | `{ preferences }` (the whole set) | none | what is not named keeps its value |
| `presence.set` | `client_id`; `visible`; `focused_session_id` or null; `typing` (default false; lapses after 5 s) | `{ ok: true }` | `presence_client_bound` | a heartbeat every 15 s; forgotten after 45 s or when its socket closes; in memory only |
| `client.log` | `events` *req* (a list of 1 to 20 of `{ kind, name?, message?, ms?, status? }`) | `{ logged }` | none | the app reports slow and failed things it saw to the host log, never content ([LOGGING.md](../LOGGING.md)) |
### 4.16 Webhooks

Outbound webhooks ([EVENT_BUS.md](../EVENT_BUS.md)): a subscription is a URL and the topic patterns it wants; each matching event is POSTed signed with the subscription's secret, retried, and the subscription is switched off after repeated failures (`disabled_reason`). The signing secret is in the `webhooks.create` answer once and never again.

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `webhooks.create` | rest | `POST /api/v1/harness/webhooks` | NEW | NEW | webhooks:write |
| `webhooks.list` | rest | `GET /api/v1/harness/webhooks` | NEW | NEW | webhooks:read |
| `webhooks.update` | rest | `PATCH /api/v1/harness/webhooks/{id}` | NEW | NEW | webhooks:write |
| `webhooks.delete` | rest | `DELETE /api/v1/harness/webhooks/{id}` | NEW | NEW | webhooks:write |
| `webhooks.test` | rest | `POST /api/v1/harness/webhooks/{id}/test` | NEW | NEW | webhooks:write |
| `webhooks.deliveries` | rest | `GET /api/v1/harness/webhooks/{id}/deliveries` | NEW | NEW | webhooks:read |
| `webhooks.inbound_create` | rest | `POST /api/v1/harness/webhooks/inbound` | NEW | NEW | webhooks:write |
| `webhooks.inbound_list` | rest | `GET /api/v1/harness/webhooks/inbound` | NEW | NEW | webhooks:read |
| `webhooks.inbound_delete` | rest | `DELETE /api/v1/harness/webhooks/inbound/{name}` | NEW | NEW | webhooks:write |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `webhooks.create` | `url` *req*; `event_types` *req* (topic patterns); `enabled` | `{ subscription, secret }` | `webhook_url_invalid` | the URL is checked against the SSRF guard; `subscription.secret_ref` names the stored secret |
| `webhooks.list` | none | `{ subscriptions: WebhookSubscription[] }` | none | oldest first |
| `webhooks.update` | `id` *req*; `url`; `event_types`; `enabled` | `{ subscription }` | `webhook_not_found`, `webhook_url_invalid` | switching it on clears `disabled_reason` |
| `webhooks.delete` | `id` *req* | `{}` | `webhook_not_found` | removes the secret and the deliveries |
| `webhooks.test` | `id` *req* | `{ delivery: WebhookDelivery }` | `webhook_not_found` | sends a signed `webhook.test` ping |
| `webhooks.deliveries` | `id` *req*; `after` (the `next` of the last page); `limit` (1 to 200) | `{ deliveries: WebhookDelivery[], next? }` | `webhook_not_found` | newest first |
| `webhooks.inbound_create` | `name` *req* (`[a-z0-9_-]{1,64}`); `enabled` | `{ hook: InboundHook, secret }` | `inbound_hook_invalid`, `inbound_hook_exists` | the secret is answered once; `POST /api/v1/hooks/<name>` then publishes `external.<name>.received` |
| `webhooks.inbound_list` | none | `{ hooks: InboundHook[] }` | none | oldest first |
| `webhooks.inbound_delete` | `name` *req* | `{}` | `inbound_hook_not_found` | removes the secret and the remembered delivery ids |

A `WebhookSubscription` is `{ id, url, event_types, secret_ref, enabled, disabled_reason, created_at }`; a `WebhookDelivery` is `{ id, subscription_id, event_seq, event_id, attempt, status (pending, delivered, failed, dead), status_code, duration_ms, error, next_attempt_at, created_at }`.


### 4.27 Speech

Dictation into the composer ([2026-12-16-dictation-transcription-client-plan.md](2026-12-16-dictation-transcription-client-plan.md)). The host cuts the audio into phrases and sends each one to a transcription client: the local engine on the device, or a remote model the person consented to. `speech.status` says whether the local engine can run, where the pinned local model stands and where the audio of a model goes (`destination`); `speech.download` fetches the local model and only with `consent: true`; `speech.consent` records the consent to send audio to a remote model address; `speech.start` opens the one dictation session (a second one is `speech_session_busy`; a remote address without consent is `speech_consent_required`); `speech.audio` sends frames of 100 ms (16 kHz mono PCM16 little-endian, 3200 bytes, base64) over the socket (the ack means the host queued the frame; at most 300 frames queue, a full queue is `speech_backpressure`, retryable); `speech.follow` pushes the phrases; `speech.stop` ends the session. The client's `run` counter is echoed on every event so a late event of an older run is dropped. Scopes: `speech:read` for the status, `speech:write` for the rest.

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `speech.status` | rest+ws | `GET /api/v1/harness/speech` | NEW | NEW | none (`speech:read`) |
| `speech.download` | rest+ws | `POST /api/v1/harness/speech/download` | NEW | NEW | none (`speech:write`) |
| `speech.download_cancel` | rest+ws | `POST /api/v1/harness/speech/download/cancel` | NEW | NEW | none (`speech:write`) |
| `speech.model_remove` | rest+ws | `POST /api/v1/harness/speech/models/{model_id}/remove` | NEW | NEW | none (`speech:write`) |
| `speech.consent` | rest+ws | `POST /api/v1/harness/speech/consent` | NEW | NEW | none (`speech:write`) |
| `speech.start` | rest+ws | `POST /api/v1/harness/speech/sessions` | NEW | NEW | none (`speech:write`) |
| `speech.audio` | ws | none | NEW | NEW | none (`speech:write`) |
| `speech.stop` | rest+ws | `POST /api/v1/harness/speech/sessions/{session_id}/stop` | NEW | NEW | none (`speech:write`) |
| `speech.follow` | ws | none | NEW | NEW | none (`speech:write`) |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `speech.status` | `model` (an address; default `local:whisper-tiny`) | `SpeechStatus` | none | |
| `speech.download` | `consent` *req* (must be `true`); `model_id` (default `whisper-tiny`) | `SpeechModelStatus` | `speech_not_available`, `speech_consent_required`, `speech_download_failed`, `invalid_input` | idempotent: a repeat while downloading or ready answers the current state |
| `speech.download_cancel` | `model_id` (default `whisper-tiny`) | `SpeechModelStatus` | `speech_not_available`, `invalid_input` | the partial file is removed |
| `speech.model_remove` | `model_id` *req* (in the path) | `SpeechModelStatus` | `invalid_input` | deletes the downloaded file; a running download of the model is cancelled instead; the state after is `not_downloaded` |
| `speech.consent` | `model` *req* (an address, not empty); `granted` *req* boolean | `{ model, granted }` | `invalid_input` | idempotent; a local address always answers `granted: true` |
| `speech.start` | `model` (an address; default `local:whisper-tiny`); `language`; `run` (default 0); `remove_fillers` (default false); `vocabulary` (`{ term, heard_as? }` list, at most 200); `use_gpu` (default false); `keep_loaded_s` (0 to 86400) | `{ session_id, run }` | `speech_not_available`, `speech_consent_required`, `speech_model_missing`, `speech_session_busy`, `speech_engine_failed`, `invalid_input` | a remote address without consent is refused; the local one is refused unless the engine runs here and the model is ready |
| `speech.audio` | `session_id` *req*; `run` *req*; `seq` *req*; `pcm_b64` *req* | `{ accepted_seq }` | `speech_session_not_found`, `speech_engine_failed`, `speech_backpressure`, `invalid_input` | a frame is 100 ms of 16 kHz mono PCM16 little-endian (3200 bytes); a frame of odd, zero or over 6400 bytes is `invalid_input`; at most 300 frames (30 s) wait in the host queue, a full queue answers `speech_backpressure` (429) and the same `seq` is sent again |
| `speech.stop` | `run` *req*; `cancel` boolean | `{ stopped }` | `speech_session_not_found`, `speech_engine_failed` | `session_id` in the path; `cancel` discards the audio, else the last phrase is flushed and `final` follows |
| `speech.follow` | `session_id` *req*; `after` | `{ sub, cursor }`; events below | `speech_session_not_found` | events: `{ kind: "phrase", run, text }`, `{ kind: "final", run, text }`, `{ kind: "empty", run }`, `{ kind: "error", run, code }`, `{ kind: "ended", run }`; the cursor is the event's seq |

**Views.** `SpeechModelEntry`: `{ id, name, description, quality (poor, fair, good), recommended, languages (base codes, or `["*"]` for any), size_bytes, sha256, revision, licence, source_url }`. `SpeechModelStatus`: `{ state (not_downloaded, downloading, ready, failed), percent, error, reason (network, checksum, disk_full, unknown; only when failed) }`. `SpeechStatus`: `{ availability: { available, reason, platform, arch }, engine, model (the entry of the asked local address, else the pinned default), model_state (its status), models: [SpeechModelEntry + status: SpeechModelStatus] (the whole catalogue, in table order), backend: { use_gpu, active (cpu, gpu, null), gpu_fallback }, destination: { state (local, remote_needs_consent, remote), model } }`. `availability` is the local engine (it does not depend on a model); `reason` says why not when `available` is false (for example Windows arm64 has no engine). Downloads of different models run side by side.

**Gaps.** None: the host methods are NEW (the transcription client call, the session and the consent store).

### 4.31 Subscription harnesses

Which vendor coding CLIs (Claude Code, Codex, Grok, Antigravity) this host can start ([2026-12-17-subscription-harnesses-plan.md](2026-12-17-subscription-harnesses-plan.md), step h1; [HARNESSES.md](../HARNESSES.md), "Availability and probe"). `harnesses.status` probes the executables on the host (the version, then the login status; fixed read-only commands, a minimal environment with no API key) and answers one row per harness with an availability state. The first call probes; a later call answers the cached state unless `refresh` is true. The method is a safe read open to any caller: the probe runs only commands fixed in the descriptor table, so it has no scope of its own. `harnesses.sign_in` (step h2) opens a terminal that runs the login command of a `signed_out` harness; it runs a shell, so it has the gate of `terminals.create` (`terminals:run`, an operator, `terminals.enabled`). When the login terminal ends or is closed the host probes again and publishes `harness.availability_changed` (`harness_id`, `state`, `previous_state`, `probe_id`) when the state kind changed; the same event follows a `harnesses.status` probe that changed a state.

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `harnesses.status` | rest+ws | `GET /api/v1/harness/harnesses` | NEW | NEW | any caller |
| `harnesses.sign_in` | rest+ws | `POST /api/v1/harness/harnesses/{harness_id}/sign_in` | NEW | NEW | operator (`terminals:run`) |
| `harnesses.models` | rest+ws | `GET /api/v1/harness/harnesses/models` | NEW | NEW | any caller |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `harnesses.status` | `refresh` = false; `harness_id` (`claude_code`, `codex`, `grok`, `antigravity`; default all) | `{ harnesses: HarnessStatus[] }` | none | `HarnessStatus`: `{ harness_id, name, state (missing, outdated, signed_out, ready, unsupported_version), version or null, minimum_version, recorded_version, install_hint, login_command, docs_url, can_start, can_sign_in, can_install, probe_id, probed_at or null }`; the three `can_*` flags are derived from `state`; `probe_id` grows on every probe of that harness |
| `harnesses.sign_in` | none (`harness_id` in the path) | `{ harness_id, terminal_id, command }` | `terminals_not_configured`, `session_forbidden`, `harness_not_signed_out`, `harness_no_login_command`, `terminal_limit_reached`, `terminal_shell_not_found` | the harness must be `signed_out` (probed first when never probed); one login at a time: a repeat while its terminal is open answers the same `terminal_id`; `harness_no_login_command` for Antigravity (it signs in on first run); the terminal types the login line and `exit`, so it ends with the login |
| `harnesses.models` | `refresh` = false; `harness_id` (default all) | `{ harnesses: HarnessModels[] }` | none | `HarnessModels`: `{ harness_id, state (as in `harnesses.status`), source (descriptor, acp), probe_id, models: { id, name, is_default }[] }`; only a `ready` harness lists models, any other state answers `[]` with its state; the list is cached per `probe_id` (a new probe drops it); `id` is the name the CLI takes (`--model`), not a gateway `provider:model` row |

**Gaps.** None: the host methods are NEW (`harnessesStatus`, `harnessesSignIn` and `harnessesModels`, over one `HarnessProbe` and one `HarnessModelCache` the host holds). ACP model discovery for grok and antigravity (steps h4 and h5) fills the `discover` seam; until then their lists are empty.

### 4.28 Local self-edit jobs

Built S1 persists requests and verified lifecycle facts. Creating work returns `requested`; it does not verify the repository or start a builder, merge or restart. The later trusted runner must verify capture before `request_validated`, use prepared workspace receipts, reconcile interrupted effects before retry and submit supervisor receipts through the owning service. Clients cannot submit lifecycle facts.

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `self_edit.create` | rest | `POST /api/v1/harness/self-edit/jobs` | `createSelfEditJob` | EXISTS | operator and session admin |
| `self_edit.status` | rest | `GET /api/v1/harness/self-edit/jobs/{job_id}` | `getSelfEditJob` | EXISTS | view (a session) |
| `self_edit.cancel` | rest | `POST /api/v1/harness/self-edit/jobs/{job_id}/cancel` | `cancelSelfEditJob` | EXISTS | operator and session admin |
| `self_edit.retry` | rest | `POST /api/v1/harness/self-edit/jobs/{job_id}/retry` | `retrySelfEditJob` | EXISTS | operator and session admin |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `self_edit.create` | `request_id` *req*; `session_id` *req*; `issue_id` (null default); `target` *req*; `authorization` *req*; `deadline` *req* | `SelfEditStatus` | `self_edit_invalid`, `self_edit_not_found`, `self_edit_conflict` | Same caller/tenant/request id replays the original job; changed request conflicts. |
| `self_edit.status` | none (`job_id` in the path) | `SelfEditStatus` | `self_edit_not_found` | Session privacy applies, including durable event replay. |
| `self_edit.cancel` | `command_id` *req*; `expected_revision` *req* (`job_id` in the path) | `SelfEditStatus` | `self_edit_invalid`, `self_edit_not_found`, `self_edit_conflict` | Unstarted work cancels with a no-effects receipt; active cancellation waits for verified cleanup or runtime rollback. |
| `self_edit.retry` | `command_id` *req*; `expected_revision` *req* (`job_id` in the path) | `SelfEditStatus` | `self_edit_invalid`, `self_edit_not_found`, `self_edit_conflict` | S1 safely retries only a blocked requested checkpoint before effects; active-effect checkpoints require later runner reconciliation. Authorization and deadline remain unchanged. |

`target` contains `repo_identity`, `base_checkout`, explicit local `base_ref` (`refs/heads/...`), `captured_base_sha`, `deployment_id` and `deployed_build_id`. These are claimed inputs until verified capture, never proof that effects ran. `authorization` is the once-captured requested scope: `worktree: true`, `env_copy`, `local_merge` and `restart`, required `execution_mode` (`trusted_same_user` or `enforced_loopback`) and a nonempty `commands` manifest of exact `argv` arrays with bounded `timeout_ms`; existing operator/session policy and later effect/promotion policy still apply. It grants no remote push or shell-update capability.

`SelfEditStatus` contains `job_id`, `request_id`, `session_id`, nullable `issue_id`, `phase`, `attempt`, `revision`, `deadline`, `authorization` and `source_merged` (null while promotion effects remain unconfirmed). Its authorization projection omits command argv; it also omits target paths, internal receipts and credentials. An unavailable enforced-loopback boundary must be refused by the trusted runner before validation/launch; it is never silently downgraded. Writes require `admin:operator` token scope and the existing operator policy plus session admin; reads require `sessions:read` and session view. Every persisted revision appends `EventType.SelfEditJobChanged` in the same transaction, carrying a nonempty `session_id`, job id, attempt, revision and phase. A rollback publishes nothing. SDK methods are `client.selfEdit.create/status/cancel/retry`; CLI commands are `agha self-edit create --in request.json`, `status <job-id>` and `cancel|retry <job-id> --command-id <id> --expected-revision <n>`. Request JSON uses wire snake_case and accepts no unknown members.

### 4.29 Tool groups

A group is a name, a description and members (tool names or shell patterns over tool names), resolved against the tools mounted now (docs/TOOL_GROUPS.md). The host derives groups from the registry (one per topic a tool is for `topic:<topic>`, one per MCP server `mcp:<server>`; access is no group); a person's are custom, host-wide rows of `tool_groups`.

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `tool_groups.list` | rest | `GET /api/v1/harness/tool-groups` | NEW over `listTools` | NEW | any caller |
| `tool_groups.put` | rest | `PUT /api/v1/harness/tool-groups` | NEW over the `tool_groups` repository | NEW | tenant admin (configuration) |
| `tool_groups.delete` | rest | `DELETE /api/v1/harness/tool-groups/{group_id}` | NEW over the `tool_groups` repository | NEW | tenant admin (configuration) |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `tool_groups.list` | `session_id` | `{ items: ToolGroup[], next_cursor: null }`: `{ id, name, description, kind (`derived` or `custom`), members, member_count, enabled_count, tokens, tools }` | `session_not_found` | derived groups first, then the custom ones by name; `member_count` is how many tools the members resolve to now (a name that is not mounted and a pattern that matches nothing add none); `enabled_count` is for the session's tool list when `session_id` is given, else all of them |
| `tool_groups.put` | `group_id`; `name` *req*; `description`; `members` *req* | `{ group: ToolGroup }` | `tool_group_derived`, `tool_group_name_taken`, `invalid_input` | creates or replaces one custom group; the id is the slug of `name` unless `group_id` names the group to replace (a rename keeps its id); a derived id is refused |
| `tool_groups.delete` | none (`group_id` in the path) | `{ removed: boolean }` | `tool_group_not_found`, `tool_group_derived` | the tools a group named are untouched |

**Gaps.** None: thin over the host (`listToolGroups`, `putToolGroup`, `deleteToolGroup`).

### 4.30 Browser access profiles

A profile is a name, a description, a mode (`allow_list` or `deny_list`) and domain patterns (docs/BROWSER_PROFILES.md). Host-wide rows of `browser_profiles`; only the host applies one, so no browser tool takes or returns a profile.

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `browser_profiles.list` | rest | `GET /api/v1/harness/browser-profiles` | NEW over the `browser_profiles` repository | NEW | any caller |
| `browser_profiles.get` | rest | `GET /api/v1/harness/browser-profiles/{profile_id}` | NEW over the `browser_profiles` repository | NEW | any caller |
| `browser_profiles.put` | rest | `PUT /api/v1/harness/browser-profiles` | NEW over the `browser_profiles` repository and the `browser_profile` version kind | NEW | tenant admin (configuration) |
| `browser_profiles.delete` | rest | `DELETE /api/v1/harness/browser-profiles/{profile_id}` | NEW over the `browser_profiles` repository and the `browser_profile` version kind | NEW | tenant admin (configuration) |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `browser_profiles.list` | none | `{ items: BrowserProfile[], next_cursor: null }`: `{ id, name, description, mode, patterns, revision, created_at, updated_at }` | none | by name |
| `browser_profiles.get` | none (`profile_id` in the path) | `{ profile: BrowserProfile }` | `browser_profile_not_found` | the path value is an id, or a name when no profile has that id |
| `browser_profiles.put` | `profile_id`; `name` *req*; `description`; `mode` *req*; `patterns` *req* | `{ profile: BrowserProfile }` | `browser_profile_name_taken`, `browser_profile_invalid_pattern`, `invalid_input` | creates or replaces one profile; the id is the slug of `name` unless `profile_id` names the profile to replace (a rename keeps its id); patterns are trimmed, lowercased and de-duplicated; records a `browser_profile` version |
| `browser_profiles.delete` | none (`profile_id` in the path) | `{ removed: boolean }` | `browser_profile_not_found` | records a tombstone first |

**Gaps.** None: thin over the host (`listBrowserProfiles`, `getBrowserProfile`, `putBrowserProfile`, `deleteBrowserProfile`).

## 5. The host gaps summary

Every NEW or EXTEND host method P0 must build, in the order to build it (the order of the plan's screens: sessions and chat first). The types are the real input and output types of the service each is thin over (`packages/sessions/src/services`), with the changes stated. Each method takes the resolved `caller` and, once **G0** is built, the tenant; "thin" means `withEnv(env => service(env, { ...input, caller }))` plus the commit the service leaves to the caller. A method is tested through the host (AGENTS.md "short and focused": one contract test per operation).

| Order | Gap | Host method | Kind | Wraps | Input | Output | Catalogue methods |
|---|---|---|---|---|---|---|---|
| 1 | G0 | per-call tenant (a host view `forTenant(tenant)`, or `tenant` on each input) and `isTenantAdmin(caller)` (`canAdminTenant`), `isOperator(caller)` | NEW | the `tenant` seam, `canAdminTenant` | `tenant: string` | `IHost` bound to it | every method |
| 1 | G0 | `createSession` | EXTEND | `createSession` | fill `tenant` from the host (today the session gets `DEFAULT_TENANT`); `CreateSessionInput` without `parentSessionId`, `parentTurnId`, `parentCallId` | `CreateSessionOutput` | `sessions.create` |
| 1 | G0 | `deleteSession` | EXTEND | `deleteSession`, `releaseFileBlobs`, `purgeTrace` | `DeleteSessionInput` | `{ deleted, forksDetached }` (purge `tracePrefixes` inside, never return them) | `sessions.delete` |
| 2 | G1 | `startTurn` | NEW | `sendMessage`, then a detached `executeTurn` | `SendMessageInput` without `agent` | `SendMessageOutput` | `turns.start` |
| 2 | G1 | `followTurn` | NEW | `followTurn` | `FollowTurnInput` without `signal` and `pollSeconds` (the host owns the signal) | `AsyncIterable<FeedLine>` | `turns.follow` |
| 2 | G1 | `cancelTurn` | NEW | `requestCancel` + commit | `RequestCancelInput` without `by` | `RequestCancelOutput` | `turns.cancel` |
| 2 | G1 | `steer` | NEW | `steerMessage` | `SteerInput` without `agent` | `SendMessageOutput` | `turns.steer` |
| 2 | G1 | `answerTurn` | NEW | `answerTurn` + commit + run the turn it made `pending` | `AnswerTurnInput` plus `outcome` (`answered`, `declined`) | `AnswerTurnOutput` | `turns.answer` |
| 3 | G2 | `getSession` | NEW | `getSession` | `GetSessionInput` | `GetSessionOutput` | `sessions.get` |
| 3 | G2 | `listSessions` | NEW | `listAllSessions` | `ListAllSessionsInput` | `ListSessionsOutput` | `sessions.list` |
| 3 | G2 | `updateSession` | NEW | `updateSession` | `UpdateSessionInput` | `UpdateSessionOutput` | `sessions.update` |
| 3 | G2 | `listTurns` | NEW | `listTurns` | `ListTurnsInput` | `ListTurnsOutput` | `turns.list` |
| 3 | G2 | `getTurn` | NEW | `getTurn` | `GetTurnInput` | `TranscriptTurn` | `turns.get` |
| 3 | G2 | `turnCalls` | NEW | `listTurnCalls` (`loadSession`, then the usage and composition rows of the turn) | `{ caller, sessionId, turnId }` | `{ turnId, items }` | `turns.calls` |
| 3 | G2 | `getTranscript` | NEW | `getTranscript` | `GetTranscriptInput` | `GetTranscriptOutput` | `sessions.transcript` |
| 3 | G2 | `listQueue` | NEW | `listQueue` | `ListQueueInput` | `ListQueueOutput` | `turns.queue.list` |
| 3 | G2 | `withdrawRequest` | NEW | `withdrawRequest` + commit | `WithdrawRequestInput` | `WithdrawRequestOutput` | `turns.queue.withdraw` |
| 4 | G3 | `listPendingApprovals` | NEW | `listPendingApprovals` | `ListPendingApprovalsInput` | `PendingApproval[]` | `approvals.list` |
| 4 | G3 | `answerApproval` | NEW | `answerApproval` (commits itself) | `AnswerApprovalInput` plus `outcome` | `AnswerApprovalOutput` | `approvals.answer` |
| 4 | G3 | `listWaiting` | NEW | a new repository query (turns `awaiting_approval` or `awaiting_input` over a `Visibility`, with their `awaiting_reply` calls) behind a new service | `{ caller, cursor?, limit? }` | `{ items: WaitingItem[], nextCursor }` | `approvals.waiting` |
| 5 | G4 | `getFile` | NEW | `getSessionFile` | `SessionFileInput` | `SessionFile` | `files.get` |
| 5 | G4 | `readFile` | EXTEND | `readSessionFile` | `ReadSessionFileInput`; an inverted or out-of-range `range` raises a coded error (not `RangeError`) | `ReadSessionFileOutput` | `files.read` |
| 6 | G5 | `models` | NEW | the `models` registry entries | `{ providerId? }` | `IModelCatalogueEntry[]` (without the provider's `connection`) | `models.list` |
| 6 | G5 | `model` | NEW | `resolveAddress` over the registry catalogue | `{ address }` | `AiResolvedModel` | `models.get` |
| 6 | G5 | `usageReport` | NEW | `usageReport` | `UsageReportInput` | `UsageReportOutput` | `usage.report` |
| 6 | G5 | `countActiveTurns` | NEW | `countActiveTurns` | `CountActiveTurnsInput` | `CountActiveTurnsOutput` | `usage.active` |
| 2 | G2 | `measureContext` | NEW | `measureSessionContext` | `{ caller, sessionId, timelineId? }` | `MeasureSessionContextOutput` | `sessions.context.measure` |
| 6 | G5 | `sessionUsage` | NEW | a new service `getSessionUsage` (`loadSession(view)` then `turns.usage`) | `{ caller, sessionId }` | `SessionUsage` | `sessions.usage` |
| 6 | G5 | `inspectSession` | NEW | `inspectSession` (`SessionInspect.ts`) | `{ caller, sessionId, timelineId? }` | `InspectSessionOutput` | `sessions.inspect` |
| 6 | G5 | `getPromptSnapshot` | NEW | `getPromptSnapshot` (`SessionInspect.ts`) | `{ caller, sessionId, digest }` | `GetPromptSnapshotOutput`; `prompt_snapshot_not_found` for an unknown digest | `sessions.prompt_snapshot.get` |
| 7 | G6 | `settingKeys` | NEW | `settingKeys()` and the host keys | none | `{ keys, hostKeys }` | `config.keys` |
| 7 | G6 | `explain` | EXTEND | `explainSetting` | as today | as today; `UnknownSettingError` becomes a coded error `unknown_setting` with `details.matches` | `config.explain` |
| 7 | G6 | `listSessionTypes`, `getSessionType` | NEW | the services of those names | `ListSessionTypesInput`, `GetSessionTypeInput` | `ListSessionTypesOutput`, `GetSessionTypeOutput` | `session_types.list`, `.get` |
| 7 | G6 | `getSessionTypeSettings`, `listSessionTypeSettingsVersions` | NEW | the services of those names | `GetSessionTypeSettingsInput`, `ListSessionTypeSettingsVersionsInput` | their outputs | `session_types.settings.get`, `.versions` |
| 7 | G6 | `updateSessionTypeSettings` | NEW | the service, behind the operator check | `UpdateSessionTypeSettingsInput` | `UpdateSessionTypeSettingsOutput` | `session_types.settings.update` |
| 8 | G7 | `searchMemory` | EXTEND | `searchSessionMemory` | `HostMemorySearch` becomes the `MemoryQuery` fields plus `minRelevance`; `sessionId` removed (or checked `view`) | `MemorySearchResult` (not `MemorySearched`) | `memory.search` |
| 8 | G7 | `listMemory`, `getMemory` | NEW | `listSessionMemory`, `getSessionMemory` | `ListSessionMemoryInput`, `GetSessionMemoryInput` | their outputs | `memory.facts.list`, `.get` |
| 8 | G7 | `editMemory`, `removeMemory` | NEW | `editSessionMemory`, `removeSessionMemory` | `EditSessionMemoryInput`, `RemoveSessionMemoryInput` | their outputs | `memory.facts.edit`, `.remove` |
| 8 | G7 | `readMemory`, `memoryMembers`, `importMemories` | NEW | `readSessionMemory` (host fills `tenant`, `ownerId`), `sessionMemoryMembers`, `importSessionMemories` | `ReadSessionMemoryInput` without `tenant`, `ownerId`, `scope`; the other two as they are | their outputs | `memory.facts.history`, `.members`, `.import` |
| 9 | G8 | `branchFromMessage` | NEW | `branchFromMessage` | `BranchFromMessageInput` | `BranchFromMessageOutput` | `sessions.branch_from_message` |
| 9 | G8 | `listTimelines`, `listSubAgentSessions`, `listSummaries` | NEW | `listTimelines`, `listSubAgentSessions`, `listSessionSummaries` | their inputs | their outputs | `sessions.timelines`, `.children`, `.summaries.list` |
| 9 | G8 | `startRegenerate`, `startEdit` | NEW | a new service `startAnswerAgain` (`branchIn` then `createTurn` with `activate`), then `executeTurn` detached | `RegenerateInput` (and `EditInput`) | `{ session, timeline, turn, branchedFromTurnId }` | `sessions.regenerate`, `sessions.edit_and_regenerate` |
| 10 | G8 | `getFeedback`, `rateFeedback`, `editFeedback`, `removeFeedback` | NEW | `getFeedback`; `rateTurn` or `rateMessage`; `editTurnFeedback` or `editMessageFeedback`; `removeTurnFeedback` or `removeMessageFeedback` (by `messageId`), with the server's `attribution.trust` | their inputs without `attribution.trust` | their outputs | `turns.feedback.*` |
| 11 | G10 | `getTurnTrace`, `streamTurnTrace`, `buildSessionTrace` | NEW | the services and the builder; `loadSession(view)` before the builder; the provenance archive | their inputs | `GetTurnTraceOutput`, `AsyncIterable<TraceLine>`, `ISessionTrace` | `traces.*` |
| 12 | G11 | `listJobs`, `getJob`, `cancelJob` | NEW | the services of those names; `cancelJob` + commit | their inputs | `SessionJob[]`, `SessionJob`, `CancelJobOutput` | `jobs.*` |
| 13 | G7 | `listTombstones`, `liftTombstone`, `memoryEmbeddingStatus`, `exportMemories`, `tagMemories` | NEW | the services of those names, behind `isTenantAdmin`; `liftTombstone` computes `admin` itself | their inputs without `tenant` (and without `admin`) | their outputs | `memory.admin.*` |
| 14 | G9 | `onChange(listener)` | NEW | a domain event source: session created, updated or deleted; approval raised or settled; job started or settled; memory changed (the `session_memory_changes` rows have `published_at`: an outbox with no reader) | a listener | an unsubscribe | `sessions.watch`, `approvals.watch`, `jobs.watch`, `memory.watch` |

**Counts.** NEW host methods: **56** (11 sessions, 13 turns, 3 approvals, 1 files, 12 memory, 4 models and usage, 6 configuration, 3 traces, 3 jobs), plus **1** event source (G9) and **2** access helpers (`isTenantAdmin`, `isOperator`, in G0). EXTEND: **5** (`createSession`, `deleteSession`, `readFile`, `explain`, `searchMemory`; the first, second and last are catalogue statuses, the other two are error fixes). Services that must be written or changed first: `startAnswerAgain` (G8), `getSessionUsage` (G5), the waiting-turns query (G3), an `outcome` on the answer inputs (G1, G3), `loadSession(view)` inside `buildSessionTrace` (G10). Everything else is a one-line wrapper.

## 6. Open points

For the owner. The first group are judgement calls of this document; the second are things found in the code that make a method hard or unsafe to expose. Each says what was assumed.

### Judgement calls

1. **Two exceptions to snake_case (E1, E2).** Assumed: `settings` objects and feed events keep the field names of their schemas (camelCase), because converting them would corrupt maps keyed by tool names and would make a live line differ from a stored trace line. The alternative is a schema-aware converter that knows which levels are maps; it is exact but needs every schema walked. `config.explain` keys are the exception that proves the rule: the host already accepts both spellings.
2. **Which methods are `rest+ws`.** Chosen: `turns.start`, `turns.steer`, `turns.cancel`, `turns.answer`, `approvals.answer` ([2.3](#23-which-transport-a-method-uses)). Not chosen, and arguable: `turns.queue.withdraw` (a "send, then change my mind" flow), `approvals.waiting` (a poll that `approvals.watch` replaces), `traces.turn.read` (a stream with a lifetime, kept REST because it is one finite response and `turns.follow` already covers the live case), `sessions.create` (a chat could create then start on one socket). The four POST-for-a-safe-read routes (`history.search`, `history.read`, `memory.search`, `config.explain`) are POST for their body, which costs HTTP caching; a `GET` with a JSON `query` member is the alternative.
3. **No blocking `generate`.** `host.generate`, `regenerate` and `editAndRegenerate` hold the request and the unit of work for the whole turn and return the in-process `AiAgentResponse`. The protocol has only start-then-follow. A "wait for the answer" convenience (`turns.start` with `wait: true`) would be a server loop over `turns.follow`; left out because it makes a request as long as a turn and breaks the "a dropped connection never cancels" rule in the other direction.
4. **One unit of work on libSQL and SQLite.** `concurrentUnits` is false there (the desktop default is libSQL): flows share one unit, whose statements, commits and rollbacks are serialised but not isolated (`docs/STORAGE.md`, "Shared units"). A server answering two requests at once, and a turn that holds its unit for its whole length, share it. The host does not serialise `withEnv` today. P0 needs a decision (a mutex in the host for such stores, or `openUnit` for real concurrency) and a test with a running turn beside a list request. Postgres has `concurrentUnits: true`.
5. **Tenant and visibility, in the code today.**
   - The default `OwnerOnly.canView` compares the owner and never the tenant; `getSession`, `listSessions` and `listAllSessions` filter by tenant only through the policy's `visibility.tenant`, which `OwnerOnly` leaves `null`. A multi-tenant server needs a policy that binds the tenant (and G0).
   - `host.createSession` does not fill the tenant; `host.searchHistory`, `readHistory` and `searchMemory` do.
   - `host.searchMemory` passes the caller's `sessionId` as the service's `ownSessionId`, whose own comment says "the host's, never a client's": that session's facts are found whatever their visibility or scope, and nothing checks the caller may view it. `memory.search` therefore takes no `session_id`.
   - `buildSessionTrace` does not check the root session ([4.10](#410-traces)).
   - `memory.admin.embeddings.status` and `memory.admin.tag` check no access in the service; `liftMemoryTombstone` takes an `admin` flag the host must compute.
   - `admin.files.collect` and `admin.drain` are host-wide, not per tenant.
   - `describe().worker` is `<host name>-<pid>` and the `turn.claimed` event carries it.
6. **Client agent specs and instructions.** `StartTurnInput.agent` (an `AgentSpec`) lets the caller choose the model, tool sources (MCP endpoints), the access class of each tool (`withAccess`: a write tool can be declared a read), mocks and redaction. It is not exposed. If it ever is, it needs its own token scope. Also decide whether any caller with `run` may replace the agent's `instructions` for a turn (it is a param of `turns.start`): the services allow it.
7. **What a feed sends.** `model.requested` carries the whole prompt (instructions, tool definitions, history) on every model call; `turn.prepared` the effective settings; `request.received` the agent identity and permissions; `turn.claimed` the worker's name. All go to anyone who may view the session. A UI needs few of them. Proposed: a `detail` param (`full` or `summary`, default `summary`) that drops `model.requested.context`, `context.*` and `turn.prepared.settings`, or a `kinds` filter. Also: a live line is `jsonCopy` of the event, which keeps `Uint8Array` (a file part inlined as bytes), so the live feed is not always JSON: the server must encode bytes as base64, as `AiBytes` already accepts on input. Tool output goes through the host's screen; model text and tool *inputs* do not.
8. **Streams that do not resume.** Only the turn feed replays, and only while the feed holds the turn (10000 events, 256 ended turns, process lifetime) or the trace has it; a turn another process runs is read from the trace, a flush behind, polled once a second. With the host defaults (`feed: null`, no `trace`) following a running turn is refused `no_live_feed`: the server must set both. The four `*.watch` subscriptions have no event source and do not replay after a restart.
9. **Bytes and URIs in a message.** An `AiMessage` may carry a `bytes` file source (up to 32 MiB as base64 in JSON) or a `uri` one (the binding fetches it). Not accepted in v1: a message carries `text` and `stored_file` parts, and files come in through `files.attach`. A `uri` source is a server-side request the caller chooses.
10. **Ids are not uniform.** Dashed UUIDs, except job ids (`j_` and 12 hex characters), ask ids (`approve:<tool_use_id>`) and provider tool-use ids. Documented, not changed; a client must treat ids as opaque.
11. **`files.attach` is `POST`, not the plan's raw-body `PUT`.** A `PUT` names the resource it replaces; an attach makes a new file each time (and the same bytes twice make two rows over one blob). The plan's other points hold: a raw streamed body, no base64, the files settings' limits. No idempotency key exists; adding one (a client key per session, as the request queue has) is a small service change.
12. **`sessions.create` idempotency crosses owners.** *Resolved:* a key that another caller used is refused `idempotency_key_taken` (409) and says nothing of the session; a repeat with different params is still not detected (`idempotency_conflict` stays declared and unenforced). The original finding follows. `createSession` with a key that already has a session returns it "whoever owns it" (`alreadyMade`), looked up by `(tenant, trigger, source, key)`. A caller who knows or guesses a key reads another person's session. The server should namespace the key by the caller id, or the service should check `canView` before returning it. Also, a repeat with different params is not detected (`idempotency_conflict` is NEW and unenforced).
13. **Caller-set lineage and labels.** `labels` and `team_ref` can drive label-based visibility policies and are copied onto every fact; `trigger` and `source` key idempotency; `parent_*` are lineage a sub-agent run writes. Exposed: `labels`, `team_ref`, `trigger`, `source`. Not exposed: `parent_*`. A deployment with a label policy should not let clients set `labels`: make it a token scope.
14. **Who may write session type settings.** *Resolved:* an operator of the deployment (`isOperator`, the access policy's `canConfigureTypes`), refused `type_settings_forbidden` (403) otherwise; the table's "tenant admin" is the weaker reading and is not used. The original finding follows. The services check nothing ("the controller's to decide"), the types are shared by every tenant, and the settings change every session of a type (`limits`, `feedback`, `files`, the agent's budget and approvals). The catalogue says "tenant admin" in the table and an operator-level role in the note: choose one.
15. **Inconsistencies between the host and the services.** `timeline_not_found` is both a not-found and a refusal; `invalid_input`, `invalid_cursor`, `bad_cursor` and `invalid_limit` are four words for a bad parameter; three pagination styles (`cursor`, `afterDepth`, none); the lookup-model codes (`unknown_provider`, ...) and the protocol codes are outside `AiErrorCode`; `HostMemorySearch` is text-only while the service takes a full query; `host.attach` returns a `SessionFile` with `storeKey` and the ingest claim fields; `host.deleteSession` leaves the trace objects to its caller; `HostEvent` carries `unknown` values; the services take `Date` where the wire has ISO strings; `ReadSessionFileOutput` holds a `ReadableStream`.
16. **A question cannot be declined.** `AiAnswer` has `outcome: declined`, but `answerTurn` and `answerApproval` build the answer with the default `answered`. Gap G1 and G3 add an `outcome` input.
17. **Roles.** `canAdminTenant` is derived from the policy (`visibility.everything`, bound to the tenant): there is no stored role. "Tenant admin" and "operator" (the host as a whole) must come from the token's scope. The plan's `tokens:` rows need `scopes`.
18. **Where the new codes live.** AGENTS.md says wire strings have one home. The protocol codes ([1.7](#17-error-codes-and-their-http-status) B), the lookup-model codes and `unknown_setting` need one (an addition to `AiErrorCode`, or a protocol table the guards also scan).
19. **`GET /api/v1/harness/meta` and the doctor.** Behind a token and showing only `warnings` and `missing`; the full report is `config.doctor` for a tenant admin. Say if a read-only token should see more.
20. **HTTP status of an idempotent `sessions.create` repeat.** `200` (not `201`) when `created` is false. A client that ignores the status reads `created` from the body.

### What the plan said that this reading changes

- "an upload is a raw-body `PUT`": the catalogue uses `POST` (point 11).
- "control messages (ping, resume, unsubscribe, close)": there is no `resume` control; resuming is a subscribe with `after` (a new connection has nothing to resume).
- "Services without a host method: ... start a turn and follow it separately from `generate`": correct, with a further point the plan does not make: `sendMessage` (the queue) is the right start, not `startTurn`, because it queues instead of refusing.
- "Per-call caller and tenant are parameters" (P0): the host takes the caller per call already; the tenant is host-wide, and `createSession` does not use it (G0).
- "approvals (list, answer)": there are two mechanisms (a turn's own asks by `turns.answer`, a sub-agent's stored asks by `approvals.answer`), and listing a *turn's* pending ask has no service (`approvals.waiting`).
- "usage and cost per session": a session's total exists in the repository only; per call cost is not readable.
- "`GET /api/v1/harness/meta` reports ... the doctor summary": kept, behind a token (point 19).

No statement of the plan is false enough to edit it; `SDK_CLI_API_UI_PLAN.md` is unchanged.

### 4.26 Visible browser action reconciliation (internal feature branch)

Typed visible page control is distinct from unavailable arbitrary Playwright source execution. The native controller credential and full command/receipt/capture relay remain private. This authenticated read supplies at most fifty queued IDs for the existing app connection lifecycle; a claimed action is never replayed on reconnect.

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `browser.actions.pending` | rest | `GET /api/v1/harness/browser/actions/pending` | `pendingBrowserActions` | EXISTS | browser:read and session view |
| `browser.grants.list` | rest | `GET /api/v1/harness/browser/grants` | `listBrowserGrants` | EXISTS | browser:read and session view |
| `browser.grants.create` | rest | `POST /api/v1/harness/browser/grants` | `createBrowserGrant` | EXISTS | browser:authorize and person/session admin |
| `browser.grants.revoke` | rest | `POST /api/v1/harness/browser/grants/{grant_id}/revoke` | `revokeBrowserGrant` | EXISTS | browser:authorize and person/session admin |
| `browser.captures.get` | rest | `GET /api/v1/harness/browser/captures/{capture_id}` | `getBrowserCapture` | EXISTS | browser:read and session view |
| `browser.captures.list` | rest | `GET /api/v1/harness/browser/captures` | `listBrowserCaptures` | EXISTS | browser:read and session view |
| `browser.captures.read` | rest | `GET /api/v1/harness/browser/captures/{capture_id}/content` | `readBrowserCapture` | EXISTS | browser:read and session view |
| `browser.captures.promote` | rest | `POST /api/v1/harness/browser/captures/{capture_id}/attachment` | `promoteBrowserCapture` | EXISTS | files:write and session run |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `browser.actions.pending` | `session_id`, `limit` | `{ items: [{ action_id, state: queued }] }` | `session_not_found`, `browser_resource_not_found`, `invalid_input` | Only unexpired queued actions bound to the current native controller; no source, input, authority, document refs or capture bytes |
| `browser.grants.list` | `session_id` | `{ available, items: [{ id, session_id, revision, origins, screenshots, expires_at, state }] }` | `browser_resource_not_found`, `session_not_found`, `session_forbidden`, `forbidden_scope`, `invalid_input`, `version_conflict` | Public-origin consent only; boolean availability, never controller identity |
| `browser.grants.create` | `session_id`, `request_id`, `origins`, `screenshots`, `expires_at` | `{ id, session_id, revision, origins, screenshots, expires_at, state }` | `browser_resource_not_found`, `session_not_found`, `session_forbidden`, `forbidden_scope`, `invalid_input`, `version_conflict` | Person/Admin consent, live controller, exact public origins and at most ten minutes; screenshots default false; same request/body never creates a second grant |
| `browser.grants.revoke` | `grant_id`, `expected_revision` | `{ id, session_id, revision, origins, screenshots, expires_at, state }` | `browser_resource_not_found`, `session_not_found`, `session_forbidden`, `forbidden_scope`, `invalid_input`, `version_conflict` | Revision checked before first revoke; duplicate revoked consent stays revoked; native cleanup retained |
| `browser.captures.get` | `capture_id` | PNG manifest with `id`, `session_id`, `page_id`, `action_id`, `artifact_id`, `sha256`, `bytes`, `width`, `height`, `media_type`, `created_at` | `browser_resource_not_found`, `session_not_found`, `session_forbidden`, `invalid_input`, `files_not_configured` | No blob key or private controller identity |
| `browser.captures.list` | `session_id` | `{ items: [PNG manifest] }` | `browser_resource_not_found`, `session_not_found`, `session_forbidden`, `invalid_input`, `files_not_configured` | At most32 durable ready captures |
| `browser.captures.read` | `capture_id` | binary attachment | `browser_resource_not_found`, `session_not_found`, `session_forbidden`, `invalid_input`, `files_not_configured` | Hash-verified PNG, inert octet-stream download |
| `browser.captures.promote` | `capture_id` | FileView | `browser_resource_not_found`, `session_not_found`, `session_forbidden`, `invalid_input`, `files_not_configured` | Explicit normal attachment policy; never automatic model attachment |


### 4.26a Computer controller (the app drains computer actions)

The app binds its native computer controller and drains queued computer actions through the ordinary API with a normal client token; there is no private native bridge (docs/COMPUTER.md). All five methods need `computer:control` and a caller in the host tenant. The claim and the receipt are fenced by the bound controller reference: after an unbind, or when another controller is bound, they refuse `version_conflict`. A controller replacement is refused `version_conflict` while a window is retained for another controller.

| Method | Transport | REST | Host | Status | Access |
|---|---|---|---|---|---|
| `computer.controller.bind` | rest | `POST /api/v1/harness/computer/controller` | `bindComputerController` | EXISTS | computer:control |
| `computer.controller.unbind` | rest | `POST /api/v1/harness/computer/controller/unbind` | `unbindComputerController` | EXISTS | computer:control |
| `computer.actions.pending` | rest | `GET /api/v1/harness/computer/actions/pending` | `pendingComputerActions` | EXISTS | computer:control and session view |
| `computer.actions.claim` | rest | `POST /api/v1/harness/computer/actions/{action_id}/claim` | `claimComputerAction` | EXISTS | computer:control |
| `computer.actions.receipt` | rest | `POST /api/v1/harness/computer/actions/{action_id}/receipt` | `submitComputerReceipt` | EXISTS | computer:control |
| `computer.takeover.report` | rest | `POST /api/v1/harness/computer/targets/{target_id}/takeover` | `reportComputerTakeover` | EXISTS | computer:control |
| `computer.captures.upload` | rest | `POST /api/v1/harness/computer/captures/{action_id}` | `uploadComputerCapture` | EXISTS | computer:control |
| `computer.consent.screenshots` | rest | `POST /api/v1/harness/computer/consent/screenshots` | `setComputerScreenshotConsent` | EXISTS | computer:authorize |
| `computer.status` | rest | `GET /api/v1/harness/computer/status` | `computerStatus` | EXISTS | computer:read and session view |
| `computer.grants.revoke` | rest | `POST /api/v1/harness/computer/grants/{grant_id}/revoke` | `revokeComputerGrant` | EXISTS | computer:authorize and person/session admin |
| `computer.resume` | rest | `POST /api/v1/harness/computer/targets/{target_id}/resume` | `resumeComputerTarget` | EXISTS | computer:authorize and a person |

| Method | Params | Result | Errors | Notes |
|---|---|---|---|---|
| `computer.controller.bind` | `controller_instance_id`, `controller_epoch` | `{}` | `automation_resource_not_found`, `version_conflict` | Idempotent for the same reference |
| `computer.controller.unbind` | `controller_instance_id` | `{}` | `automation_resource_not_found` | Idempotent; later claims and receipts are refused. An instance that is not the bound one changes nothing (the host logs it) |
| `computer.actions.pending` | `session_id`, `limit` | `{ items: [{ action_id, state: queued }] }` | `session_not_found`, `automation_resource_not_found`, `invalid_input` | Only unexpired queued actions bound to the current controller; at most 50 |
| `computer.actions.claim` | `action_id`, `controller_instance_id`, `controller_epoch` | the controller request, or `null` | `automation_resource_not_found`, `invalid_input`, `version_conflict` | A second claim answers `null`; the request carries identity, deadline, authority and the typed action |
| `computer.takeover.report` | `target_id`, `reason` (`user_takeover`, `elevated_window`), `target_epoch` | `{ id, phase, reason? }` | `automation_resource_not_found`, `invalid_input`, `version_conflict` | Inert for a foreign, stale, closed or already waiting target |
| `computer.captures.upload` | `action_id`, `controller_instance_id`, `controller_epoch`, `artifact_id`, `data_base64` | `{}` | `automation_resource_not_found`, `invalid_input`, `version_conflict` | The PNG of a screenshot action as base64 in a JSON body; verified against the receipt (signature, size, dimensions, sha256) |
| `computer.consent.screenshots` | `enabled` | `{}` | `forbidden_scope` | The person's consent for pixels to reach the model; in memory, default off, cleared when the controller unbinds |
| `computer.status` | `session_id` | `{ available, reason?, grant, target }` | `session_not_found`, `automation_resource_not_found` | `reason` is `os`, `elevated_host` or `no_controller`; no controller identity |
| `computer.grants.revoke` | `grant_id`, `expected_revision` | the grant view | `forbidden_scope`, `version_conflict`, `automation_resource_not_found` | Person only; stops open actions and closes the target |
| `computer.resume` | `target_id` | `{ id, phase, reason? }` | `forbidden_scope`, `automation_resource_not_found` | Person only; the snapshot is dropped |
| `computer.actions.receipt` | `action_id`, `receipt` | `{}` | `automation_resource_not_found`, `invalid_input`, `version_conflict` | One receipt per action: the same receipt again is accepted, a different one is refused `invalid_input` |
