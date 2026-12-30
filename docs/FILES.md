# Files

Where the bytes of attachments live, and how a session keeps them. The plan is `docs/specs/FILES_AND_INGESTION_PLAN.md` (Part A). Built: the file store port and its three adapters, the `session_files` table (docs/STORAGE.md), the `files` seam and `createHost({ files })`, the service layer below, and (F2) the reference a message holds, the resolver and capability gate, the `attachment_list` and `attachment_read` tools, the copy on branching and the embedding of a stored image. (F4) Ingestion: an attached document is read into text units (pages, slides, sheets) that `session` (ops `search` and `read`) and `attachment_read` find and cite, and that a model without document support receives as text (the last section). OCR and passing a PDF straight to a model that takes documents are not built (F5).

# File store

## The port

`IFileStore` (`packages/sessions/src/files/FileStore.ts`):

| Method | Does |
|---|---|
| `put({ tenant, data, sha256?, maxBytes? })` | Stores bytes or a stream, returns `{ key, sha256, bytes, existed }`. Idempotent for the same bytes. |
| `get(tenant, key, range?)` | A stream, optionally a byte range (`start` inclusive, `end` exclusive), or `null` when missing. |
| `head(tenant, key)` | `{ bytes }` or `null`. |
| `delete(tenant, key)` | Whether there was a blob. Deleting what is not there is not an error. |
| `presign(tenant, key, { expiresSeconds })` | A time-limited URL, or `null` (local and memory, or a missing key). |

The store knows nothing of sessions: who may read a file is the `session_files` rows, not the store.

## Layout and rules (all adapters)

A blob is `<tenant>/<aa>/<bb>/<sha256>`, `aa` and `bb` being the first two byte pairs of the lower-case hex hash. The checks live in `packages/sessions/src/files/Layout.ts`, shared by the three adapters:

| Rule | Refusal (`FileStoreError.code`) |
|---|---|
| Tenant is 1 to 128 characters, does not start with `.`, has no `..`, `/`, `\`, `:*?"<>\|`, control characters or NUL | `invalid_tenant` |
| A key is exactly the layout for that tenant and a 64-hex hash | `invalid_key` |
| An adapter never serves, deletes or presigns a key under another tenant than the one given | `invalid_key` |
| The data is hashed while it is read; reading stops as soon as it passes `maxBytes` (default 32 MB) | `too_large` |
| An expected `sha256` that differs from the data's | `hash_mismatch` |
| A backend failure (not "missing") | `store_failed`, with the cause |

## Adapters

- **`LocalFileStore({ directory })`**: stages and flushes bounded bytes in `.tmp`, then uses a durable store-local SQLite owner shared by all instances. Admitted objects are linked exclusively into never-reused `.local-blobs/objects/<objectId>/blob` paths; canonical tenant/hash keys resolve through the mapping. Unowned puts and existing canonical files remain legacy data and stay readable. Same-authority puts deduplicate; foreign or unverified ownership is retained. Exact canonical keys and physical path containment are checked, including legacy fallback. Owned cleanup requires verified private POSIX ownership/modes or a fresh Windows native owner/DACL check, plus hard links and reliable SQLite locking/sync. Windows verification is read-only and refuses unprovisioned private roots, unsupported ACLs, reparse points, unsafe ancestors, remote volumes and non-NTFS filesystems; it never changes ACLs. See [SESSION_TRACE_CLEANUP.md](SESSION_TRACE_CLEANUP.md) for proof, crash and replacement rules.
- **`S3FileStore({ bucket, endpoint?, region?, accessKeyId?, secretAccessKey?, sessionToken?, credentials?, prefix? })`**: bounded in-memory hashing before upload. Smithy signs PUT, ownership coordination and exact-version DELETE requests; Bun's native S3 client still serves reads, ranges (`slice`), `head` (`stat`) and presigned URLs. Canonical tenant/hash keys and tenant deduplication are unchanged. `credentials` may asynchronously return access key, secret key and optional session token; explicit options take precedence, followed by that provider, then the usual S3/AWS environment defaults. Credentials are never part of cleanup identity. See the S3 ownership rules below.
- **`MemoryFileStore()`**: a map per tenant, for tests of other pieces.

The adapters are not in a public entry; a program gives the host a store (`createHost({ files })`: an instance, or the options of a `files` row).

### S3 version ownership

A successful object PUT may return `x-amz-version-id`. Only that response can create a cleanup proof: `{ backendIdentity, authorityId, generationId, objectId }`, where `objectId` is the exact nonempty, non-`null` version ID. HEAD can compare a current version against an existing proof; it can never create one. Legacy objects, missing/null version IDs and uncertain writes stay retained. An invalid or implicit namespace cannot create a proof.

Each canonical key has a durable `.blob-ownership/<tenant>/<aa>/<bb>/<sha256>` record inside the configured prefix. Conditional PUT (`If-None-Match: *` or `If-Match: <ETag>`) updates it, with a fresh revision to prevent ETag reuse. This record coordinates independent application databases sharing the bucket/prefix; a database-local reference count alone cannot authorize S3 cleanup.

| Current state and event | Result |
|---|---|
| Absent/deleted, object absent, admitted write | Claim writing before exclusive object PUT; successful version receipt becomes owned |
| Owned, matching authority/generation and current version | Deduplicate with the persisted original PUT proof |
| Owned, foreign/unadmitted writer or changed current version | Permanently retain before returning a deduplicated reference |
| Retained | Reads and deduplication continue, no cleanup proof |
| Owned, matching exact proof and delete claim CAS succeeds | Fence writers as deleting; DELETE uses only `?versionId=<objectId>`; acknowledge deleted |
| Writing/deleting observed by a competing writer | Retry up to eight observations with bounded backoff; exhaustion fails before upload and releases only that caller's database writer token |
| Upload/delete explicitly rejected or locally proven unsent | Restore the prior safe state only by CAS against the exact installed claim ETag; absent upload state restores to a durable deleted tombstone |
| Recovery ETag lost, recovery acknowledgement uncertain, or native completion ambiguous | Preserve the fence; never overwrite another revision |
| Writing/deleting after crash or uncertain completion | Block new admissions; retain for explicit recovery; never expire by time |

Ownership records are not removed by blob cleanup. All application writers in a managed namespace must use this adapter. The application needs GET/PUT permission for the reserved ownership prefix and `DeleteObjectVersion` for owned blob versions. Bucket policy must protect ownership records from external deletion/rewriting and require a service with strongly consistent reads, immutable version IDs and correct conditional PUT semantics. External administrators can invalidate these guarantees. Ordinary explicit `delete()` retains its original manual-delete semantics; the collector uses only `deleteOwned()`. Versioning suspension yields unowned/null-version writes, never fallback unversioned cleanup. A replaced current version is never deleted by an older proof.

Native signed requests have a 30-second transport timeout, no redirects and no automatic retries; ownership CAS contention is bounded at eight attempts. A transport timeout does not prove remote cancellation. Uncertain writing/deleting records intentionally block reuse until explicit recovery. An endpoint must be an HTTP(S) origin. Prefixes are either empty or slash-terminated ASCII URL-unreserved segments: empty/dot/dot-dot segments, backslashes, encoded punctuation, and the reserved `.blob-ownership` segment are refused before stream or storage I/O. This prevents distinct ownership records from controlling one physical key. Only trusted preparation failures and explicit rejection responses (400/401/403/404/405/409/412/429) prove native noncompletion; network errors, 5xx and errors after successful native I/O do not. The existing `cleanupWriteFailureSettled` hook feeds durable writer settlement; no shared ownership interface changes are needed. No new SDK dependency is fetched: the implementation uses the existing locked `@smithy/signature-v4` 5.7.5 and `@smithy/core` 3.41.1 (`transport` and `serde` subpaths); both are declared directly, at those exact versions, by the sessions manifest and its lockfile workspace entry. No installation/build validation was performed for this follow-up.

## The contract test

`tests/files/FileStoreContract.ts` is a function, `fileStoreRules(name, open)`, that registers the same tests for any adapter: round trip, same bytes twice, concurrent puts, tenant isolation, invalid tenants and keys (tables), `too_large` (and that a stream stops early), `hash_mismatch`, ranges (table), head, delete, presign. `tests/files/Memory.test.ts`, `tests/files/Local.test.ts` (a temp folder, removed after) and `tests/files/S3.test.ts` call it.

## How the S3 test runs

`tests/files/S3.test.ts` needs an S3 compatible server. `tests/db/MinIO.ts` starts one in Docker (`docker`, or `wsl docker`), like `tests/db/Pgvector.ts`:

- a container named `<project name>-test-minio-<pid>` on a free local port, MinIO first (`minio/minio`, a folder of its data directory is the bucket), then `adobe/s3mock` when the MinIO image cannot be pulled; `S3_TEST_IMAGE=minio` or `=adobe` forces one;
- a bounded wait for health (60 s), printing `STALE: ...` and failing on a hang;
- the container is removed when the tests end and when the process exits, even after a failure; no other container is touched.

`S3_TEST_URL=http://access:secret@host:port/bucket` uses a server that is already running (the bucket must exist). With neither Docker nor the URL the S3 tests are skipped with a warning. The versioned ownership cases create and enable a separate bucket only in the disposable MinIO container, never in an external bucket; container teardown removes its versions. The existing bucket exercises unversioned retention. Focused in-memory ownership and signer fixtures do not open sockets.

## The service layer

`packages/sessions/src/services/SessionFiles.ts`, public from `@agent-harness/sessions/services`. Each function takes the env and one input; the unit is the caller's, and so is the commit (the host methods commit).

| Function | Right needed | Does |
|---|---|---|
| `attachFile(env, { caller, sessionId, name, mediaType, data })` | run the session | Stores bytes or a stream and adds the row; returns the `SessionFile`. |
| `listSessionFiles(env, { caller, sessionId })` | view | The live files, oldest first. |
| `getSessionFile(env, { caller, fileId })` | view | One live file. |
| `readSessionFile(env, { caller, fileId, range? })` | view | `{ file, stream }`, the stream from the store under the row's tenant; `range` is `{ start, end? }`. |
| `deleteSessionFile(env, { caller, fileId })` | run | Marks the row deleted; the blob is left to the collector. |

Refusals (codes in `AiErrorCode`, `core/src/ErrorCodes.ts`):

| Code | Class | When |
|---|---|---|
| `files_not_configured` | `SessionRefused` | `env.files` is null (no store mounted). |
| `file_too_large` | `SessionRefused` | Over `files.maxBytes` of the session's type (checked on bytes before the put, and while a stream is read). |
| `file_limit_reached` | `SessionRefused` | The session already has `files.maxPerSession` live files. |
| `file_unsupported` | `SessionRefused` | The media type is not in `files.allowedTypes`. |
| `file_not_found` | `SessionNotFound` | No such live file, or the caller may not see its session (the same answer: existence is not leaked), or the blob is gone from the store (also logged). |

The limits are `filesPolicy` of the session type's stored settings. A media type is looked up in the media registry (case, parameters such as `; charset=` and aliases are normalised: `TEXT/Plain; charset=utf-8` is `text/plain`); one the registry does not know is stored as `application/octet-stream`, which is then checked against `allowedTypes` like any type. The name is for display: control characters are removed, `/` and `\` become `_`, it is cut to 255 characters, and a name that is empty or only dots becomes `file`.

### Blob storage and reference publication

`attachFile` validates, stages bounded bytes and commits its writer claim before store I/O, then publishes the reference and removes the writer in one transaction. No row lock is held across put. A proven put failure or confirmed publication rollback records a durable terminal fact for bounded reconciliation and orphan cleanup; uncertain commits or rollbacks retain the writer. Two attaches racing at `maxPerSession - 1` can still both pass the count check.

### The lifecycle of a blob and the collector

A blob belongs to a tenant and is shared by every row of the tenant with the same bytes (same `sha256`). Last-reference cleanup requires both a durable ownership claim and backend-native conditional deletion of the exact object. Memory implements this fence; Local implements it for admitted immutable objects with durable native coordination. Local legacy/unproven objects and unversioned or unverified S3 objects remain retained. A reference count or namespace identity alone cannot authorize deletion.

- **`deleteSessionFile`** marks the row; it stops counting at once. The blob stays.
- **`collectFileBlobs(env, { limit })`** attempts at most 64 due intents. It claims the canonical blob exclusively, checks every reference class while publishers are fenced, commits before conditional store I/O, and acknowledges the same generation by version. Durable ticket rotation and keyset discovery prevent blocked oldest candidates from starving later work. It returns `{ examined, released, kept, rowsPurged, failed }`.
- **`releaseFileBlobs(env, handles)`** records durable intent and uses that same collector for immediate release, capture cleanup and retry. With no store, both do nothing.

Writers stage bounded bytes, register before put, and hold their durable claim through actual completion and reference publication. Proven put failure or confirmed publication rollback creates a terminal settlement record; ambiguous operations keep their tokens. Branches fence publication without put. Creation captures stable nonsecret local/S3/memory identity; unverified legacy bytes, changed stores, mismatched keys and uncertain crashed operations remain retained. A deleting generation cannot be reused until actual completion is acknowledged. Session deletion records intents before removing attachment rows and returns while another attachment is blocked. Known completed generations can be acknowledged after restart without repeating deletion. Uncertain operations never expire by time alone. See [SESSION_TRACE_CLEANUP.md](SESSION_TRACE_CLEANUP.md).

## Through the host

`host.attach`, `host.listFiles`, `host.readFile` (`{ caller, fileId, range? }`, returns `{ file, stream }`) and `host.deleteFile` are the services in a unit of their own, committed; `host.deleteSession` deletes the session, records durable blob cleanup and releases verified last-reference blobs after commit while retaining trace files; `host.collectFiles(limit?)` is one collection now. `host.start()` runs the collector (`loops.files`, default every 600 s, configured batch 100 with at most 64 attempts per pass) when a store is mounted. `host.doctor()` shows the store, its limits and the collector's interval, and warns when a store is mounted and the loop is off. See docs/HOST.md.

# A file in a message

## The reference

An attachment is in a message as a `file` part whose source is `{ kind: "stored_file", fileId, sha256 }` (`AiStoredFileSchema`, `core/src/Messages.ts`): the id of its `session_files` row and the hash of its bytes. It is the only kind a session stores for an attachment. `fileRefOf(sessionFile)` (`sessions/services`) makes the part: the media type, a name, the source. A text or document file is named as such files must be (letters, digits, single spaces, hyphens, brackets: `my notes.v2.txt` is `my notes v2`); the row keeps the display name. A file stored as `application/octet-stream` has no reference (`file_unsupported`): no model takes it. The registry knows `application/json` and `application/yaml` as text, besides `text/*`.

```ts
const file = await host.attach({ caller, sessionId, name: "plan.png", mediaType: "image/png", data });
await host.generate({ caller, sessionId, message: AiMessageSchema.parse({ role: "user", content: [{ kind: "text", text: "what is this?" }, fileRefOf(file)] }) });
```

No binding takes this kind: a binding, and the client in front of them, that gets one refuses the call (`unsupported_source`), so a reference that was not resolved never reaches a provider.

## The resolver

Just before a model call, `AiFileResolvingGenerator` (`core/src/FileResolver.ts`) wraps the generator the loop calls and replaces each `stored_file` part of a sent message by what `IAiFileResolver.resolve(ref, capabilities)` returns: inline bytes, or a text part, or an error that ends the call. It is never stored: the stored context, the turn's messages and the `model.requested` event keep the reference (the call's `started` notice names the reference again), so replay is byte-stable and the bytes exist only in the outgoing request. The engine and the bindings know nothing of the store. A turn installs it on its agent (`agent.resolveFilesWith`, `TurnExecute.ts`) when the environment has a file store; `sessionFileResolver(env, session)` (`services/SessionFileResolver.ts`) is the implementation:

| Check | Result |
|---|---|
| The row is live, of this session and tenant, and its hash is the reference's | otherwise `file_not_found` (the same answer for another session, another tenant, a deleted row, a wrong hash, a missing blob: nothing leaks) |
| The gate (below), from the row's type and size, before any fetch | otherwise `file_unsupported`, naming the file and the reason |
| The blob is read through the store under the row's tenant, outside any write | bytes, or the text part |

A resolved file is fetched at each model call of the turn (a tool loop fetches it again); there is no cache.

**CLI and ACP prompts.** An external harness gets a rendered prompt, not a model request, so `conversationPromptResolved` and `continuedConversationPromptResolved` (`agent/src/harness/cli/Prompt.ts`, awaited by `CliHarness.hosted` and `AcpHarness.signals`) resolve the stored files of a copy of the context with the services' file resolver before rendering: the text-only capabilities inline a text file (or the units text of a document) as its labelled text part, with the same cap and escaping, and the `[label](attachment:<id>)` link becomes the label. A file that cannot be read (a missing blob, an unsupported medium) keeps its link and gets a short `[attachment "…" was not inlined: …]` note instead of failing the turn. The stored messages keep their `stored_file` reference.

## The gate and the text fallback

`aiFileDelivery(capabilities, { mediaType, bytes })` decides from the row alone:

| The file | Goes as |
|---|---|
| Text-like (`text/*`, markdown, csv, json, xml, html, yaml; the registry's text rows) | a text part, whatever the model takes: `<file name="notes.txt" media_type="text/plain">\n...\n</file>`, decoded as UTF-8 (not UTF-8 is `file_unsupported`), cut at 100,000 characters or the model's text limit with the shared marker (`…[N more characters not shown]`), and unable to close its own block |
| Another medium the model takes, within its limits (`mediaLimitViolation`: formats, bytes) | inline bytes |
| Anything else (an image to a text model, a PDF to a model with no documents, a file over a limit) | the call ends `file_unsupported`: the call fails like any call failure (`model.failed`, the turn ends `failed`) |

**The extractors' text.** A document the model cannot take is `refused` by the gate. The resolver (`unsupportedFile` in `SessionFileResolver.ts`) then offers the text of its units instead when it has any (see "A model that cannot take a document" below); only a file with no units to offer ends the call `file_unsupported`.

## The tools

`attachment_list` and `attachment_read` (plugin `tools-files`, `plugins/tools/src/Files.ts`, a plugins row `file-tools`; the runtimes are `fileTools` in `sessions/src/FileTools.ts`) are built like the search tools and registered once for every harness. They are about the session the call runs in: the loop gives the call its conversation id (a session's id without dashes; `AiToolInvocation.conversationId`), and both go through `listSessionFiles`, `getSessionFile` and `readSessionFile`, so visibility and tenant rules are those of the host methods. A file of another session is `file_not_found`; a call that runs in no session is `no_session`. Note: the names are `attachment_list` and `attachment_read` so that they do not clash with the working-folder tool `file_read` (docs/PLUGINS.md); both sets can be mounted in one host.

| Tool | Arguments | Gives |
|---|---|---|
| `attachment_list` | none | `{ files: [{ id, name, media_type, bytes, ingest_state, unit_count? }] }`, oldest first; `unit_count` once the file is `ready` |
| `attachment_read` | `file_id`, optional `from` and `to` (character offsets), `unit` and `to_unit` (unit indexes from 0, inclusive), `max_chars` (200 to 40,000; 20,000 by default) | for a text-like file: `{ file, readable: true, total_chars, from, text }`; `text` is cut with the shared marker over the cap and `cut_at` is the offset to read on from. For an extracted document (Word, PowerPoint, Excel, PDF), the same shape over its units joined, each under `[label]` (`source: "units"`). With `unit`/`to_unit`: `{ file, readable: true, unit_count, units: [{ unit, kind, label, text, truncated? }], next_unit? }`, up to the cap. A file with no units says why: `{ file, readable: false, ingest_error?, message }` (waiting, failed with its code, unsupported, skipped; not an error) |

A result is data: a lead says so, and a tag of ours in a file's text is defused (`&lt;`).

## Branching

`branchFromMessage` gives each file its copied messages reference a row of its own in the new session (`SessionFileBranch.ts`): a new id, the same blob, hash, name and type, and rewrites the references in the copied messages and in the copied turns' stored requests. The source is unchanged. The resolver's same-session rule holds in the branch, and `countRefs` counts both rows, so the collector keeps the blob while either session has it; deleting the original session leaves the branch able to read the file. A reference to a file that was already deleted is left as it was and resolves to `file_not_found`. Regenerate and edit-and-regenerate stay in one session and copy nothing.

## Transcripts and embedding

- The transcript that summaries, facts and the other operations read (`transcript()`, `core/src/operations/Inputs.ts`) has a line for an attachment, `(attached the file <name>, <media type>)`, never its bytes; the name is neutralised like any text said.
- An edge whose message holds a stored image is embedded when the model takes images: the embedder reads the row while it plans (no store call yet), ends its unit, and only then fetches the blob under the row's tenant, so no lock is held across a store call. A blob that is gone, or a model that cannot take the medium, skips that part with a recorded reason (`no_bytes`, `unsupported_media`) and the rest of the edge is embedded; a store that fails (not "missing") leaves the input for the next pass and costs no attempt. A stored text file is not embedded by the edge: it is skipped (`no_bytes`).

# Ingestion

A document attached to a session is read into **text units** (a page, a slide, a sheet, a section) by the extractors of docs/EXTRACTION.md, and the units are searched and read like the rest of the session's history. Plan: docs/specs/FILES_AND_INGESTION_PLAN.md (Part B).

## The state on the file

`session_files` carries the ingestion state (docs/STORAGE.md): `ingest_state`, `ingest_attempts`, `ingest_error`, `ingested_at`, `extractor` and `extractor_version`, `unit_count`, and the job's lease (`ingest_claimed_by`, `ingest_claimed_until`). Columns on the file were chosen over a table of jobs because the state is one-to-one with the file, `host.attach`, `listFiles` and the tools show it with no join, the queue is the file's own index (`ix_session_files_ingest (ingest_state, created_at)`), and the claim lease needs no table of its own. It is the embedder's pattern, on the row.

| `ingest_state` | Means |
|---|---|
| `pending` | An extractor takes its type and `files.ingest` is on: waiting for the job |
| `extracting` | The job holds it (a lease; a dead worker lets go by the clock, and that costs one attempt) |
| `ready` | Its units are stored (`unit_count`; a file with no text, a scanned PDF, is `ready` with 0) |
| `failed` | The extractor could not read it; `ingest_error` is a stable code: `corrupt`, `too_large`, `limit_exceeded`, `timeout` (the extractor's `FileExtractionCode`), or `screen_failed`, `blob_missing`, `given_up` (`FileIngestError`) |
| `unsupported` | The extractor refuses the type by design (an old `.doc`: `ingest_error` `unsupported`) |
| `skipped` | Not ingested: no extractor took the type at attach (an image), no extractors were mounted, or `files.ingest` was off |

At attach (`attachFile`) a file is `pending` when `env.extractors` takes its type and the session type's `files.ingest` is on, else `skipped`. A type the media registry does not know but an extractor takes (a presentation: no provider takes it) is stored under its own media type instead of `application/octet-stream`, so it can be ingested; it cannot be put in a message (`fileRefOf` says `file_unsupported`), but it is searched and read through the tools. A branch copy of a file (`branchFromMessage`) starts `pending` again when the source was waiting or extracted (its units belong to the source's session) and keeps `failed`, `unsupported` or `skipped`.

`files.ingest` (boolean, default true) is a session setting on the ladder like the other `files.*` keys, and narrow-only: a type or a call can turn it off, never on (`host.explain("files.ingest")`).

## The job

`ingestPending(env)` and `drainIngestion(env)` (`services/SessionFileIngest.ts`; public from `sessions/services`), and `host.drain()`, which runs extraction first and then the embedder, and returns the embedder's outcome with `extraction` (null with no extractors). The loop `embedding` runs it, so a host with extractors and no embedding still extracts. One pass takes at most 5 files, oldest first:

1. **Claim**, in a short unit: the waiting files are selected (`FOR UPDATE SKIP LOCKED` on PostgreSQL), set `extracting` with a lease (`CLAIM_LEASE_MS`, 10 minutes) and the unit ends.
2. **Extract**, with no unit open and no lock held: the blob is read from the store, `FileExtractors` runs the extractor under its limits and timeout (a Worker it can terminate), and the text and label of each unit go through the host's screen when one is mounted.
3. **Write**, in one short unit: the sessions' keys (`FOR KEY SHARE SKIP LOCKED`), then the files' rows (`FOR UPDATE SKIP LOCKED`); only a file still live and still claimed by this pass is written, so a file deleted meanwhile, or its session, gets nothing. The units replace the old ones (with their vectors and jobs), each is queued for embedding when the host has an embedding, and the file is `ready`. Lock order as everywhere (docs/REVIEW_GUIDE.md): sessions, then rows.

A `FileExtractionError` is never thrown out of the drain. `unsupported` ends `unsupported`; `corrupt`, `too_large` and `limit_exceeded` end `failed` at once with their code (a second try would say the same); a `timeout` is one attempt, and after `min(embedding.maxAttempts, 5)` (the embedder's limit) the file is `failed`. A file store that fails (not "missing") costs no attempt: the file waits for the next pass.

**The screen.** Unit text is the file's own content, which the file store keeps unscreened and the user attached on purpose; it is not a model's free text. So with no screen mounted it is stored as it is (a cause's detail, by contrast, is dropped without a screen), and this is the one exception to that default. With a screen mounted, text and label go through it, and a screen that throws makes the file `failed` (`screen_failed`).

## Units, vectors and search

`session_file_units` (docs/STORAGE.md; port `ISessionFileUnits`): `id`, `tenant`, `session_id`, `file_id`, `unit_index`, `kind`, `label`, `text`, `chars`, `extractor`, `extractor_version`, `created_at`. Units go with their file (`deleteSessionFile`, the blob collector's purge), with their session (`deleteSession`) and when the file is extracted again.

Each unit is a vector owner of kind `file_unit` (owner id: the unit's id; docs/MEMORY.md): the embedder's drain chunks its label and text with the existing chunker for the model's limits and embeds it with the claim lease, the per-chunk retry and the attempt accounting of the other kinds, and a model change requeues it. With `embedding: none` the units are still stored and found by keyword, grep and glob. `session` op `search` returns them as a result kind (`file_unit`) next to turn edges and summaries; `session` op `read` has the scope `file_units`; `attachment_read` reads them (the tools table above, and docs/MEMORY.md).

## A model that cannot take a document

When the gate refuses a document (the model takes no files, or the file is over its limits) and the file has units, the resolver sends their text as one labelled text part, each unit under a heading that names the file and the unit ("## report.docx, section Risks"), capped by the shared helper at the model's text limit. When the units are not ready (`pending`, `extracting`, `skipped`) and an extractor is mounted, the resolver extracts the file now, bounded by the extractor's limits and timeout with no unit open, stores the units in a short unit of its own (unless `files.ingest` is off for the session, then they are used for the call only) and sends them. A file with no units to offer (an image, a failed extraction, no extractors) ends the call `file_unsupported` as before.

## Composer paste and send delivery

The composer stages readable pasted images/files and converts text above 2,500 Unicode code points OR 100 logical lines into a UTF-8 text File. Normal text retains browser-default caret/selection paste. Generated text has Inspect, Remove and Move into message actions. Paste itself does not upload anything. Attachment-only Send is supported, subject to existing server/session/model limits.

Both existing-chat and new-session sends keep files.attach receipts and include current-batch stored_file references in the SDK structured user message. A successful upload alone does not include that file in a turn. Previously stored session files are not implicitly added to every message. The existing resolver enforces identity/hash/access, supported model media and the text cap of at most 100,000 characters or the model's lower limit; a text attachment does not bypass context limits.

Completed upload receipts survive known-failure retries. An unknown upload acknowledgement requires inspection and explicit removal of its local entry before continuing, without automatically duplicating or deleting a potentially committed server file. Original creation/start request keys protect uncertain retries; failures restore the captured payload without overwriting newer input. Native OS paste/undo and platform-specific MIME exposure remain unverified; synthetic extraction and actual fake-resolver byte delivery are tested.


## Folders named in the composer

The composer recognizes Windows drive paths and UNC shares, including quoted paths with spaces (`pathsIn` in `apps/agent-harness-app/src/features/chat/FolderPaths.ts`). Typing, pasting or sending a path grants no additional access. You can send the message without answering a suggestion.

In a project, `projects.repos.inspect` checks the path without changing project membership. Review the path above the message box and choose **Add repository** for a Git checkout or **Add folder** for a plain folder. Both use `projects.repos.add`. Choose **Not now** to dismiss the suggestion for this draft. Each path has its own confirmation.

Outside a project, **Add folder** gives the open chat access through `session.folders.add`. Before a chat exists, it adds the folder to the global list for new chats through `workspace.folders.add`. Both use `ask` access. The host validates additions, and **Undo** removes a successful addition from the same list.

Not verified in the desktop window: the paste handler is exercised in happy-dom with a fake clipboard event and the demo backend (`tests/app/FolderPathsUi.test.tsx`), and the pure parts in `tests/app/FolderPaths.test.ts`; a real paste from the Windows clipboard and the real host's refusals were not clicked through.

### The `path` question

`ask_user_question` takes a question of `kind: "path"` with `params: { kind: "folder" | "file", title?, default_path? }` (`AiQuestionKind`, `AiPathKind`, `AiPathParamsSchema` in `packages/core/src/ask/Asks.ts`; a choice question is the default and takes no params). The model uses it when it needs a place it cannot find (the images folder of the example) instead of guessing one. In the composer's context menu (docs/APP.md) it is a text field for the path and, in the desktop app, a **Choose folder…** or **Choose file…** button that opens the system dialog through `native.pickPath` (the Tauri dialog plugin's `open`, covered by the existing `dialog:allow-open` permission) with the model's title and start folder; a plain web page has no dialog, so the field is all there is. The path is the question's reply as the person's own text (`custom`, `chosen` empty); the model reads `{ question_id, question, kind: "path", path }`. A folder, picked or typed, is also given to the file tools as above, before the answer goes. A path question may always be left empty: that is a decline, and the model reads `declined: true` with "do not guess one" (a required path question does not block the Send). The text of the tool and the system prompt are unchanged (docs/SYSTEM_PROMPT.md; they are under the evidence gate), so the model learns the kind from the tool's schema only; making it ask for a missing folder by default needs a prompt change with a benchmark report.

## Attachments in messages

Website file transfers in a native Browser pane are separate from session attachments. A website upload uses its native chooser; a download uses the app's confirmation and Save As picker. Neither automatically adds a file to a session message or exposes it to the model. See [BROWSER.md](BROWSER.md) for transfer status, cancellation, permissions and workspace profile behavior.

The chat displays references from each message's own content, preserving occurrence order in live feeds, replay and stored history. A file's session association or nullable message_id does not assign it to every message. Attachment-only messages remain visible. PNG/JPEG/GIF/WebP and other supported raster previews use authenticated files.get/files.read calls and owned blob URLs, without credentials in image URLs; SVG and active formats are not rendered inline. Text is plain, with a bounded 4-KB preview and a truncation label for larger files. Metadata cards link to the existing file detail route. Deleted files remain visible as unavailable references; transient preview failures can be retried. Unmount or reference changes abort pending reads, ignore late results and revoke URLs.

# Viewing a granted file (`files.view`)

The read-only file viewer reads one file of a folder the explorer lists (`files.tree`). The method is `files.view`, `GET /api/v1/harness/files/view`, any caller (the access policy gates the session or project): it is not `files.read`, which is the attachment byte download above. Its host method is `filesView` (docs/HOST.md).

| | |
|---|---|
| Input | `session_id` and/or `project_id` (at least one; both: the session's workspace decides the roots), an absolute `path`, optional `max_bytes`. With `session_id` and `turn_id`, `path` may be relative to the turn's workspace |
| Result | `{ path, content, size, mtime_ms, truncated, encoding, bom, line_ending }` |
| Cap | `max_bytes` defaults to 1 MiB (`FILE_VIEW_DEFAULT_BYTES`); a larger value is clamped to 2 MiB (`FILE_VIEW_MAX_BYTES`); both live in `packages/protocol/src/FileView.ts` (re-exported by core) |
| Over the cap | `file_too_large` (413) with `size` and `maxBytes`, never content, so `truncated` is always false |
| Binary | a NUL byte in the first 8 KB is `binary_file` (422), never content |
| Outside the roots | `path_not_granted` (403): a path whose real location (links resolved) is not inside a granted root, a folder, `..`, or a missing path |
| BOM | a leading UTF-8 BOM is stripped from `content` and reported as `bom: true` |
| Line endings | `line_ending` is `lf`, `crlf` or `mixed` (no newline is `lf`); the content keeps its endings as they are |

The app caches an answer under `keys.files.view(projectId, path)`; the explorer's refresh invalidates every one of the project (`keys.files.viewOf`).

**In the app.** In the right sidebar Files tab, Enter or a double click on a file opens it in a file tab of the main-area dock, a read-only CodeMirror 6 viewer (a single click only selects; opening the same file again focuses its tab; the tree stays in the sidebar). The viewer is lazily loaded, so it is not in the entry bundle. Highlighted languages: JavaScript, TypeScript, JSX, TSX, JSON, CSS, HTML, Markdown, Python, Rust and YAML; any other file is plain text. A document with a line over 100 000 characters is shown unwrapped and with no language. Limits: the read is capped at 1 MiB by default (2 MiB at most); a larger file shows a "too large" message with the size and the limit, a binary file a "binary" message, a path outside the granted folders a "not granted" message, each with a Retry button. See [APP.md](APP.md) for the viewer's states and files.

Assistant transcript links open in the same viewer. Use Markdown destinations such as
`src/main.ts:12:3`, `</C:/My Repo/src/main.ts#L12>`, or
`file:///C:/My%20Repo/src/main.ts#L12C3`. Line and column numbers are one-based.
Spaces can be enclosed in angle brackets or written as `%20`. A range opens its
first position, and positions past the end clamp to the file. The tab remembers
the turn, path and most recent position for that link when reopened.

The host checks that the caller can view the originating session and that the
turn belongs to it. Relative paths resolve against the saved turn workspace, or
the session's current workspace for older turns without a saved workspace. File
reads still require the real path to be inside a currently granted root. A chat
bound to a task folder reads from its granted worktrees. A local `file:` URL is
handled inside the app.

# Finding files by name (`files.find`)

The composer's `@` mention searches the granted folders by name. The method is `files.find`, `GET /api/v1/harness/files/find`, any caller (the access policy gates the session or project); its host method is `filesFind` (docs/HOST.md). It is read-only and never returns file content.

| | |
|---|---|
| Input | `session_id` and/or `project_id` (at least one), `query`, optional `kind` (`file` or `folder`) and `limit` |
| Result | `{ items: [{ name, path, dir, kind, root }], truncated }` |
| Roots | those of `files.tree`: a session's workspace and shared folders; a project's folder, then its repos; with both ids and the session in a workspace of the project, the worktrees of that workspace (docs/PROJECTS.md, "Explorer roots"). A root inside an earlier one is walked once. No root is an empty list |
| Skipped | the folders `file_read` op `list` skips, and a Rust build output folder (a folder named `target` whose parent holds `Cargo.toml`, or that holds `.rustc_info.json` or `CACHEDIR.TAG`); a link is neither listed nor followed; each folder is proved inside its real root (`lstat`ed as a plain folder and checked against the real root) |
| Ranking | without case: name starts with the query, then name contains it, then path contains it; shorter paths first. An empty query lists the shallowest entries |
| Limit | `limit` defaults to 30 and is clamped to 100 |
| Bounds | the walk goes one depth level per round (the top level of every root, then every folder the round before found) and visits at most 40000 entries in at most 1.5 s; `truncated` is true when a bound or the limit cut the answer |

The demo host serves it over its invented file tree (`apps/agent-harness-app/src/demo/FileTree.ts`), with the same ranking, kind filter and limit.
