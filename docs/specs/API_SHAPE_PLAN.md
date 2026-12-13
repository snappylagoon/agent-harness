# API shape plan: `/api/v1/ai` and `/api/v1/harness`

Status: built (2026-12-08, against `main` at `92f633d1`), by steps a0 to a7: a0 the prefix constants (`packages/protocol/src/wire/Prefixes.ts`: `AI_PREFIX`, `HARNESS_PREFIX`, `WS_PATH`) and REST routes for the four `turns.feedback.*` methods; a1 the kinds table (`packages/core/src/ai/Kinds.ts`: 29 rows, 11 implemented and 18 reserved, counted in the file); a2 the `/api/v1/ai` family mounted from the table, with `501 kind_not_implemented` for reserved paths; a3 the generation and audio kinds with their backends (`images`, `videos`, `audio/speech`, `audio/transcriptions` through the OpenRouter binding, speech and transcription also through OpenAI); a4 the reserved kinds and the Zod schemas of the vision kinds (`packages/core/src/ai/schemas/Vision.ts`); a5 the harness moved to `/api/v1/harness` (`meta`, `whoami`, `shutdown`, the WebSocket); a6 the SDK `createAiClient`, the CLI `ai` commands, the app's model API client and the conformance cases for both families; a7 the docs and these spec statuses. How it works now is described in `docs/AI_API.md` and `docs/API_SERVER.md`, not here. **Not yet done:** the pending gates of section 8 (live provider calls for images, video, speech and transcription; the app against a real model; a security review of the `/api/v1/ai` exposure and token scopes) and the open points of section 9 (draft schemas for the reserved kinds still without one when a backend is chosen; the old WebSocket path is decided against). The final stage (typecheck, guards, docs check, full suite) had **not yet been run** when this status was written. Supersedes the route parts of [UNIFIED_API_AND_SESSION_OPERATIONS_PLAN.md](UNIFIED_API_AND_SESSION_OPERATIONS_PLAN.md) (Part A, "Server surface") and [OPENROUTER_SHAPE_PLAN.md](OPENROUTER_SHAPE_PLAN.md). One plan for the swarm: read all of it, then your step.

## 1. Decisions

1. Two families under one version prefix: `/api/v1/ai/...` (stateless model calls, OpenRouter-shaped) and `/api/v1/harness/...` (stateful: sessions, agents, memory, config). `/healthz` stays at the root.
2. Under `/ai`, every endpoint OpenRouter defines keeps OpenRouter's exact path suffix and schemas (the generated ones in `packages/openrouter`), so an OpenRouter client works with base URL `https://host/api/v1/ai`. Our own kinds are named freely.
3. Four categories, as metadata of a kind, never as path segments: `generation` (new content), `judgement` (answers over given input), `perception` (structured signals from raw media), `retrieval` (vectors and ranking).
4. One kinds table in core drives routes, scopes (`ai:<category>`), `GET /ai/capabilities`, the model catalogue filter and the `endpoint` field of the operations' executor chain. A kind without a backend is **reserved**: listed with `implemented: false`, no handler; a call to its path answers `501 kind_not_implemented` (never 404).
5. `chat/completions`, `responses` and `messages` stay as three dialects of one text capability. `agents` stays plural. The WebSocket moves to `/api/v1/harness/ws`.
6. A model call made for a session carries `session_id` (and `trace`) in the OpenRouter-defined fields; every response carries `X-Generation-Id`; the harness stores that id on the operation attempt.
7. No migration of old routes: the product has no users. Delete the old prefixes, their tests and docs.

## 2. Route map

### `/api/v1/ai` (today `/api/v1/...`)

| Path (suffix under `/api/v1/ai`) | Category | Source of shape | State |
|---|---|---|---|
| `chat/completions` (JSON, SSE), `responses`, `messages` | generation | OpenRouter | move |
| `images`, `images/jobs`, `images/jobs/{id}`, `images/models` | generation | OpenRouter | new (pass-through backends) |
| `videos`, `videos/{id}`, `videos/{id}/content`, `videos/models` | generation | OpenRouter | new (pass-through, jobs) |
| `audio/speech`, `audio/speech/models` | generation | OpenRouter | new (pass-through) |
| `audio/transcriptions`, `audio/transcriptions/models` | perception | OpenRouter | new (pass-through) |
| `decisions`, `systemone` (same schema) | judgement | OpenRouter (alpha) | move (`/api/alpha/decisions` and `/systemone` today) |
| `extractions` | judgement | OpenRouter (alpha) | new (LLM backend, OpenRouter) |
| `embeddings`, `embeddings/models` | retrieval | OpenRouter | move, add models list |
| `rerank`, `rerank/models` | retrieval | OpenRouter | move, add models list |
| `models`, `models/{author}/{slug}/endpoints` | discovery | OpenRouter | move; `output_modalities` filter |
| `generation`, `generation/content` | discovery | OpenRouter | move |
| `capabilities` | discovery | ours | new: every kind, category, paths, `implemented`, blocker |

### `/api/v1/harness` (today `/v1`)

Replace the `/v1` prefix of every route by `/api/v1/harness`, suffix unchanged (`/v1/sessions/{id}/turns` becomes `/api/v1/harness/sessions/{id}/turns`). Exceptions: `/healthz` stays; `/v1/ws` becomes `/api/v1/harness/ws`; `/v1/meta`, `/v1/whoami`, `/v1/shutdown` become `/api/v1/harness/{meta,whoami,shutdown}`. `/v1/models` and `/v1/model_catalogue` keep their names under the new prefix (our catalogue view; OpenRouter's `models` lives under `/ai`). The four `turns.feedback.*` methods get explicit REST routes (they have none today).

## 3. The kinds table

One table, one home (`packages/core/src/ai/Kinds.ts`, next to the operations table; all other places import from it). A row:

`id`, `category`, `paths` (canonical + dialect aliases), `schema` (the generated OpenRouter schema name, or ours), `stream` (SSE), `async` (job: `202` + `GET <resource>/{id}`), `scope` (`ai:<category>`), `implemented`, `backends` (protocol names), `blocker` (text, for reserved kinds), `settings_kind` (what the model card and an executor use).

Kind ids (also the `endpoint` values of executors): `chat`, `responses`, `messages`, `image`, `video`, `speech`, `transcription`, `decision`, `extraction`, `embedding`, `rerank`, then the reserved ones below.

### Reserved kinds (name, category, why not yet)

| Reserved path | Category | Input to output | Blocker |
|---|---|---|---|
| `vision/ocr` | perception | image or PDF to text with boxes | no backend, ours |
| `vision/detections` | perception | image to labelled boxes | no backend |
| `vision/segmentations` | perception | image to masks | no backend |
| `vision/classifications` | perception | image to labels with scores | no backend |
| `vision/poses` | perception | image to keypoints | no backend |
| `vision/depth` | perception | image to depth map | no backend |
| `vision/tracks` | perception | video to tracked objects | no backend, job pattern |
| `vision/documents` | perception | document to layout, tables, fields | no backend, overlaps ocr |
| `vision/faces` | perception | image to face boxes and attributes | no backend; privacy decision first |
| `video/classifications` | perception | video to labels | no backend, job pattern |
| `audio/diarization` | perception | audio to speaker turns | OpenRouter lists it as an endpoint capability; no schema fetched |
| `audio/generation` | generation | prompt to music or effects | no backend, ours |
| `audio/voices` | generation | voice cloning | OpenRouter capability; no schema fetched |
| `images/edits` | generation | image reference plus prompt to image | OpenRouter capability; no schema fetched |
| `videos/extensions` | generation | clip to extended clip | no backend |
| `batches` | platform | OpenRouter `/batches` | not mounted yet |
| `realtime` | generation | live audio session | no schema fetched |
| `moderations` | judgement | text or image to policy labels | would be a kind over `decisions`; no decision yet |

Schemas for reserved perception kinds are drafted as Zod only where the shape is clear (`ocr`, `detections`, `classifications`, `depth`, `poses`, `segmentations`, `tracks`: label, score, box, mask, keypoint layouts as in the Hugging Face task APIs, with the `assets`, `provider`, `session_id`, `trace`, `usage` fields of OpenRouter's decisions request); the rest are names only.

## 4. Rules for every kind

- Request and response validated against the schema in and out; errors use OpenRouter's envelope and `error_type` values; `provider` preferences, `models` fallback and `require_parameters` behave as in `AiClient`.
- Async kinds: `POST` answers `202 {id}`, `GET <resource>/{id}` polls, content at `<resource>/{id}/content`; the harness `jobs.*` are for session jobs only and do not change.
- Scopes: a token may hold `ai:generation`, `ai:judgement`, `ai:perception`, `ai:retrieval`, `ai:*`; the harness keeps its scopes. Per-token limits as built in step `s9`.
- A reserved kind is never mounted; adding a backend flips `implemented` and mounts the route in the same change.
- Wire strings (paths, kind ids, error codes) live in the kinds table and `v1/Paths.ts`; tests and guards import them.

## 5. Facts about today's code (verified)

- Model API routes: `apps/agent-harness-api/src/v1/Paths.ts` (`V1Path`, `V1RouteId`), `Router.ts` (`compile(...)` per route), `Sse.ts`, `Errors.ts`; prefixes `V1_PREFIX`, `ALPHA_PREFIX`.
- Harness routes: a literal `"/v1/..."` string in each method of `packages/protocol/src/methods/*.ts` (144 methods; `rest: { verb, route }`); WS path `WS_PATH = "/v1/ws"` in `packages/protocol/src/wire/Version.ts:19`; generated `packages/protocol/generated/openapi.json` and `ws.schema.json` (`bun run protocol:generate`).
- Consumers of the harness paths: `apps/agent-harness-client-sdk`, `apps/agent-harness-cli`, `apps/agent-harness-app` (client, demo backend), `tests/conformance`, `tests/api`, `tests/protocol`, `docs/API_SERVER.md`, `PROTOCOL.md`, `PROTOCOL_CATALOGUE.md`, `OPENROUTER_API.md`.
- Generated OpenRouter schemas: `packages/openrouter` (chat, responses, messages, embeddings, rerank, systemone/decisions, extractions, models, endpoints, generation).
- `AiClient` (`packages/core/src/Client.ts`) already resolves by card id and `provider`, and has the decision, rerank and extraction request types.

## 6. Steps

**Built:** every step below (a0 to a6) is merged on `feature/api-shape` and a7 is this documentation; the table is kept as the plan was written, so a column reads as what was asked, not as what remains. The final row had not run when the status line was written.

Light mode: scoped tests per subtask; the typecheck, guards, docs check and the full suite run once in the final stage, with fix rounds.

| # | Step | Depends on |
|---|---|---|
| a0 | **Prefix constants.** One module in the protocol package: `AI_PREFIX = "/api/v1/ai"`, `HARNESS_PREFIX = "/api/v1/harness"`, `WS_PATH`. Every harness route string, the generated OpenAPI, the WebSocket path, the SDK, the CLI, the app client, the demo backend, conformance and API tests derive from them; the old `/v1` strings are gone (grep). Give the 4 `turns.feedback.*` methods REST routes. | none |
| a1 | **Kinds table** (`packages/core/src/ai/Kinds.ts`) with all implemented and reserved rows from sections 2 to 4, `AiKind` ids, the category and scope enums, a pure `capabilities()` view; the executor chain's `endpoint` and the model card's output kinds read it; a guard that no kind id or path literal is written elsewhere. | none |
| a2 | **`/ai` family from the table.** Move the 11 routes and mount `decisions` (+ `systemone`), `extractions`, `embeddings/models`, `rerank/models`, `capabilities`, the `output_modalities` filter on `models`; reserved paths answer `501 kind_not_implemented`; `X-Generation-Id`, error envelope and `session_id` linkage unchanged. The old `/api/v1/*` and `/api/alpha/*` paths are removed. | a0, a1 |
| a3 | **Generation and audio kinds with a backend** through the OpenAI-compatible and OpenRouter bindings: `images` (+ jobs), `videos` (jobs), `audio/speech`, `audio/transcriptions`, their `models` lists; codecs validated against the generated schemas; `implemented` flipped only for what a backend serves. | a2 |
| a4 | **Reserved kinds.** Table rows for section 3's reserved list, Zod schemas for the seven vision kinds named there (under `packages/core/src/ai/schemas/`, ours), ports without implementations, listed by `capabilities`. | a1 |
| a5 | **Harness move** to `HARNESS_PREFIX`: confirm a0 left no stray route; `models` and `model_catalogue` under the new prefix; `meta`, `whoami`, `shutdown`; the Sidecar and Serve wiring and the app's connection code (`native/Tauri.ts`) use the new base. | a0 |
| a6 | **Clients.** SDK: `createClient` (harness) and a new `createAiClient` (the `/ai` family, typed from the generated schemas); CLI commands and the app's calls on the new bases; demo backend; conformance cases for both families. | a2, a5 |
| a7 | **Docs and specs.** `docs/API_SERVER.md`, `PROTOCOL.md`, `PROTOCOL_CATALOGUE.md`, `OPENROUTER_API.md`, a new `docs/AI_API.md` generated or checked against the kinds table (routes, categories, reserved list), spec statuses updated and this plan's status line set to what was built. | a3, a4, a6 |
| final | Typecheck, guards, docs check, full suite once; fix rounds (max 3); no live checks. | all |

Parallel waves: [a0, a1], then [a2, a4, a5], then [a3, a6], then a7, then final.

## 7. Acceptance (checked in the final stage, with grep and tests)

- No route string starts with `/v1/` or `/api/v1/` (other than through the prefix constants); `/healthz` is the only root path.
- Every OpenRouter-defined suffix in section 2 answers under `/api/v1/ai` and its bodies validate against the generated schemas.
- `GET /api/v1/ai/capabilities` lists every kind of section 3 with the right `implemented` flag; a reserved path answers `501 kind_not_implemented`.
- A single table defines kinds; `grep` finds no kind id or path literal outside it and `Paths.ts`.
- The SDK, CLI and app run against the new bases; conformance covers both families.
- Typecheck, guards, docs check and the full suite pass.

## 8. Pending gates (not run by the swarm)

Still pending, as of the status line:

Live calls to a real provider for images, video, speech and transcription; the app launched against a real model; a security review of `/api/v1/ai` exposure and token scopes.

## 9. Open points

Still open as of the status line, except the last, which was decided (no).

- Draft schemas for `vision/documents`, `vision/faces`, `video/classifications` and the name-only reserved kinds when a backend is chosen.
- Whether `/api/v1/harness/ws` should also accept the old path for one release (no: no users).
