# The AI API (`/api/v1/ai`)

`/api/v1/ai` is the stateless model API: one call in, one answer out, in OpenRouter's HTTP shapes, with no session, turn or approval of the harness around it. The stateful family (sessions, turns, approvals, files, the WebSocket) is `/api/v1/harness`: see [API_SERVER.md](API_SERVER.md). Both families are served by the one API server, with the same token and the same limits; the prefixes are `AI_PREFIX` and `HARNESS_PREFIX` of `@agent-harness/protocol`. The shapes are the generated ones of [OPENROUTER_API.md](OPENROUTER_API.md); the code is in `apps/agent-harness-api/src/v1/`, the routes of a kind come from the kinds table `packages/core/src/ai/Kinds.ts`.

## Categories

A kind belongs to one category. The category is metadata of the kinds table (and the scope the kind needs), never a path segment: `/api/v1/ai/chat/completions`, not `/api/v1/ai/generation/chat`.

| Category | What it holds |
|---|---|
| generation | a model makes something: chat, responses, messages, images, videos, speech |
| judgement | a model decides or extracts: decisions, extractions |
| perception | a model reads a medium: transcription, and the reserved vision and audio kinds |
| retrieval | vectors and order: embeddings, rerank |
| platform | a row of the table that is no model call (`batch`; reserved) |

The discovery routes (`models`, `generation`, `capabilities`, and the `.../models` route of a kind) are not rows of the table; they are described below.

## The kinds

One row per entry of `KINDS`. A path in the table is the suffix under `/api/v1/ai`; the first path of a row is the canonical one, the others are aliases. `stream` is whether `stream: true` is served; `async` is whether the kind is a job (see below).

| Kind | Category | Paths | Scope | Stream | Async | Status | Blocker |
|---|---|---|---|---|---|---|---|
| `chat` | generation | `/api/v1/ai/chat/completions` | `ai:generation` | yes | no | implemented |  |
| `responses` | generation | `/api/v1/ai/responses` | `ai:generation` | yes | no | implemented |  |
| `messages` | generation | `/api/v1/ai/messages` | `ai:generation` | yes | no | implemented |  |
| `image` | generation | `/api/v1/ai/images`, `/api/v1/ai/images/jobs` | `ai:generation` | no | yes | implemented |  |
| `video` | generation | `/api/v1/ai/videos` | `ai:generation` | no | yes | implemented |  |
| `speech` | generation | `/api/v1/ai/audio/speech` | `ai:generation` | no | no | implemented |  |
| `transcription` | perception | `/api/v1/ai/audio/transcriptions` | `ai:perception` | no | no | implemented |  |
| `decision` | judgement | `/api/v1/ai/decisions`, `/api/v1/ai/systemone` | `ai:judgement` | no | no | implemented |  |
| `extraction` | judgement | `/api/v1/ai/extractions` | `ai:judgement` | no | no | implemented |  |
| `embedding` | retrieval | `/api/v1/ai/embeddings` | `ai:retrieval` | no | no | implemented |  |
| `rerank` | retrieval | `/api/v1/ai/rerank` | `ai:retrieval` | no | no | implemented |  |
| `ocr` | perception | `/api/v1/ai/vision/ocr` | `ai:perception` | no | no | reserved | no backend, ours |
| `detection` | perception | `/api/v1/ai/vision/detections` | `ai:perception` | no | no | reserved | no backend |
| `segmentation` | perception | `/api/v1/ai/vision/segmentations` | `ai:perception` | no | no | reserved | no backend |
| `classification` | perception | `/api/v1/ai/vision/classifications` | `ai:perception` | no | no | reserved | no backend |
| `pose` | perception | `/api/v1/ai/vision/poses` | `ai:perception` | no | no | reserved | no backend |
| `depth` | perception | `/api/v1/ai/vision/depth` | `ai:perception` | no | no | reserved | no backend |
| `track` | perception | `/api/v1/ai/vision/tracks` | `ai:perception` | no | yes | reserved | no backend, job pattern |
| `document` | perception | `/api/v1/ai/vision/documents` | `ai:perception` | no | no | reserved | no backend, overlaps ocr |
| `face` | perception | `/api/v1/ai/vision/faces` | `ai:perception` | no | no | reserved | no backend; privacy decision first |
| `video_classification` | perception | `/api/v1/ai/video/classifications` | `ai:perception` | no | yes | reserved | no backend, job pattern |
| `diarization` | perception | `/api/v1/ai/audio/diarization` | `ai:perception` | no | no | reserved | OpenRouter lists it as an endpoint capability; no schema fetched |
| `audio_generation` | generation | `/api/v1/ai/audio/generation` | `ai:generation` | no | no | reserved | no backend, ours |
| `voice` | generation | `/api/v1/ai/audio/voices` | `ai:generation` | no | no | reserved | OpenRouter capability; no schema fetched |
| `image_edit` | generation | `/api/v1/ai/images/edits` | `ai:generation` | no | no | reserved | OpenRouter capability; no schema fetched |
| `video_extension` | generation | `/api/v1/ai/videos/extensions` | `ai:generation` | no | no | reserved | no backend |
| `batch` | platform | `/api/v1/ai/batches` | `ai:platform` | no | no | reserved | not mounted yet |
| `realtime` | generation | `/api/v1/ai/realtime` | `ai:generation` | no | no | reserved | no schema fetched |
| `moderation` | judgement | `/api/v1/ai/moderations` | `ai:judgement` | no | no | reserved | would be a kind over decisions; no decision yet |

`GET /api/v1/ai/capabilities` returns this table as `{ kinds: [...] }` (id, category, paths, scope, implemented, stream, async, backends, blocker), so a client reads what is served instead of guessing. The `backends` column of that answer names the provider kinds that serve each implemented kind. `transcription` is served by `openrouter`, `openai` and `transcribe_cpp` (local).

### Local transcription

The provider `local` (protocol `transcribe_cpp`, plugin `plugin-providers/Local`) serves every model of the host's speech catalogue as `local:<model id>` (`whisper-tiny`, `whisper-large-v3-turbo`, `parakeet-tdt-v3`, `parakeet-tdt-v2`, `parakeet-unified-en`, `nemotron-3.5-asr`; the host builds them from its speech catalogue, whichever model files are loaded; a model that is not downloaded answers `speech_not_available` with the reason; the multipart field `prompt` is read as spelling hints), for `POST /api/v1/ai/audio/transcriptions` (multipart or JSON with inline audio) and `AiClient.transcribeWire`. It runs on this machine through the `LocalTranscriber` port that the host provides; it costs nothing (the answer carries `usage.cost` 0). The audio must be PCM16 mono 16 kHz WAV; any other audio is refused with `unsupported_audio_format`. `response_format` is `json` or `verbose_json`. When the host provides no engine, or the engine or its model is not ready, the call answers `speech_not_available` with the reason; an engine failure answers `speech_engine_failed`. The provider serves no chat. Dictation in the app calls this model through the transcription client ([DICTATION.md](DICTATION.md)).

The engine is bundled with the app (a pinned package, run in a child process); only a model is downloaded, once, with the person's consent. The API server builds both with `createLocalSpeech` (`docs/HOST.md`, seams) and gives them to the host as the `localTranscriber` option.

## Reserved kinds answer 501

A kind with `implemented: false` is listed with its `blocker`, is never mounted, and its path (and anything below it) answers `501` with `metadata.reason` `kind_not_implemented` (`AiErrorCode.KindNotImplemented`) and `metadata.kind`: never `404`. The scope check comes first, so a caller with no token gets `401`. Adding a backend for a kind flips `implemented` and mounts the route in the same change, together with its schema, its test and this table.

## Async jobs

A kind with `async: true` is a job. `POST` answers `202` with `{ id }` (the provider's job object); `GET <resource>/{id}` polls it (`200` with the status); `GET <resource>/{id}/content` reads the result where the kind has a file (the video bytes). An id that is unknown, or another tenant's, is `404`. For `image` the job resource is `images/jobs`, for `video` it is `videos`. The jobs of the harness (`jobs.*` under `/api/v1/harness`) are a different thing: they are background work of the host, not model-call jobs.

## Scopes

A call needs a bearer token with the scope of the kind's category: `ai:generation`, `ai:judgement`, `ai:perception`, `ai:retrieval` or `ai:platform`; `ai:*` reaches every category. A token with none of them is refused `403` (`permission_denied`); no token or an unknown one is `401`. The discovery routes take any of these scopes. The harness scopes are unchanged ([PROTOCOL.md](PROTOCOL.md) "Scopes"; the model API seam and token limits are in [AUTH.md](AUTH.md)). The older scope `models:call` still exists in `packages/protocol/src/Scopes.ts` and is still accepted at the door as reaching every kind.

## Linking a call to a session

A call made for a session carries `session_id` (and `trace`) in the fields OpenRouter defines for them. Every response, success, stream or error, carries `X-Request-Id` and `X-Generation-Id`: the id of the record the call left, read back with `GET /api/v1/ai/generation?id=`. The harness stores that id on the operation attempt, so a turn can be traced to the model calls it made. A converted call (`responses`, `messages`) lists the fields it dropped in `X-Dropped-Fields`.

## Pointing an OpenRouter client at it

The server speaks OpenRouter's shapes, so an OpenRouter or OpenAI client works with the base URL `https://host/api/v1/ai` and an API token of this server as the bearer (`$TOKEN` below is a token you issued; never paste a real one into a file).

```sh
curl https://host/api/v1/ai/chat/completions \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"model":"<an id from GET /api/v1/ai/models>","messages":[{"role":"user","content":"Hello"}]}'
```

```ts
import OpenAI from "openai";

const client = new OpenAI({ baseURL: "https://host/api/v1/ai", apiKey: process.env.AGENT_HARNESS_TOKEN });
const reply = await client.chat.completions.create({ model: "<model id>", messages: [{ role: "user", content: "Hello" }] });
```

## The SDK and the CLI

`createAiClient` of the client SDK is the typed client of this family ([CLIENT_SDK.md](CLIENT_SDK.md), "AI client"). `agha ai models | capabilities | chat | generation` call it from a terminal ([CLI.md](CLI.md), "The ai commands").

## Pending gates

Not run: live calls to the real providers for images, video, speech and transcription (and the other backends), against the real services with a real credential. The routes are tested against fakes of the provider.
