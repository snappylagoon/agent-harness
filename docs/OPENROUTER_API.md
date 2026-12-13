# The OpenRouter API package

`@agent-harness/openrouter` (`packages/openrouter`) holds the shapes of OpenRouter's HTTP API as Zod 4 schemas, generated from a vendored, pruned copy of OpenRouter's OpenAPI spec. The spec is the source of truth for the model API: the providers (Bedrock, Anthropic, Google) are converters from these shapes, and the decision kinds come from the same spec ([the plan](specs/UNIFIED_API_AND_SESSION_OPERATIONS_PLAN.md), Decision 1; [the facts read from the spec](specs/research/openrouter-api-reference.md)).

**What is built.** The vendored spec, the generator, the checks and the schemas.

**What is built on it.** The provider converters of `core/src/converters/` ([CONVERTERS.md](CONVERTERS.md)) take and return its `ChatRequest`, `ChatResult` and `ChatStreamChunk`; the Ollama and Bedrock bindings build their requests through them. The client and the agent loop call a model with a `ChatRequest` and read the `ChatResult` through `AiTurn`.

**Served.** The API server answers the routes of the spec that the model API names, all under `/api/v1/ai`; OpenRouter's own routes keep its path suffix. Each request and response is checked with the generated schemas (the image, video, speech and transcription kinds use `ImageGenerationRequest`, `VideoGenerationRequest`, `SpeechRequest`, `STTRequest` and the multipart `TranscriptionForm`). The route table, the scopes, the async jobs and the `501 kind_not_implemented` answer of a reserved kind are in [AI_API.md](AI_API.md) and [API_SERVER.md](API_SERVER.md), "The model API".

**Pending gates (not run).** Live calls to the real providers for images, video, speech and transcription.

The package itself is a library of shapes, not an HTTP client.

The package is browser-safe: its only runtime dependency is `zod`; the generator is a dev dependency and never runs at runtime.

## Layout

| Path | Holds |
|---|---|
| `packages/openrouter/spec/openapi.pruned.json` | the pruned spec: the 15 operations in scope and every schema they reach, minified with sorted keys (729 schemas, 16 paths, about 722 KB; the full 3.4 MB spec is not committed) |
| `packages/openrouter/spec/openapi.pruned.meta.json` | where it came from: source URL, fetch date, `sourceSha256` and `sourceBytes` of the full spec, `prunedSha256`, the operation list and counts |
| `packages/openrouter/scripts` | `packages/openrouter/scripts/UpdateSpec.ts` (fetch or read, then prune), `packages/openrouter/scripts/Prune.ts` (the one place that lists the operations; adding one is a one-line change), `packages/openrouter/scripts/Generate.ts` and `packages/openrouter/scripts/PostProcess.ts` (generate the Zod code, then fix what the generator gets wrong), `packages/openrouter/scripts/Check.ts` (the checks below), `packages/openrouter/scripts/Drift.ts` (compare with a fresh spec) |
| `packages/openrouter/src/generated` | the generated schemas, committed, with a header that carries the hash of the spec they were made from |
| `packages/openrouter/src/index.ts` | the entry: re-exports the generated schemas, the name map and the stream helpers |
| `packages/openrouter/src/Streams.ts` | the hand-written part of streaming (see "Streams") |

The entries follow the repository's exports convention (docs/PACKAGES.md): the root `.`, and `./*` for repository code only.

## The generator, pinned

`@hey-api/openapi-ts` with its `@hey-api/typescript` and `zod` plugins (`compatibilityVersion: 4`), version `0.99.0`, pinned exactly in the package's `devDependencies` and in the generation config. It was chosen because it emits Zod 4 directly, imports only `zod`, and ran in about one second over all 729 schemas without a warning. It is pre-1.0 and its output changes between versions, so the version never floats: a bump is a deliberate change whose generated diff is reviewed. The type file it can also emit is not used.

## Using the exports

Derive types from the schemas instead of keeping a second types file: `z.input` for a request (a field with a `default`, such as `ChatRequest.stream`, stays optional) and `z.infer` (the output type) for a response.

```ts
import type { z } from "zod";

import { zChatRequest, zChatResult } from "@agent-harness/openrouter";

type ChatRequest = z.input<typeof zChatRequest>;
type ChatResult = z.infer<typeof zChatResult>;

const request: ChatRequest = { model: "openai/gpt-5", messages: [{ role: "user", content: "Hello" }] };
const body = zChatRequest.parse(request);
const result: ChatResult = zChatResult.parse(JSON.parse(responseText));
```

Export names are the spec's schema names in PascalCase with a `z` prefix. The spec has names with an underscore (`Legacy_ChatContentVideo`, `WebSearchServerTool_OpenRouter`; 15 of them), so the package keeps a map from the spec name to the export; read it rather than guessing.

## Updating the spec and regenerating

```
bun run openrouter:update <path-or-url>   # read or fetch the full spec, prune it, write spec/ with the new hash and date
bun run openrouter:generate               # generate src/generated from spec/, then post-process
bun run openrouter:check                  # the checks of the next section, without the network
bun run openrouter:drift                  # compare the vendored spec with a freshly fetched one
```

The usual update is `openrouter:update https://openrouter.ai/openapi.json`, then `openrouter:generate`, then `openrouter:check`, then a look at the diff of the generated code. The fetch has a timeout and prints a line per step. `openrouter:drift` prints the added, removed and changed schemas and operations; it needs the network, so it is run on demand or on a schedule, not on every change. The alpha endpoints (decisions and extractions on openrouter.ai) say that their shape may change: look at them first.

## The policy

The generator's output is not used as it comes; `packages/openrouter/scripts/PostProcess.ts` applies these rules, and each one is a decision about what the wire really does:

| Rule | Why |
|---|---|
| **Open enums on responses.** An enum the spec marks `x-speakeasy-unknown-values: allow` (202 of them) accepts an unknown string when it is read from a response | the server may add a value; a new `service_tier` must not break the parsing of a whole answer |
| **Strict objects on requests.** A request object with `additionalProperties: false` (78 of them) rejects an unknown key; request enums stay closed | the generator would silently strip the key; what we send must be what we meant |
| **`nullable` is honoured.** A `nullable: true` that the generator ignores (16 sites in a 3.1 file) becomes nullable | `BaseResponsesResult.text` and `.top_logprobs` are legitimately `null` |
| **Stream events by their discriminator.** The 57 Responses events and the 8 Messages events are read by `type` and then parsed with the member schema; the chunk of Chat is one shape | the union of intersections the generator emits is slow and its error lists every branch |
| **`X.and(unknown)` collapses to `X`** | the `allOf` of a reference and a description is noise |
| **One schema pair for the `systemone` and `decisions` paths** | they have the same `DecisionsRequest` and `DecisionsResponse`; the decisions kind is generated once and the two paths are aliases |
| **The name map** | export names differ from the spec's where the spec uses an underscore |

## Streams

A generator does not model the framing of a stream, and the package does not include it as a transport: the line splitting, the `data:` prefix, the `[DONE]` sentinel of Chat and Responses, and the `event:` line of Messages (which has no sentinel; it ends with `message_stop`) are code in `packages/openrouter/src/Streams.ts`, which turns a stream of text lines into parsed chunks or events. It takes lines, not a network connection.

## What guards it

`openrouter:check` and the tests under `tests/` run these, all offline:

- **The hash.** The SHA-256 of the pruned spec must equal the one in its meta file and the one in the header of the generated code: nobody edits the spec or the generated code by hand.
- **No-diff regeneration.** Generating into a temporary folder must give exactly the committed output.
- **The examples.** Every `example` in the vendored spec is parsed with the generated schema (682 examples; 675 pass). The 7 that contradict their own schema (the `ListEndpointsResponse` example and the 200 examples of `/models/{author}/{slug}/endpoints`, `/embeddings/models`, `/rerank/models`, `/models`, `/models/user` and `/generation`) are an allow-list that may only shrink, in the way of `tests/guards/ratchet-exceptions.json`: when an update fixes one, remove it from the list.
- **The surface.** `tests/guards/PublicSurface.test.ts` checks the package's exports map and that `tsconfig.base.json` lists it; no other package imports it, so the deep-import counts did not grow.

The scripts print a step per line and run offline except `openrouter:update` with a URL and `openrouter:drift`, which carry a timeout.
