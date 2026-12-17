Status: Research

# Plugin-owned durable state: vectors (A) and blobs (B)

Date: 2026-12-17. Scope: two extensions to plugin collections on SQLite, libSQL and PostgreSQL.

Evidence labels. `[doc]` means the fact was read on the cited page in this research run. `[memory]` means it is background knowledge that was not re-verified here. `[gap]` means the page did not say, or the fetch failed (404 or redirect). Check every `[memory]` item before it becomes a decision.

---

## Part A. Vectors per plugin collection

### A1. Engines

#### pgvector (PostgreSQL)
Source: https://github.com/pgvector/pgvector

| Type | Storage limit | HNSW index limit | IVFFlat index limit |
|---|---|---|---|
| `vector` (4 bytes per dim) | 16,000 dims | 2,000 dims | 2,000 dims |
| `halfvec` (2 bytes per dim) | 16,000 dims | 4,000 dims | 4,000 dims |
| `bit` | not stated | 64,000 dims | 64,000 dims |
| `sparsevec` | 16,000 non-zero | 1,000 non-zero | not supported |

- Operators `[doc]`: `<->` L2, `<#>` negative inner product, `<=>` cosine, `<+>` L1. Hamming `<~>` and Jaccard `<%>` for `bit`.
- A query uses an index only with `ORDER BY <distance op> ASC LIMIT n`.
- Iterative scans `[doc]`: on by default for HNSW since 1.0 (`hnsw.iterative_scan`). For IVFFlat set `ivfflat.iterative_scan` and `ivfflat.max_probes`. This fixes "filter returns too few rows".
- Filtering gotchas `[doc]`: `hnsw.max_scan_tuples` (default 20,000) caps results under a filter. Use a partial index for few filter values. Use partitioning or a table per tenant for many. NULL vectors are not indexed. Zero vectors are not indexed for cosine.
- Mixed dimensions `[doc]`: a column typed `vector` without `(n)` stores any dimension. You then index one dimension with an expression index (`(embedding::vector(1536))`) plus a partial index on a `model_id` filter, and query with the same cast. This is the README's own answer to model changes.
- Hybrid `[doc]`: `tsvector` filter plus `ts_rank_cd`, merged with Reciprocal Rank Fusion (RRF) or a cross-encoder.
- Gotchas: needs `CREATE EXTENSION vector` (privilege; managed hosts differ). Build IVFFlat after data load. HNSW build is slow and memory-heavy.

#### sqlite-vec (SQLite)
Sources: https://alexgarcia.xyz/sqlite-vec/features/vec0.html , https://alexgarcia.xyz/sqlite-vec/js.html

- `create virtual table v using vec0(embedding float[768], tag text partition key, +body text)` `[doc]`. Metadata columns: TEXT, INTEGER, FLOAT, BOOLEAN. They are usable in the KNN `WHERE` with `= != > >= < <=` only. `IS NULL`, `LIKE`, `GLOB` can error or return wrong rows. Max 16 metadata, 4 partition-key, 16 auxiliary columns.
- KNN syntax `[doc]`: `where embedding match :q and k = 10` returns `rowid, distance`.
- Partition key restricts KNN to one partition. Keep hundreds of vectors per key value or it over-shards. A collection id is a natural partition key.
- Auxiliary columns (`+col`) store unindexed data, selectable without a JOIN.
- Search is brute force today `[memory]` (no ANN index in the stable line). Fine up to roughly 10^5 vectors at moderate dimensions; slower beyond.
- Vector bytes: bind a `Float32Array`'s `.buffer` `[doc]`.
- It is a loadable extension, so it must be loaded per connection.
- Bun `[doc]` https://bun.sh/docs/api/sqlite : `db.loadExtension(path)` exists. macOS ships Apple's SQLite without extension support. You must call `Database.setCustomSQLite("/path/libsqlite3.dylib")` before the first `Database`. On Linux and Windows SQLite is statically linked and `setCustomSQLite` returns `false`, so loading works.
- Node `[doc]`: `node:sqlite` needs `allowExtension: true`.
- Compiled binaries `[gap]` for Bun docs. Known consequence: `bun build --compile` does not embed the extension's `.so/.dll/.dylib`. `sqliteVec.load(db)` locates it by package path, which does not exist in a single-file executable `[memory]`. Plan: ship the native library beside the executable (or extract an embedded asset to a temp or data dir) and call `db.loadExtension(absPath)`. The repo skill `bundle-safety` covers run-time files in the packaged app; apply it. Treat this as a spike to run on the real packaged desktop app on all three OSes.
- Gotcha: macOS needs a custom SQLite, so sqlite-vec cannot be the only SQLite-family path for desktop on macOS. Need a fallback.

#### libSQL / Turso native vectors
Source: https://docs.turso.tech/features/ai-and-embeddings

- Types `[doc]`: `F32_BLOB(n)` (default advice), `F64_BLOB`, `F16_BLOB`, `FB16_BLOB`, `F8_BLOB`, `F1BIT_BLOB`. Dimension is fixed in the declaration. Maximum 65,536 dims.
- Functions: `vector32(text)`, `vector_distance_cos`, `vector_distance_l2`, `vector_extract`.
- Index `[doc]`: `CREATE INDEX i ON t(libsql_vector_idx(col, 'metric=cosine', 'max_neighbors=..'))`. This is DiskANN, approximate. Settings: `metric` (cosine default, l2), `max_neighbors` (default 3*sqrt(D)), `compress_neighbors`, `alpha` 1.2, `search_l` 200, `insert_l` 70. Partial indexes allowed. The index is kept in sync on writes.
- Query `[doc]`: the index is NOT used by ordinary `ORDER BY vector_distance_cos(...)`. You must call `vector_top_k('i', :q, k)`, which returns rowids, and join back. Filters then apply after the top-k (post-filter), so filtered queries need over-fetch. Mastra exposes `vectorTopKOverFetchMultiplier` (default 10) for this.
- Requirement `[doc]`: table needs a rowid or a single-column primary key.
- Gotcha: with no index, a plain `ORDER BY vector_distance_cos` is an exact scan; this works on plain libSQL. Vectors are plain BLOBs, so a plain SQLite file reads the bytes but not the functions.

#### Dialect summary

| Aspect | PostgreSQL pgvector | SQLite sqlite-vec | libSQL native |
|---|---|---|---|
| Install | extension | loadable extension | built in |
| Column | `vector(n)`, `halfvec(n)` | vec0 virtual table (separate table) | `F32_BLOB(n)` in the same table |
| ANN | HNSW, IVFFlat | none (brute force) | DiskANN via `vector_top_k` |
| Filter in ANN | iterative scan, partial index | metadata and partition key | post-filter, over-fetch |
| Max dims indexed | 2,000 / 4,000 (halfvec) | not stated | 65,536 |
| Packaging risk | managed host permissions | high (Bun macOS, compiled binary) | low |

### A2. How other projects abstract a vector store

| Project | Interface | Notes and gotchas |
|---|---|---|
| Mastra (`LibSQLVector`) https://mastra.ai/reference/vectors/libsql `[doc]` | `createIndex({indexName, dimension, metric})`, `upsert({indexName, vectors, metadata, ids})`, `query({indexName, queryVector, topK, filter, includeVector, minScore})`, `describeIndex` (dimension, count, metric), `listIndexes`, `deleteIndex`, `updateVector`, `deleteVector(s)` by id or filter, `truncateIndex` | One "index" per collection, dimension fixed at create, metadata is a free JSON bag, filter is a Mongo-style object. The libSQL driver supports cosine only. Dimension change is not documented: you delete and recreate. |
| LangChain `VectorStore` https://docs.langchain.com/oss/python/langchain/overview `[gap]` fetch redirected to a generic page | `add_documents`, `delete(ids)`, `similarity_search(_with_score)`, `as_retriever`, `get_by_ids` `[memory]` | Text and embedding function live inside the store. Lowest common denominator; backend features (hybrid, MMR) leak through kwargs. Its "indexing API" uses a record manager to track what is already embedded `[memory]`. |
| LlamaIndex vector stores https://developers.llamaindex.ai/python/framework/module_guides/storing/vector_stores/ | `add(nodes)`, `delete(ref_doc_id)`, `query(VectorStoreQuery)` `[memory]` | `[doc]` A feature matrix exists: Metadata Filtering, Hybrid Search, Delete, Store Documents, Async are per-store flags. Hybrid exists only on some stores (Postgres yes). Lesson: expose capability flags, do not pretend all stores are equal. |
| Drizzle https://orm.drizzle.team/docs/guides/vector-similarity-search | `vector('embedding', {dimensions: 1536})`, `index().using('hnsw', col.op('vector_cosine_ops'))`, `cosineDistance(col, v)` | `[doc]` PostgreSQL only on that page. The `CREATE EXTENSION` is a custom migration. No SQLite or libSQL vector type documented there. |
| Supabase vecs https://supabase.github.io/vecs/api/ `[doc]` | `get_or_create_collection(name, dimension)`, `upsert([(id, vec, metadata)])`, `query(data, limit, filters, measure)`, `create_index(method, measure)` | Metadata is JSONB with `$eq` style filters. One index per collection; creating a new one replaces the old. Adapters chain chunker and embedder so raw text can be upserted. |
| Chroma https://docs.trychroma.com/docs/collections/configure `[doc]` | `get_or_create_collection(name, embedding_function, configuration{hnsw:{space,...}})` | The embedding function and its parameters are persisted in the collection configuration so a reopen rebuilds it. `space` (l2, cosine, ip) is chosen at creation; only query-time settings are modifiable. Fixed dimension at first insert `[gap]`. |
| LanceDB https://lancedb.github.io/lancedb/embeddings/embedding_functions/ `[gap]` 404 | A schema declares a source column and a vector column tied to a registered embedding function `[memory]` | Pattern worth copying: the vector field names its source field and its model. |
| Turso / libSQL | See A1 | Vector is a column type plus an index plus a special table function. |

Common shape across all: a named collection with a fixed dimension and metric, `upsert(id, vector, metadata)`, `query(vector, topK, filter)`, `delete`, `count`. The differences are filter language, hybrid support and where the text lives.

### A3. Embedding model or dimension change and re-embedding

Facts: dimension is fixed per column or index (pgvector typed column, libSQL `F32_BLOB(n)`, vec0 `float[n]`, Mastra and Chroma collection). Vectors from two models are not comparable even at equal dimension.

Strategy (recommended):
1. Store with every collection a `model_id`, `dimension`, `metric`, and `normalized` flag. Store per row `embedded_at` and `embedded_model` (or a `content_hash` plus `model_id` pair).
2. A model change makes a new generation, not an in-place update. Build `<collection>__g<n+1>` (new column, new vec0 table, or new libSQL column) while the old generation keeps serving. Backfill in batches with a cursor. Swap the active generation in one transaction. Drop the old one after a grace period.
3. In pgvector the unconstrained `vector` column with expression and partial index per `model_id` `[doc]` allows both generations in one table. On SQLite and libSQL use a second column or table.
4. Re-embed trigger: `embedded_model != collection.model_id` or `embedded_at < content_updated_at` or `content_hash` changed. Skip rows whose `content_hash` and model are unchanged.
5. Queries during backfill use the old generation only. Never mix.
6. Truncate-or-halfvec decisions are per generation (see A4).

### A4. Dimension and precision policy

- pgvector HNSW caps at 2,000 dims for `vector` and 4,000 for `halfvec`. Many current models emit 3,072 dims. Options: `halfvec` index (stored as `vector`, index on `halfvec` cast), or Matryoshka truncation if the model supports it `[memory]`.
- Port rule: validate `dimension <= backend limit` at collection creation and fail with a clear error. Do not silently truncate.
- Store float32 as the canonical wire form (little-endian bytes). Backends convert.

### A5. Hybrid search (FTS plus vector)

- SQLite FTS5 https://www.sqlite.org/fts5.html `[doc]`: `bm25()` lower is better; hidden `rank` column is faster than `ORDER BY bm25()`. Use an external content table (`content='t'`, `content_rowid`) and keep it synced with triggers; `rebuild` repairs. Contentless-delete tables (3.43+) allow DELETE. Per-column weights in `bm25(ft, w1, w2)`.
- PostgreSQL: `tsvector` generated column plus GIN index, `ts_rank_cd` `[doc]` (pgvector README).
- Fusion: run both queries, take top N each, merge by RRF in application code (`score = sum 1/(k + rank)`, k about 60 `[memory]`). Fusing in the app keeps the port dialect-neutral. Do not fuse by adding raw bm25 to cosine; scales differ.
- Port: `search({ text?, vector?, mode: 'vector'|'text'|'hybrid' })`, with `capabilities.hybrid`.

### A6. Per-collection `embedded_at` tracking

- Per row: `embedded_at` (timestamp), `embedded_model`, `embedded_hash` of the source text. This is the work queue: "rows where hash differs or model differs or embedded_at is null".
- Per collection (in a registry table owned by the harness): `model_id`, `dimension`, `metric`, `generation`, `state` (`empty | backfilling | ready | migrating | failed`), `rows_total`, `rows_embedded`, `last_embedded_at`.
- Follow AGENTS.md: model the lifecycle as one enum with a transition table (`ready -> migrating -> ready`, `migrating -> failed -> migrating`), not flags. Emit events on the existing event bus (`collection.embedding.progress`, `.ready`, `.failed`) through the transactional path.
- Column naming follows the repo rule: `embedded_at` in the database, `embeddedAt` in TypeScript.

---

## Part B. File and blob storage

### B1. Surveyed systems

| System | API shape | Trade-offs and gotchas |
|---|---|---|
| Supabase Storage https://supabase.com/docs/guides/storage/uploads/standard-uploads `[doc]` | `from(bucket).upload(path, file, {contentType, upsert})`; `POST /storage/v1/object/{bucket}/{path}`; signed upload URLs (`createSignedUploadUrl`, `uploadToSignedUrl`); metadata in the `storage.objects` table; access through RLS policies on that table | Standard upload is for files up to 6 MB; larger uses resumable. Same path fails with 409 unless `upsert`. Replaced files can be served stale by the CDN, so write a new path per version. A signed URL cannot be revoked singly (rotate the signing key). Policies are checked at URL creation. |
| Supabase delete https://supabase.com/docs/guides/storage/management/delete-objects `[doc]` | `remove([paths])`, max 1,000 per call | Deleting rows in `storage.objects` by SQL leaves the blob orphaned. Lesson: the DB row and the blob are two stores; only one owner may delete. Bucket empty limit 200,000 objects. |
| PocketBase https://pocketbase.io/docs/files-handling/ `[doc]` | File field stores filenames (sanitized plus random 10-char suffix) in the record; URL `/api/files/COLLECTION/RECORD/FILENAME`; local `pb_data/storage` or S3-compatible; protected files use a short-lived token (about 2 min); `+` and `-` modifiers on multi-file fields; thumbs | The field is declarative on the collection: the exact pattern the user asked for. Default max size about 5 MB. Behavior on whole-record delete is not described on the page `[gap]`. |
| Convex https://docs.convex.dev/file-storage `[doc]` | `Id<"_storage">` stored in your own tables; `storage.getUrl(id)`; delete | A URL is a bearer capability; revoking means deleting the file. For per-request authorization, serve through an HTTP action (capped at 100 MiB). Upload mechanics page not read `[gap]`. |
| Strapi upload providers https://docs.strapi.io/cms/providers `[gap]` fetch 404 | Provider object with `upload(file)`, `uploadStream(file)`, `delete(file)`, `isPrivate()`, `getSignedUrl(file)`, `checkFileSize` `[memory]` | A small provider interface with optional private/signed methods. Good model for a blob port. |
| Payload https://payloadcms.com/docs/upload/overview `[doc]` | `upload: true` on a collection adds `filename`, `mimeType`, `filesize` (and `sizes` for images); `staticDir`, `mimeTypes`, `filesRequiredOnCreate`, `disableLocalStorage` | Storage adapters are separate packages (page not read) `[gap]`. Upload is a collection-level mode, not a per-field type. |
| S3, MinIO, R2 https://developers.cloudflare.com/r2/api/s3/api/ `[doc]` | R2 supports Put/Get/Head/Delete(s), List V2, multipart, CopyObject; not supported: object tagging, bucket versioning, ACLs, bucket policy | "S3-compatible" is a subset. Do not rely on tagging, versioning or ACLs. Presigned URLs are a separate S3 feature, not covered on that page `[gap]`. |
| unstorage https://github.com/unjs/unstorage `[doc]` (landing page only) | `getItem/setItem`, raw binary support, mounts, watcher, dozens of drivers | A key-value API: no streaming `[memory]`, no presign `[memory]`, no content hash. Fit for small values, not for large blobs. |
| Apache OpenDAL https://opendal.apache.org/docs/rust/opendal/struct.Operator.html `[doc]` | `read` (with range), `reader` (stream), `write` (with `if_not_exists`), `writer`, `stat`, `exists`, `delete`, `list` (prefix), `copy`, `rename`, `presign_read/write/stat`, `info()` capability | Best-designed abstraction found: one API plus an explicit capability set; a missing capability returns `Unsupported`. Rust core. A JS binding exists `[memory]`; verify it in a Bun compiled binary before relying on it. |
| SQLite as blob store https://www.sqlite.org/fasterthanfs.html `[doc]` | `BLOB` column; incremental `sqlite3_blob_read` | Reads from the DB are faster than files below about 250 KiB to 1 MiB (the article says its own threshold is lower). Above that, use files. Large blobs bloat the DB file, backups, sync and WAL. |

### B2. Content-addressed storage with a metadata row

Pattern: key = `sha256(bytes)`; blob stored once under that key; a metadata row in the DB holds `owner/plugin`, `collection`, `record_id`, `field`, `sha256`, `size`, `mime`, `name`, `created_at`. `[memory]` (design reasoning, not a single source).

- Pros: deduplication, immutability (no CDN staleness, which Supabase documents as a problem for replaced paths), integrity check on read, idempotent retry of uploads, cheap "same file" detection.
- Cons: dedup across plugins leaks existence ("I can test whether someone stored this file") and complicates quotas and deletion. Mitigate by scoping the key: `<plugin_id>/<sha256>` (dedup within a plugin only). Per-user key scoping is stricter.
- Hashing needs the full bytes or a streaming hasher before the final key is known. Upload to a staging key, hash on the fly, then rename/copy to the final key. Large files: stream-hash, never buffer.
- Ref counting: a `blob` row (one per sha256 per scope) plus a `blob_ref` row per use. Or a mark-and-sweep (below). Pick mark-and-sweep; it is robust against crashes and needs no counter updates in plugin transactions.

### B3. Signed URLs

- Local-first desktop: the app serves bytes through its own authenticated local route (as Convex advises for access control). A signed URL is an HMAC of `(blob key, expiry, purpose)` with a per-install secret. Short expiry (PocketBase uses about 2 minutes). `[doc]` for PocketBase and Convex.
- Remote object stores: S3 presign (`presign_read` in OpenDAL `[doc]`). A single URL cannot be revoked; rotate the key to revoke all (Supabase `[doc]`).
- Port rule: `getUrl(ref, {expiresIn, disposition})` returns `{url, expiresAt}`, or `Unsupported` if the backend cannot sign.

### B4. Quotas

- Count at the metadata row: `size` summed per plugin (and per project). Check before upload (reserve), commit on finalize, release on delete.
- Reserve-then-commit avoids a race where two uploads both pass the check.
- Enforce a per-file max (PocketBase default about 5 MB, Supabase 6 MB standard upload limit `[doc]`) in the port, not only in the backend.
- Report usage by plugin in the UI; cap at both plugin and global level.

### B5. Garbage collection of orphan blobs

Orphans appear from: crashed upload (blob written, row not), deleted record (row removed, blob left), SQL deletes bypassing the API (Supabase warns exactly this `[doc]`), rollback after the blob was written.

Procedure (mark and sweep):
1. Write order: blob to a staging key, then row insert in the transaction, then promote. A blob with no row is a "staged" blob.
2. Sweep job: list blobs older than a grace period (for example 24 h), compare with the set of referenced hashes from all plugin file columns, delete the difference. Batch deletes (Supabase `remove` max 1,000 per call `[doc]`).
3. Deleting a record deletes only the reference. The sweep removes the blob. No inline blob deletes inside DB transactions.
4. Never let plugin code delete blobs directly. Only the blob port's owner does.
5. Safety: grace period, dry-run mode, and a log of every swept key.

### B6. Local-first desktop and a service separate from the DB

- Default backend: local directory under the app data dir, sharded `ab/cd/<sha256>` (avoids huge directories). Same files survive DB restore only if the metadata table is restored too; back them up together.
- Small blobs (under about 100 KiB) may live inline in the DB `[doc]` (SQLite article) for atomic backup. This is an optional optimization; keep one code path first.
- Remote backend (S3, MinIO, R2): the blob store and DB are no longer atomic. This is why mark-and-sweep, staging keys and idempotent content-addressed keys matter.
- Syncthing note from AGENTS.md: synced checkouts and data dirs can conflict. Content-addressed immutable files are safe to sync; mutable DB files are not.

---

## Recommendations

### R1. Vector port (dialect-neutral)

```ts
interface VectorSpec {
  dimension: number;          // validated against backend max
  metric: 'cosine' | 'l2' | 'dot';
  modelId: string;            // for generation tracking
  precision?: 'f32' | 'f16';  // pg: vector vs halfvec
}
interface VectorPort {
  capabilities: { ann: boolean; hybrid: boolean; maxDimension: number; filterOps: string[] };
  ensure(collection: string, field: string, spec: VectorSpec): Promise<void>; // idempotent, creates generation
  upsert(collection: string, field: string, items: { id: string; vector: Float32Array }[]): Promise<void>;
  delete(collection: string, field: string, ids: string[]): Promise<void>;
  query(collection: string, field: string, q: {
    vector?: Float32Array; text?: string; topK: number;
    filter?: Filter; mode?: 'vector' | 'text' | 'hybrid'; minScore?: number;
  }): Promise<{ id: string; score: number }[]>;     // ids only; join in the caller
  describe(collection: string, field: string): Promise<{ spec: VectorSpec; count: number; generation: number; state: string }>;
  migrate(collection: string, field: string, next: VectorSpec): Promise<void>; // new generation + backfill
}
```

Adapters:
- PostgreSQL: `halfvec` or `vector` column, HNSW with the matching ops class, `hnsw.iterative_scan` on. Filter through SQL `WHERE` on the real table.
- libSQL: `F32_BLOB(n)` column plus `libsql_vector_idx`, `vector_top_k` with over-fetch for filters. Exact-scan fallback if no index.
- SQLite: sqlite-vec `vec0` if loadable, else a pure TypeScript brute-force fallback over `BLOB` (correct but slow). Report it in `capabilities.ann = false`.

What to replicate:
- Named collection plus fixed dimension and metric (Mastra, vecs, Chroma).
- Persist model id with the collection (Chroma).
- Capability flags (LlamaIndex feature matrix, OpenDAL).
- Query returns ids and scores; the caller reads rows from the plugin table. Vectors live next to the rows (libSQL, pgvector) or in a side table keyed by row id (vec0).
- Fusion in application code (RRF).

What to avoid:
- Free-form JSON metadata in the vector store (Mastra, vecs). Plugin collections already have typed columns; filters must use them.
- Embedding inside the store (LangChain). Embedding is a harness service with its own provider and retries.
- Hidden dimension truncation. Mixed-model vectors in one index.
- Depending on sqlite-vec as the only SQLite path (Bun macOS, compiled binary).
- Cosine-only assumption (Mastra libSQL limitation `[doc]`).

### R2. Blob port

```ts
interface BlobRef { scope: string; sha256: string; size: number; mime: string }
interface BlobPort {
  capabilities: { signedUrl: boolean; rangeRead: boolean; maxSize: number };
  put(scope: string, source: ReadableStream | Uint8Array, meta: { mime: string; name?: string }): Promise<BlobRef>; // stream-hash, stage, promote
  open(ref: BlobRef, range?: { start: number; end: number }): Promise<ReadableStream>;
  stat(ref: BlobRef): Promise<{ size: number } | null>;
  url(ref: BlobRef, opts: { expiresIn: number }): Promise<{ url: string; expiresAt: Date } | Unsupported>;
  remove(refs: BlobRef[]): Promise<void>;           // used only by the GC owner
  list(scope: string, opts: { olderThan: Date }): AsyncIterable<BlobRef>; // for sweeps
}
```

Adapters: local directory (default), S3-compatible (S3, MinIO, R2; avoid tagging, versioning, ACLs), optional OpenDAL-backed adapter if its JS binding passes the compiled-binary test. Model after OpenDAL (capabilities, explicit Unsupported, streams, presign) and Strapi (small provider, optional private/signed methods). Do not model after unstorage (KV only).

Replicate: content address plus metadata row; stream hashing; staging key then promote; reserve-then-commit quotas; mark-and-sweep GC with grace period; token-gated serving for private files (PocketBase, Convex).
Avoid: blobs in DB rows above about 100 KiB; path-addressed mutable keys (CDN staleness); deleting `storage.objects`-style rows without the blob owner; dedup across plugin scopes; trusting S3 feature parity.

### R3. How a plugin collection field declares `vector` or `file`

Declarative fields, like PocketBase and Payload, with the vector field naming its source and model (LanceDB/Chroma pattern):

```ts
defineCollection('notes', {
  fields: {
    title:     { type: 'text' },
    body:      { type: 'text', fts: true },                    // FTS5 / tsvector index
    embedding: { type: 'vector',
                 from: 'body',                                 // source field(s)
                 model: 'embedding.default',                   // resolved by harness; stored as modelId
                 dimension: 1536, metric: 'cosine' },
    attachment:{ type: 'file', maxSize: 10_000_000,
                 mimeTypes: ['application/pdf', 'image/*'],
                 multiple: false, private: true },
  },
});
```

Physical mapping (the harness owns it; plugin never sees DDL):
- `vector`: pg `halfvec(n)` or `vector(n)` column; libSQL `F32_BLOB(n)`; SQLite vec0 side table keyed by row id. Hidden columns: `<field>_embedded_at`, `<field>_embedded_model`, `<field>_embedded_hash` (snake_case in the database per AGENTS.md). Collection registry row holds generation and state.
- `file`: one JSON-or-columns reference `{sha256, size, mime, name}` (or three columns) plus a `blob_ref` index row for GC. Multiple files: a child table, not a JSON array, so the sweep can query references with SQL.
- Types and enums: `FieldType` as an `as const` enum object including `Vector` and `File`; the embedding lifecycle as a state enum with a transition table (AGENTS.md).
- Wire names in snake_case (`embedded_at`, `file`, `vector`); import from one shared constants home, not literals (ratchet guards).

### R4. Open questions and spikes

1. sqlite-vec in the packaged desktop app (compiled Bun binary) on Windows, macOS, Linux: where does the native library ship, does `loadExtension(absPath)` work. Fall back to brute force if not.
2. Which of `vector` or `halfvec` to default for pgvector given model dimensions above 2,000.
3. OpenDAL JS binding in a compiled binary versus a small hand-written S3 and local adapter.
4. Verify every `[memory]` and `[gap]` item above (Strapi provider interface, LangChain and LlamaIndex method lists, LanceDB schema pattern, Chroma dimension rule, unstorage streaming, sqlite-vec ANN status).
5. Per-user versus per-plugin blob dedup scope, and the quota owner (plugin, project or user).
6. A benchmark report in `docs/specs/reports/` is needed if any system prompt or tool description changes to expose these ports to agents (Evidence gate in AGENTS.md).

## Sources

- https://github.com/pgvector/pgvector
- https://alexgarcia.xyz/sqlite-vec/features/vec0.html
- https://alexgarcia.xyz/sqlite-vec/js.html
- https://bun.sh/docs/api/sqlite
- https://docs.turso.tech/features/ai-and-embeddings
- https://mastra.ai/reference/vectors/libsql
- https://orm.drizzle.team/docs/guides/vector-similarity-search
- https://supabase.github.io/vecs/api/
- https://docs.trychroma.com/docs/collections/configure
- https://developers.llamaindex.ai/python/framework/module_guides/storing/vector_stores/
- https://www.sqlite.org/fts5.html
- https://supabase.com/docs/guides/storage/uploads/standard-uploads
- https://supabase.com/docs/guides/storage/management/delete-objects
- https://pocketbase.io/docs/files-handling/
- https://docs.convex.dev/file-storage
- https://payloadcms.com/docs/upload/overview
- https://developers.cloudflare.com/r2/api/s3/api/
- https://github.com/unjs/unstorage
- https://opendal.apache.org/docs/rust/opendal/struct.Operator.html
- https://www.sqlite.org/fasterthanfs.html
