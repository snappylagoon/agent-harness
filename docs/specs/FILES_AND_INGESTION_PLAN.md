# Files, attachments and ingestion: plan

Status: F1 to F4 built; F5 (OCR, PDF pass-through per model, image units) remains. Built so far, F1 (storage): the file store port and its local, S3 and memory adapters, the `session_files` table and port, the `files` seam, the narrow-only files settings, and the service layer (`attachFile`, `listSessionFiles`, `getSessionFile`, `readSessionFile`, `deleteSessionFile`, the blob collector and the release of a deleted session's blobs, `host.attach`/`listFiles`/`readFile`/`deleteFile` and the `files` loop). F2 (messages): the `stored_file` message source and `fileRefOf`, the resolver (`IAiFileResolver`, `AiFileResolvingGenerator`) with the capability gate and the text fallback, the `file_list` and `file_read` tools, the branching copy, the transcript line and the embedding of a stored image. F3 (extractors): the extractor port, the text, Word, PowerPoint, Excel and PDF extractors, their safety limits and the worker timeout (`docs/EXTRACTION.md`, including the PDF spike). How F1 and F2 work is in `docs/FILES.md`. F4 (ingestion into search): the `extractors` seam and `files.ingest`, the ingestion state on `session_files`, the `session_file_units` table, the extraction job on the file's own row (the embedder's claim lease, attempts and short units, no lock across an extractor), the `file_unit` vector owner kind through the existing embedding drain, `file_units` as a `session_search` source and a `session_read` scope, `file_read` by unit, and the resolver's text of units for a model that cannot take a document (docs/FILES.md, "Ingestion"). What remains is F5: OCR for scanned pages and images, passing a PDF straight to a model that takes documents, and image units. Where F2 differs from the text below: a text-like file always goes as a labelled text part (not only when the model cannot take it), and a document the model cannot take ends the call with `file_unsupported` until an extractor offers its text (F4 plugs in at the documented seam). The text below is the plan as written. Two goals, in this order:

1. **Attachments.** A person (or a caller) attaches an image or a text file to a session; the agent's model receives it; the agent can read it with a tool. Bytes live in a file store, S3 compatible or a local folder.
2. **Ingestion.** PDFs, Word documents, presentations and spreadsheets are turned into text units (pages, slides, sheets), embedded, and searchable and readable through the tools the agent already has.

Everything follows the rules already in this repository: `AGENTS.md` (naming, short tests, visible commands), the tenant and visibility model of `docs/AGENT_SESSIONS.md`, the embedding drain of `docs/MEMORY.md`, and the public-surface rules of `docs/PUBLIC_API.md`.

## What exists today

| Piece | State |
|---|---|
| File part in a message | `AiFile`: a media type and a source. Source kinds: `uri` (`https://`, `s3://`, `file://`, any scheme), inline `bytes` (at most 32 MB), `provider_file` (one provider's own file id). |
| Media types | A registry of media types, the medium (image, audio, video, text, file) is derived, never stated. |
| Model limits | A model's capabilities declare which media it takes and size limits; a file beyond them is refused with a reason. |
| Bedrock binding | Maps image and video blocks. |
| Multimodal embedding | Turn edges may carry files; the embedder embeds them when the embedding model takes that medium. |
| Search and read | Four tools: `memory_search`, `memory_read`, `session_search`, `session_read`. Vectors live in one table with an owner kind (`edge`, `turn_summary`, `memory_fact`) behind the `IVectorIndex` port. |
| Seams | `storage`, `clock`, `embedding`, `access`, `screen`, `traceStore`, `tenant`. |

## What is missing

1. **No durable file storage.** Inline bytes sit inside message content: rows grow, a branched timeline copies them, nothing deduplicates. The S3 trace store removed in wave 1 never stored attachments.
2. **No resolver.** The `uri` source says "a resolver fetches", but no resolver exists. A binding that needs bytes cannot get them from `s3://`.
3. **No attach path.** No call takes a file with an owner, a tenant, a size limit and a lifetime.
4. **No fallback.** A model that cannot take a file gets a refusal; nothing turns the file into text.
5. **No tool** for the agent to read an attachment.
6. **No extraction** of PDFs, Word, PowerPoint or Excel.

## Principles

- **Messages hold references, not bytes.** A stored message carries a small file reference. Bytes are fetched just in time when a model is called. Replay stays byte-stable because the reference and its content hash never change.
- **Tenant and visibility are database joins, as for search.** A caller sees a file only if the session it belongs to is visible to them. The store key includes the tenant. No tool or resolver may read a file by id alone.
- **Content-addressed, deduplicated per tenant.** The blob is named by its SHA-256. Rows count references; the blob is deleted when the last row is gone.
- **One port, small adapters.** The file store is a port; the local folder and the S3-compatible store are adapters. Extractors are a second port.
- **Nothing runs untrusted code.** Extractors parse, never execute: no macros, no external entities, no network, limits and timeouts, ideally in a worker.
- **Narrow-only limits.** Size and type limits come from the existing settings ladder; a tenant can only narrow what a type allows.

## Part A: attachments

### The file store port

`IFileStore` (in the sessions package, next to the other repositories' ports): `put` (stream or bytes, tenant, expected hash optional, returns key, size, hash), `get` (stream and a ranged read), `head`, `delete`, and optionally `presign` (returns a time-limited URL when the adapter can).

Adapters, each a plugin row providing one new seam, `files`:

- **Local folder.** The default for development and tests. Layout `tenant/aa/bb/<sha256>`; writes go to a temporary file and rename.
- **S3 compatible.** Amazon S3, MinIO, Cloudflare R2. Bun ships a native S3 client (`Bun.S3Client`, present in Bun 1.4.5), so the first version needs no new dependency; verify streaming, ranged reads and presigned URLs against MinIO before relying on it. A shared contract test runs against both adapters; the S3 one uses a MinIO container through Docker (WSL on this machine) and is gated like the pgvector tests.

### The table

`session_files` (snake_case columns): `id`, `tenant`, `session_id`, `message_id` (null until a message references it), `name`, `media_type`, `bytes`, `sha256`, `store_key`, `created_by`, `created_at`, `deleted_at`. One row per attachment of a session; two rows may share a blob.

Deleting a session deletes its rows (the existing cascade); a garbage collector job removes blobs with no rows left. `branchFromMessage` copies the rows of the files its copied turns reference (new rows, same blob).

### The reference in a message

A new source kind in the core message model, `stored_file`, holding the file id (and the hash). It sits beside `uri`, `bytes` and `provider_file`, and is the only kind a session ever stores for an attachment. Callers may still pass inline bytes; `attach` stores them and swaps in the reference.

### Attaching and resolving

- **Attach call:** `attachFile` in the session services and `host.attach(...)` (caller, session, name, media type, bytes or stream). It checks the caller may run the session, the type and size limits, then stores the blob and the row, and returns an `AiFile` reference to put in a message.
- **Resolver step:** just before a model call, a resolver replaces each `stored_file` reference by what that binding takes: inline bytes, a presigned URL when the provider takes URLs, or text (see the fallback). It lives in the request preparation of the agent, behind a small `files` view, so bindings stay unaware of the store.
- **Capability gate:** the existing media limits decide. A file the model cannot take is refused with a named error code (`file_unsupported`, `file_too_large`, `file_not_found`, in the shared error-code home), unless extraction exists (below), in which case the model gets the extracted text and the call records that it did.
- **Redaction and screen:** the file name and any text handed to a model go through the same screen and redact seams as other stored text. Raw bytes are not screened; this is stated in the docs.

### The tools

Two tools in the tools plugin, names in snake_case: `file_list` (the files of the current session, with name, type, size) and `file_read` (a file id and a range: characters for text, page or slide for extracted documents). Both go through the same visibility join as `session_read`.

### Settings

New keys on the existing ladder, narrow-only: `files.max_bytes`, `files.max_per_session`, `files.allowed_types`. `host.doctor()` reports the store in use and warns when `files` is not mounted but attachments are used.

### Tests

- One shared contract test for `IFileStore` (put, get, ranged get, head, delete, dedupe, tenant isolation of keys) run against every adapter.
- Table tests for limits and refusals.
- A feature scenario: attach an image, ask a question, the scripted model receives the bytes; a second tenant cannot read the file; deleting the session removes the blob.
- Guards: the new error codes in their home, no store key built outside the store.

## Part B: ingestion

### The extractor port

`IFileExtractor`: given a stored file (stream), its media type and limits, it yields **units**: `{ index, kind (page, slide, sheet, section), label, text, images }`. Images found in a document are stored as derived files. Extractors are plugin rows of a new extractor registry, chosen by media type.

First extractors:

| Format | Approach |
|---|---|
| Text, Markdown, CSV, JSON, HTML | Native; chunk by structure. |
| PDF | Two paths, chosen per model: pass the PDF straight to a model that takes documents (Bedrock Converse takes PDF and Office documents), or extract text with a PDF text library. Decide the library in a spike (see decisions). |
| Word, PowerPoint, Excel | Office Open XML is zipped XML. Read with a zip and an XML parser, no heavy dependency: paragraphs and headings, slides and notes, sheets and cells. |
| Scanned PDF, images | Optional OCR through a vision model, billed and capped through the side-call helper (spend cap, caller, screen). |

### Storage and embedding

- **`session_file_units`**: `id`, `tenant`, `session_id`, `file_id`, `unit_index`, `kind`, `label`, `text`, `chars`. Derived data; deleting the file deletes its units and vectors.
- **New vector owner kind `file_unit`.** Units are chunked by the existing chunker and embedded by the existing drain: same claim lease, same per-chunk retry, same attempt accounting, same recency index and the `IVectorIndex` port, so brute force, pgvector and tenant bounds apply unchanged.
- **Jobs.** Ingestion is a job on the existing queue: `extract` then `embed`. States: pending, extracting, ready, failed, unsupported. A failed extractor gives up after the same attempt limit and never blocks the queue. No lock is held across a model or extractor call.

### Search and read

- `session_search` gains the file units as one more dimension, ranked with the others; a hit names the file and the unit label ("report.pdf, page 12"). All five modes work (hybrid, semantic, keyword, grep, glob) because units are text.
- `session_read` gains a scope for file units; `file_read` reads one file's units. Citations carry page and slide numbers.
- Visibility is the same database join; a tenant never sees another tenant's units.

### Safety

Size, page count and unzipped-size limits with a ratio check against zip bombs; a timeout per file; no path traversal on zip entries; XML parsers with external entities and DTDs off; no macro or script is executed; no network access from an extractor. Extractors run in a worker so a crash or hang ends only that job.

## Phasing

```mermaid
flowchart LR
  F1["F1 file store: port, local + S3 adapters, files seam, session_files"] --> F2["F2 attach, reference, resolver, capability gate, file_list and file_read, branching copy"]
  F1 --> F3["F3 extractor port, text and Office extractors, PDF, safety limits"]
  F2 --> F4["F4 ingestion into search: units table, file_unit vectors, jobs, search and read scopes"]
  F3 --> F4
  F4 --> F5["F5 optional: OCR for scans, PDF pass-through per model, image units"]
```

Each track is one worktree, in the existing way: characterization tests first, short focused tests, one full `bun test` at a time, visible progress.

| Track | Scope | Rough effort with agents |
|---|---|---|
| F1 | `IFileStore`, local and S3 adapters, contract test, `files` seam, `session_files`, settings, doctor line | 2 to 3 days |
| F2 | `stored_file` source, `attachFile`, `host.attach`, resolver, error codes, tools, cascade and branching copy | 3 to 4 days |
| F3 | extractor port, text, Office, PDF, safety limits, worker | 4 to 5 days; parallel with F2 |
| F4 | units table, owner kind, jobs, search and read scopes, citations | 3 to 4 days |
| F5 | OCR, model pass-through, image units | later |

## Decisions needed (with a recommendation)

1. **Local default location.** A folder under the host's data directory (recommended) or database blobs. A folder keeps the database small and matches S3 semantics.
2. **PDF text library.** Spike two candidates on a few real documents (text, multi-column, scanned) before choosing; prefer a pure TypeScript or WASM library with no native build. Recommendation: spike first, decide in F3.
3. **Office extraction.** Own small parsers over a zip and XML library (recommended, tiny surface) versus a bundled third-party document library.
4. **Which model path for PDFs.** Direct pass-through when the model takes documents (better layout), extraction otherwise. Recommendation: both, pass-through preferred when the capability says so.
5. **Retention.** Keep originals for the life of the session; delete with the session (recommended). A per-tenant retention setting can come later.
6. **Limits.** Defaults proposed: 32 MB per file (the inline ceiling already in the message model), 20 files per session; both narrow-only settings.
7. **Uploads from outside the process.** The host has no HTTP server, so `attach` takes bytes or a stream. A multipart upload endpoint belongs to an API layer, not this plan.
8. **Public API.** `attachFile`, `host.attach` and the `files` seam become public entries deliberately, with a changelog line under "Changed (public API)".

## Risks

- **Large files and memory.** Streams end to end; the 32 MB inline ceiling remains for inline bytes only.
- **Extractor quality.** PDF layout is lossy. Keep the original, record the extractor and its version on each unit set so re-extraction is possible.
- **Cost.** OCR and embedding of big documents cost money. The embedding drain already caps per pass; OCR goes through the side-call spend cap; large documents show their unit count in `doctor` and in the job status.
- **S3 client coverage.** Bun's S3 client must pass the contract test against MinIO (streaming, ranges, presign). If it does not, the fallback is a small signed-request client of our own, not an SDK.
- **Prompt injection through documents.** Extracted text is data: it goes into prompts inside the existing escaped data tags, never as instructions.

## Not in the first version

Virus scanning (a hook point is left), direct browser uploads with presigned PUT, audio and video transcription, editing or generating files, remote connectors (Drive, Slack, Confluence), per-page image embedding beyond the multimodal edge embedding that exists, and OCR (F5).

## Acceptance

One consumer test through the host only: attach a PDF and a PNG to a session, ask a question about each, the scripted model receives the image bytes and the extracted PDF text; `session_search` finds a sentence from page 3 and cites "page 3"; a second tenant sees nothing; deleting the session removes the blobs, units and vectors; `host.doctor()` shows the store and no warnings.
