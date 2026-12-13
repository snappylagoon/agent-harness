# 06. Vector search at scale (read-only investigation)

Repo `agent-harness` main d59f063. Nothing under `Documents\GitHub` was modified. Scripts, logs and data: `investigations\06-bench\`
(`results.jsonl` holds every raw scan record; `drive-*.log`, `poc-*.log`, `recall-*.log`, `chain2.log`, `chain3.log` the rest).

## 0. The question and the short answer

Self-review claim: "brute-force vector search is honest and bounded at 5,000 rows ... at real scale this becomes the bottleneck first."

Short answer, from measurements:

1. The claim is right about the destination but wrong about the order. **The bound is not what keeps it cheap, and the cost is not in the cosine.**
   At 1024 dims one bounded scan (5,000 rows) already costs 0.55 to 0.69 s on every database (above 500 ms), and about 1 GB of peak RSS.
   The cosine itself is 18-20 ms of that. The rest is JSON text: reading ~21.7 KB per vector and `JSON.parse` + `.map(Number)` (~0.13 ms per row).
2. On the SQLite family the bounded scan also **grows with the table, not with the bound**: 0.66 s (5k rows) -> 2.8 s (50k) -> 10.6 s (250k) on libSQL,
   0.57 -> 3.5 -> 17.9 s on SQLite. Cause: `order by embedded_at desc ... limit 5000` has no index, so SQLite sorts every visible row *carrying the 21 KB text*.
   PostgreSQL does not suffer (0.55 -> 0.65 -> 0.69 s, top-N heap sort).
3. **One index fixes the table-size growth**: `(tenant, owner_kind, model, dimensions, embedded_at desc, owner_id, part_index, chunk_index)`
   took the real repo scan at 250k from 10.6 s to 0.35 s. A Float32 BLOB instead of JSON takes the 5,000-row search path from ~350 ms to ~80 ms.
   Neither needs an ANN index or a new dependency.
4. The 5,000-row bound is the bigger problem, and it is a **correctness/recall** problem, not a latency one: recall@10 of "newest 5,000" vs full scan is
   0.095 at 50k rows and 0.016 at 250k when neighbours are spread in time, and 0.000 when the true neighbours are old.
5. A second brute-force consumer is **unbounded**: `memories.neighbours` (fact clustering at embed time) reads every clustered fact of the boundary and parses all
   their vectors, once per embedded fact. It is quadratic during drain and breaks before search does.
6. Native ANN options measured here: libSQL `vector_top_k` (works in the installed driver, but index build is unusably slow and huge: 54 s and 209 MB for 1,000 x 1024),
   sqlite-vec (loads on Windows in all three SQLite drivers, exact, 119 ms at 50k, 595 ms at 250k), pgvector (NOT in the embedded PostgreSQL; behaviour measured in PGlite),
   in-process HNSW via usearch (0.3-1 ms per query at 250k, recall 0.98, but it is a native dependency and filtering is the hard part).

## 1. Method, load and repetitions

Machine: Windows 11, Intel Core Ultra 7 165H (22 logical CPUs), Bun 1.4.5, libsql 0.5.29 (SQLite 3.45.1 engine), better-sqlite3 13.2.0 (the repo's `sqlite` adapter),
embedded-postgres 17.12 (started through `tests/bdd/storage/postgres.ts`, `fsync=off`), all with temp files under the scratchpad (`TEMP` redirected).

**Load.** Another agent was running on the machine: at the start 3 bun/node processes, CPU 14-51 % total, ~13-14 GB free RAM. I also ran my own jobs concurrently in places
(`recall.ts` 50k/250k and `ann.ts` 50k ran while the libSQL 50k/250k stages ran; two libSQL index builds ran beside the libSQL 250k build). One scan is single-threaded
(synchronous driver) so a 22-thread machine at <50 % showed little interference: rep-to-rep spread is under 10 % for every bounded scan (see brackets below). Treat any number as +/-15 %.
RSS figures are the client process's own (PostgreSQL server memory is not included) and are noisy because they include uncollected JS garbage.

**What is measured.** Real code: `openStorage(url)`, `uow.vectors.scan({tenant, ownerKind, model, dimensions, limit, visible})` (repo `Embeddings.ts`, join on `sessions`, visibility clause),
followed by the exact loop of `SessionHistorySearch.ts` (`cosine` per row, best per owner). I replicated that loop; I did not run the whole `searchSessionHistory` service
(no model/embedder was needed; the scan + cosine is its only vector cost). Each scan call: new unit of work, scan, commit.

**Data.** Synthetic, seeded: 300 clusters, unit vectors, `session_vectors` rows loaded by raw SQL (bulk loaders) after `createSchema()`, 10 % of rows in another tenant,
sessions = N/20 with 20 owners. Visibility: `wide` = tenant t1 + all 20 owner ids (~90 % of rows pass), `tenant` = tenant only (`everything`), `narrow` = tenant + 3 of 20 owners (~15 % of t1).
Vectors are stored as `JSON.stringify(Array.from(Float32Array))` (float32 values as doubles, as a JS client holding provider floats would write them).

Repetitions (each "rep" is a fresh process; "q" = queries per rep after one warm-up call):

| cell | reps x queries |
|---|---|
| bounded `wide`, N=5k (all DBs), N=50k libSQL | 3 x 30 |
| bounded `wide`, N=50k SQLite and PostgreSQL | 3 x 10 |
| bounded `wide`, N=250k (all three) | 3 x 3 |
| `tenant`, `narrow`, all sizes | 1 rep (30 / 10 / 3 q) |
| limit 20,000 ("what lifting the bound costs") N=50k, 250k | 3 x 3 (libSQL 250k: 1 x 2) |
| covering-index scan, libSQL 250k | 3 x 10 (+1 earlier rep with an incomplete index, 11.6 s, see 3.3) |
| dims 256 and 1536 at 50k (libSQL) | 3 x 10 |
| ORM drain, 1024d | 1 x 2,000 vectors |
| recall experiment | 1 run, 100 queries per cell (seeded, deterministic) |
| POCs (BLOB, libSQL vectors, sqlite-vec, pgvector, usearch) | 1 run each; per-query p50 over 10-50 queries |

Single-rep cells are marked. The 3-rep cells report the median of the three p50s with the individual p50s in brackets.

## 2. The current design (what the code does)

- `session_vectors`: PK `(owner_kind, owner_id, model, part_index, chunk_index)`, columns `tenant, session_id (FK), modality, dimensions, vector TEXT (JSON), embedded_at`
  (`vector` sits BEFORE `embedded_at` in the row). Indexes: `ix_session_vectors_scan(tenant, owner_kind, model, dimensions)` and `ix_session_vectors_session_id`. No index on `embedded_at`.
  PostgreSQL column is `text` too. Memory-fact vectors live in the same table (`owner_kind = 'memory_fact'`).
- `scan()` = `select ... from session_vectors v join sessions s on s.id = v.session_id where v.tenant=? and kind/model/dimensions and <visibilityClause on s> order by v.embedded_at desc, v.owner_id, v.part_index, v.chunk_index limit ?`.
  `vectorOf()` does `JSON.parse` then `.map(Number)` per row.
- Callers: session history search (`SCAN_BOUND` = 5000 per owner kind); memory search (`facts(... limit MAX_SCAN)` then `vectorsOf(ids)`); **`neighbours()` with no limit** (see 3.5).
- Visibility is joined on the session at query time and never copied onto the vector (docs/STORAGE.md). That is the property any index must preserve.

## 3. Measurements

### 3.1 One bounded scan call, 1024 dims, wide visibility (scan = repo `uow.vectors.scan`; total = scan + cosine loop)

| DB | N rows | rows returned | scan p50 ms (p95) | total p50 ms | cosine ms | peak RSS delta MB |
|---|---|---|---|---|---|---|
| libSQL | 5,000 | 4,472 | 664 (761) [664,676,634] | 685 | ~20 | 1,096 |
| libSQL | 50,000 | 5,000 | 2,797 (3,610) [3110,2797,2642] | 2,815 | ~21 | 1,182 |
| libSQL | 250,000 | 5,000 | 10,559 (10,575) [10688,10559,10441] | 10,576 | ~18 | 601 (noisy; max RSS 733) |
| SQLite | 5,000 | 4,472 | 565 (604) [539,565,595] | 582 | ~19 | 1,008 |
| SQLite | 50,000 | 5,000 | 3,499 (3,703) [3603,3403,3499] | 3,518 | ~19 | 1,009 |
| SQLite | 250,000 | 5,000 | 17,943 (18,182) [18672,16871,17943] | 17,961 | ~18 | 662 |
| PostgreSQL | 5,000 | 4,472 | 554 (579) [554,555,551] | 570 | ~16 | 420 |
| PostgreSQL | 50,000 | 5,000 | 645 (674) [648,636,645] | 664 | ~19 | 492 |
| PostgreSQL | 250,000 | 5,000 | 688 (734) [688,676,692] | 707 | ~18 | 323 |

Visibility variants (1 rep each), scan p50 ms:

| DB / N | tenant only | narrow (15 %) |
|---|---|---|
| libSQL 5k / 50k / 250k | 668 / 2,686 / 10,550 | 140 (778 rows) / 936 / 2,588 |
| SQLite 5k / 50k / 250k | 560 / 3,462 / 17,170 | 89 (778 rows) / 1,028 / 3,434 |
| PostgreSQL 5k / 50k / 250k | 546 / 635 / 666 | 93 (778 rows) / 620 / 681 |

Dimensions (libSQL, N=50,000, wide, 3 x 10): 256 dims 783 ms (RSS +304 MB); 1024 dims 2,797 ms (+1,182 MB); 1536 dims 3,156 ms (+1,644 MB).
At 256 dims the time is almost all the sort/read, at 1536 it is parse plus sort.

What lifting the bound would cost (limit 20,000 rows, wide): N=50k libSQL 3,759 / SQLite 5,156 / PostgreSQL 2,562 ms; N=250k libSQL 12,520 (1 rep) / SQLite 19,017 / PostgreSQL 2,624 ms.
RSS delta 1.8-2.5 GB for 20,000 rows. PostgreSQL: 5,000 rows 0.65 s, 20,000 rows 2.6 s, so ~0.13 ms per row regardless of N.

### 3.2 Where latency crosses 100 ms, 500 ms, 2 s (1024 dims)

Per-row cost of the current JSON path is 0.13-0.15 ms (parse + cosine); the sort adds a term that grows with the table on the SQLite family.

| threshold | JSON path, rows read (PostgreSQL or sort-free) | JSON path, bounded scan vs table size, SQLite family | BLOB + covering index (measured 79 ms / 5,000 rows, 24.5 us/row over the full 225k) |
|---|---|---|---|
| 100 ms | ~700-800 rows | already exceeded at 5k rows with 5,000 bound only if visible rows < ~700 | ~4,000 rows |
| 500 ms | ~3,500-4,000 rows (the 5,000 bound is already above it) | exceeded at N=5k | ~20,000 rows |
| 2 s | ~15,000 rows (only if the bound were lifted) | libSQL ~33k table rows, SQLite ~27k (linear between my 5k and 50k points: derived) | ~80,000 rows |

Derived, not measured: the thresholds in the last column and the SQLite-family table-size crossings (linear interpolation of measured points).

Memory (JSON path, 1024 dims): about 0.1 MB of peak RSS per row read in Bun (1.0-1.2 GB for 5,000 rows, 2.0-2.5 GB for 20,000). Extrapolated, not measured: ~8 GB at ~80k rows, i.e. a container with
2-4 GB fails at 20-40k rows read. At 256 dims it is ~0.06 MB/row, at 1536 ~0.33 MB/row (measured 304 / 1,644 MB for 5,000 rows).
A resident Float32 cache is 4 KB/row: 1 GB for 250k rows, 256 MB as int8 (documented sizes, also seen in the usearch runs: +1,047 MB f32 index, +314 MB i8 index).

### 3.3 The fix that needs no ANN: an index on the recency order (measured on the real repo scan, libSQL 250k)

| layout | scan p50 ms (p95) | reps |
|---|---|---|
| as shipped (no recency index) | 10,559 (10,575) | 3 x 3 q |
| + index `(tenant, owner_kind, model, dimensions, embedded_at)` only | 11,627 (11,901) | 1 x 10 q: no gain, the 4-key ORDER BY still sorts |
| + index `(tenant, owner_kind, model, dimensions, embedded_at desc, owner_id, part_index, chunk_index)` | **354 (385)** [344,354,336] | 3 x 10 q |
| same index, narrow visibility | 428 (439) | 1 x 10 q |
| raw SQL only (rows fetched, no JSON parse) with that index | 105-119 | 3 calls |

Index build: 3.6-4.3 s for 250k rows (5 GB table). Plan became `SEARCH v USING INDEX ix_sv_recent`. The remaining ~250 ms is the ORM row marshalling and JSON parsing.
(The index must carry the whole ORDER BY of `scan()`, otherwise SQLite still uses the sorter.)

### 3.4 Float32 BLOB vs JSON text (option a, libSQL file, same rows, same SQL, 1 run each, 30 q at 5k/50k and 10 q at 250k)

| | bytes per 1024-d vector | 250k table size |
|---|---|---|
| JSON text, float32 as doubles | 21,675 | 5,209 MB |
| JSON text, 8 significant digits (what a provider's decimal output re-serialised gives) | 12,982 (3.2x) | not measured |
| Float32 BLOB | 4,096 | 1,099 MB (4.7x smaller) |

Other dims, JSON/Float32 ratio: 256 dims 5.2x (5,341 B vs 1,024), 1536 dims 5.3x (32,667 vs 6,144); 3.1-3.2x if values are stored with 8 digits. Float16 would be 2,048 B, int8 1,024 B.
What the repo writes depends on the doubles it is handed; real provider output is closer to the 8-digit case, so expect 3-5x.

Search path (scan + cosine, total p50 ms), 5,000-row bound:

| N | JSON, no index | BLOB, no index | JSON + recency index | BLOB + recency index |
|---|---|---|---|---|
| 5,000 | 530 | 103 | 327 | 74 |
| 50,000 | 2,572 | 725 | 364 | 91 |
| 250,000 | 9,887 | 2,980 | 353 | 79 |

BLOB insert is 5x faster (250k: 8.4 s vs 44.9 s in my loader). Reading every visible row (224,876) via BLOB + cosine in one call: 5.5 s total (not an option, shows the unbounded ceiling).
The zero-copy typed-array compute alone is 46 ms (50k) and 223 ms (250k) per query at 1024 dims in JS (5 queries, 1 run): the cosine is not the problem, the row transport is.
Caveat: this POC used my own minimal `sessions` table (id, tenant, owner_id, labels) with the same join and column order; the repo query additionally has the OR-of-labels clause.

### 3.5 Insert / drain throughput (1024 dims)

| path | libSQL | SQLite | PostgreSQL |
|---|---|---|---|
| raw bulk loader, rows/s (excl. JSON generation; batches 500-1000; 5k-250k stages) | 4,468-5,853 | 6,000-8,206 | ~1,020-1,053 (unnest of text arrays) |
| harness write path, `enqueue` + `vectors.write` (delete then insert) + `markDone`, 50 owners per unit, vectors/s (1 rep x 2,000) | 1,256 | 1,539 | 528 |

The harness embeds at the speed of the embedder (tens per second), so write throughput is not a constraint at these sizes; rebuilds and re-embeds (`requeue(model)`) are 250k / 528 = ~8 min on PostgreSQL.

`memories.neighbours` (read in `Memories.ts`, used by `SessionMemoryResolution.resolve`): `facts(inBoundary(...))` has **no limit** and `vectorsOf` then loads and parses every vector, once per fact being resolved.
Cost is the 20,000-row column of 3.1 scaled to the facts in the boundary (0.13 ms and ~0.1 MB per fact): 5k facts ~0.6 s and ~1 GB per resolved fact; 20k facts 2.6-5 s and ~2 GB; ~80k facts exhausts 8 GB.
Draining N facts is O(N^2). Estimated from the unbounded-scan measurements, not run through `neighbours` itself. This is the first thing that fails.

## 4. SCAN_BOUND recall (newest 5,000 vs full scan), 100 queries, recall@10, all rows visible, seeded, 1 run

Setup: 300 clusters, query = fresh vector of a chosen cluster. `uniform` = every topic appears at any time. `drift` = a window of 30 topics slides over time (topics age out).
"recent-topic" queries use topics present in the newest 5,000 rows; "old-topic" queries use topics with no row among them.

| N x dims | uniform any-topic: recall@10 (top-1 found) | drift, recent-topic | drift, old-topic (top-1 cosine gap) |
|---|---|---|---|
| 20,000 x 256 | 0.263 (0.29) | 0.811 | 0.003 (gap 0.57) |
| 50,000 x 1024 | 0.095 (0.07) | 0.718 | 0.000 (gap 0.66) |
| 250,000 x 1024 | 0.016 (0.02) | 0.405 | 0.000 (gap 0.66) |

Uniform recall is ~5000/N, as expected. For a topic that has gone quiet, the bounded scan returns a wrong top-10 (cosine 0.6 below the true best) with nothing marking it as incomplete
(hits carry `truncated: true`, `bound.reason scan_bound` only on the keyword/grep side; see `SessionHistorySearch.ts` lines 217-220). Lexical fusion softens but does not repair this.
Narrow visibility makes it worse in terms of time reach: the newest 5,000 *visible* rows go further back, which helps recall for a small audience and hurts a large one.
Not measured: recall with real embedding models (real topic structure is between my two shapes); semantic search over memory facts (same bound).

## 5. Options

Throughout, "hidden means not found" = a row of a session the caller cannot see must never be returned, nor influence the result set in an observable way (leak through ranking, counts, timing is out of scope).
The shared design rule I recommend for every option: **the index only nominates keys; the database decides visibility** by the same `visibilityClause` join, in the same statement or in a second query by key, and text/payload is read only after that.

| | (a) Float32 BLOB | (b) libSQL native `F32_BLOB` + `vector_top_k` | (c) pgvector | (d) sqlite-vec | (e) in-process HNSW / quantised cache |
|---|---|---|---|---|---|
| exact or ANN | exact (brute force, typed arrays) | exact `vector_distance_cos` in SQL, or DiskANN ANN | exact seq scan or HNSW/IVFFlat | exact brute force (0.1.9), float / int8 / bit | HNSW (ANN) or exact over a resident matrix |
| measured here | yes (3.4) | yes (below) | **no for the embedded server**; yes in PGlite (below) | yes (below) | yes, usearch (below) |
| latency 250k x 1024 | 79 ms with recency index at 5,000 rows; 5.5 s reading all rows | exact in SQL 2,716 ms (tenant), 730 ms (narrow); ANN ~50 ms flat but see build | not measured on a server; PGlite WASM exact 24 ms at 50k x 256 | exact 595 ms (float32), 346 ms (int8) | 0.45 ms (f32), 0.28 ms (i8) at k=10 |
| recall | 1.0 (exact) | 0.88 at k=10 unfiltered, see filtering | 0.97-1.0 HNSW ef=40/200; 0.78-1.0 IVFFlat probes=10 | 1.0 (float), 0.965-0.988 (int8) | 0.976 f32, 0.667 i8 (usearch i8 scaling, untuned) |
| storage | 4 B/dim (x3-5 smaller than now) | 4 B/dim + index: **209 MB for 1,000 x 1024 vectors** | table + HNSW ~ 1.2x table (65 MB vs 56 MB at 50k x 256); halfvec index 40 MB | 4 B/dim (+1 B/dim int8 copy) | 1 GB f32, 280 MB i8 on disk, +1,047 / +314 MB RSS |
| build / insert | insert 5x faster than JSON | **index build 54 s (1k x 1024), 65 s (5k x 256), 5k x 1024 did not finish in >5 min** | HNSW 23.6 s at 50k x 256 in WASM; native much faster (documented) | insert 13 s per 250k | build 56 s f32 / 25 s i8 for 250k (4 threads) |
| portability across libSQL / SQLite / PostgreSQL | all three (a column type per DB) | libSQL only | PostgreSQL only | SQLite and libSQL (needs loadable extension), not PostgreSQL | all three (it is outside the DB) |
| new dependency | none | none (in the driver) but a native-panic hazard | pgvector on every PostgreSQL we run against | native `vec0.dll/.so` per platform | native module (usearch) or pure JS |

### 5.1 (a) Float32 BLOB: measured, recommended first
Column `vector_f32` (BLOB on SQLite/libSQL, `bytea` on PostgreSQL). Reading gives a Buffer to wrap with `new Float32Array(buf.buffer, buf.byteOffset, dims)`; no parse, 4-5x fewer bytes, sorter payload 5x smaller.
Pre-filter is the existing SQL join (exact, in the database). Hidden means not found: unchanged, nothing new to prove. Portable and tiny. Combined with the recency index (3.3) it is the whole "stage 1".
It does not fix recall (still bounded) but it makes a much larger bound affordable: ~20k rows in 500 ms.

### 5.2 (b) libSQL native vectors (installed `libsql` 0.5.29, Bun, Windows): works, but not usable as shipped
- Works: `F32_BLOB(d)`, `vector32('[...]')`, `vector_distance_cos`, `libsql_vector_idx`, `vector_top_k('idx', vector32(?), k)` all run on a file DB in the repo's driver. (`@libsql/client` is **not** installed; the repo uses the `libsql` native package through `@mikro-orm/libsql`, which is synchronous and file-only.)
- Exact in SQL (C code, no index, tenant + visibility join): 5k x 1024 59 ms; 50k 601 ms; 250k 2,716 ms (narrow 15 %: 16 / 169 / 730 ms; ~0.7 % selectivity: 3 / 31 / 139 ms). It is linear: it is a faster brute force than ours (it avoids JS) and is exact and unbounded, 1 run each, 10-50 queries.
- DiskANN index (`libsql_vector_idx(v, 'metric=cosine')`): build 54.2 s for 1,000 x 1024 and 65 s for 5,000 x 256 (single run), file grows to 209 MB / 266 MB, a 5,000 x 1024 build was still running after more than 5 CPU-minutes and was killed. Query ~51 ms (1k x 1024) and ~17 ms (5k x 256): fixed-cost, slower than the exact SQL at those sizes. So no crossover observed up to the sizes I could build.
- Filtering: `vector_top_k` is a table function; visibility is applied by joining its result: post-filter. Recall of 10 filtered results by over-fetch factor (k' = 10 x factor), 1k x 1024 / 5k x 256: tenant 0.88/0.89 at x1, 1.0 at x10; narrow 15 %: 0.13/0.16 at x1, 0.97/0.99 at x10, 1.0/0.998 at x50; selective (~0.7 %): 0.00-0.03 / 0.01-0.14 even at x200. A filter that selective silently returns almost nothing.
- Hazard found: binding a Buffer parameter inside a SELECT expression (`vector_distance_cos(v, ?)`, also sqlite-vec `match ?`) makes the native driver **panic and abort the whole process** (`statement.rs:396 Option::unwrap() on None`); only JSON-text parameters through `vector32(?)` work. Inserting a Buffer is fine. That alone argues against making libSQL-native vectors the default path without a driver upgrade.
- Verdict: usable as an *exact* in-database search (a replacement for the JS loop, no ANN index) after a driver upgrade; not as ANN with the installed engine.

### 5.3 (c) pgvector
Availability finding (measured): the embedded PostgreSQL (`embedded-postgres` 17.12 windows-x64) has 60 contrib extensions in `pg_available_extensions`, **none is vector**; the package has no `include/` dir; this machine has no
compiler (no `cl`, `gcc`, `nmake`), no Docker, no system PostgreSQL. So pgvector cannot run in `tests/bdd/storage/postgres.ts` today and I did not install anything.
What it takes (documented expectation, not tried): (1) a server that has it: `tests/bdd/storage/postgres.ts` already honours `STORAGE_PG_URL`, so a `docker run pgvector/pgvector:pg17` (or any managed PostgreSQL: RDS/Aurora, Azure, Neon, Supabase all offer `CREATE EXTENSION vector`) is a zero-code way to run the conformance suite against it; or
(2) build pgvector from source against PostgreSQL 17 headers with MSVC (`nmake /F Makefile.win`) and drop `vector.dll` + control/sql files into the embedded package's `lib/` and `share/extension/`, which needs a PG dev layout the npm package does not ship.

Behaviour measured in **PGlite 0.6.1 (PostgreSQL in WASM) with pgvector 0.8.7**, in memory, 1 run, 30 queries (latency is WASM single-thread: shape only, not server speed):

| N x dims | exact (seq scan) p50 | HNSW build / size | HNSW ef=40 post-filter recall (rows returned of 10): tenant / narrow 15 % | ef=200 | ef=40 + `hnsw.iterative_scan=relaxed_order` | IVFFlat probes=10 (lists=sqrt N) |
|---|---|---|---|---|---|---|
| 10,000 x 256 | 5 ms | 3.7 s / 13 MB (table 11 MB) | 1.00 (10) / **0.55 (5.5)** | 1.00 / 0.99 | 1.00 / 0.957 | 1.00 / 0.777 |
| 50,000 x 256 | 24 ms (tenant), 10 ms (narrow) | 23.6 s / 65 MB (table 56 MB) | 0.967 (10) / **0.623 (6.4)** | 1.00 / 1.00 | 0.967 / 0.987 | 1.00 / 1.00 |

halfvec HNSW index: 8 MB (10k) and 40 MB (50k) vs 13 / 65 MB, build 12 s / 42 s (WASM). Documented expectation, not measured here: pgvector on a native server runs HNSW queries in ~1-5 ms at 250k x 1024 and builds in
minutes; `vector(n)` supports up to 2,000 dims indexed (halfvec 4,000); the dimension must be fixed per column, so a column holding several models/sizes needs one partial expression index per `(model, dimensions)`:
`create index ... using hnsw ((vector_bin::vector(1024)) vector_cosine_ops) where model = 'x' and dimensions = 1024`.
Filtering: the index is applied first and the `WHERE` (including the join to `sessions`) after: with default `ef_search=40`, a selective visibility returns **fewer than k rows (5.5 of 10)** rather than wrong rows.
Leak: none (the SQL filter is applied to every returned row). Loss: silent shortfall. Mitigations measured: raise `ef_search`, or `hnsw.iterative_scan` (0.8+), or per-tenant partial indexes / list partitions by tenant (tenant becomes a prune, not a filter).

### 5.4 (d) sqlite-vec 0.1.9
Loads on Windows from `sqlite-vec-windows-x64/vec0.dll` (npm, scratchpad only) in **bun:sqlite, the libsql 0.5.29 driver and better-sqlite3 13.2.0** (`vec_version()` = v0.1.9 in all three). 1 run, 20-40 queries (5 for the join cases).
Table `vec0(tenant text partition key, owner_id text, embedding float[1024] distance_metric=cosine)`:

| N | float32 KNN, tenant partition | + `owner_id in (...)` metadata filter | int8 (recall) | file size (float + int8 copies) |
|---|---|---|---|---|
| 5,000 | 15 ms | 13 ms | 8 ms (0.988) | 31 MB |
| 50,000 | 119 ms | 102 ms | 69 ms (0.965) | 249 MB |
| 250,000 | 595 ms | 507 ms | 346 ms (0.965) | 1,246 MB |

It is exact brute force in C (linear), not an ANN. Filtering is a real pre-filter for the partition key and metadata columns (`=`, `in` worked): exact and complete. For predicates the table cannot express (labels in JSON,
an owner set of thousands) the POC over-fetched (k up to 4,096: the hard cap, "k value in knn query too large") and joined `sessions`: recall 1.0 at every over-fetch factor for a random 15 % owner split, 119-150 ms at 50k, 615-768 ms at 250k.
Costs: a loadable native extension per OS/arch (and `loadExtension` must be allowed: better-sqlite3 and libsql are, bun:sqlite on Windows is), not PostgreSQL, rowid-keyed (needs a `vmap(rowid -> session_id)` side table to join visibility),
and the blob-bind panic of the libsql driver means it has to go through better-sqlite3 or bun:sqlite. As an exact 5-10x-faster-than-today path it is attractive for the SQLite family; as a scale answer it is the same O(N) as (a)+(b).

### 5.5 (e) In-process index/cache in front of the store (usearch HNSW, measured; int8 brute force in JS, measured)
usearch 2.26.5 ships a prebuilt win32-x64 binding and loads in Bun. Uniform data, 100 queries, k=10, 1 run; ground truth = our exact cosine. Build threads 4.

| N x 1024 | quant | build | RSS added | on-disk | unfiltered recall@10 / p50 ms | filtered 15 %: recall at over-fetch x1 / x10 / x50 / x200 | filtered 1 %: x1 / x10 / x50 / x200 |
|---|---|---|---|---|---|---|---|
| 50,000 | f32 | 13.6 s (3.7k/s) | 209 MB | 202 MB | 0.999 / 0.34 | 0.155 / 0.995 / 1.0 / 1.0 (p50 0.34 / 0.45 / 2.7 / 10.2 ms) | 0.012 / 0.103 / 0.52 / 0.963 |
| 50,000 | i8 | 5.2 s | 64 MB | 56 MB | 0.736 / 0.19 | 0.156 / 0.882 / 0.889 / 0.889 | 0.007 / 0.11 / 0.515 / 0.834 |
| 250,000 | f32 | 56 s (4.4k/s) | 1,047 MB | 1,012 MB | 0.976 / 0.45 | 0.15 / 0.983 / 1.0 / 1.0 (0.44 / 0.53 / 0.97 / 6.4 ms) | 0.012 / 0.114 / 0.486 / 0.969 |
| 250,000 | i8 | 25.5 s | 314 MB | 280 MB | 0.667 / 0.28 | 0.15 / 0.771 / 0.778 / 0.778 | 0.015 / 0.109 / 0.484 / 0.927 |

(usearch's i8 mode with plain [-1,1] scaling loses recall at 1024 dims; untuned, a rescore of the top 100 with float32 from the store would restore it. Not tested.)
Exact alternatives in JS on a resident matrix (1 run, 5 queries): f32 Float32Array dot product 46 ms (50k) and 223 ms (250k); int8 63 ms / 268 ms (no SIMD in JS, so no faster), recall 0.925-0.93.
Filtering (the hard part): usearch's JS binding has no filter callback. Post-filtering at 15 % selectivity needs an over-fetch of x10-x50 for full recall; at 1 % x200 (k'=2000) gives 0.96-0.97 and x1-x10 gives 0.01-0.11:
a small audience (one team in a big tenant) gets almost nothing back. Visibility is not in the index: the cache must hold only keys + vectors and re-check each candidate through the database (`where (owner_kind, owner_id) in (...) and <visibility>`), so a stale
cache (a session relabelled, deleted, or its owner changed) can never reveal a row; it can only miss a newly visible one until refreshed. Per-tenant indexes (lazy, evicted by LRU) turn the tenant filter into routing.
Costs: a native dependency (or a pure-JS HNSW we write and maintain), a rebuild on process start (56 s for 250k f32) or a persisted file, per-process memory, no cross-process sharing on the multi-process libSQL file mode, and an invalidation story (delete/re-embed/model change).

### 5.6 The hard part, side by side: tenant/owner/label visibility with an ANN index

| strategy | how | hidden = not found? | cost / failure mode (measured above) |
|---|---|---|---|
| brute force in the DB with the join (today, and (a), (b) exact, (d)) | predicate evaluated per candidate row | exact and complete; nothing new | linear in visible rows; today JSON makes it slow |
| pre-filter native to the index | sqlite-vec partition key / metadata; pgvector partial index or partition per tenant | exact for what the index can express (tenant, `=`, `in`) | cannot express JSON labels or large owner sets; one index per `(tenant, model, dims)` |
| post-filter with fixed over-fetch | ANN top-k', then SQL join | **never leaks; silently returns < k** | 15 %: x10 enough; 1 %: x200 and still 0.96; ~0.7 %: libSQL DiskANN stayed <= 0.14 |
| over-fetch with a loop until k visible or exhausted (iterative) | pgvector `iterative_scan`, or the port's loop doubling k' until k visible or k' hits the cap, then fall back to the bounded exact scan | complete up to the cap; the cap decides recall, never visibility | latency grows with selectivity; bound the loop and set `truncated`/`bound.reason` when the cap ends it |
| partition by tenant (index per tenant) | routing | tenant isolation structural | many small tenants = many small indexes (fine), one huge tenant = same as unpartitioned |

Rules that keep the guarantee under every option: (1) the ANN structure holds only `(owner_kind, owner_id, part, chunk)` and a vector, never text, session or label data;
(2) every candidate set is intersected with the visibility predicate in the database before anything else reads it; (3) when the over-fetch cap ends short of k, the result says so (`truncated`, `bound`), as the keyword side already does;
(4) conformance: the same `storage_search_scan.feature` outlines run against every `IVectorIndex` implementation with the visibility cases (other tenant, other owner, label, relabelled-after-indexing, deleted-session).

## 6. Recommendation

Thresholds (rows of one model/size in one tenant's visible set, at ~1024 dims; halve the thresholds for 1536 dims, double for 256):

| stage | trigger | change | measured/derived gain |
|---|---|---|---|
| 0 (now, hours) | any deployment | add the recency index (3.3) on the SQLite family and a matching one on PostgreSQL; **bound `neighbours()`** to the newest SCAN_BOUND (or to the same cluster candidates) and say so in the resolution result | libSQL 250k scan 10.6 s -> 0.35 s; stops the O(N^2) drain |
| 1 (days) | before ~5k vectors per tenant matter (already true at 1024 dims: one scan is 0.55-0.7 s and ~1 GB RSS) | Float32 BLOB column, written on embed, read by `scan()`, JSON column kept for one release | 5k scan+cosine 350 -> 80 ms; 4-5x smaller table; 5x faster insert |
| 2 | ~20k visible vectors per tenant (BLOB+index crosses 500 ms) or when recall matters: raise `SCAN_BOUND` per-call, push exact search into the DB where it exists: sqlite-vec (SQLite/libSQL, partition key tenant) or libSQL `vector_distance_cos` after a driver upgrade | exact, unbounded, 100-600 ms to 250k | removes the recall loss (section 4) up to ~250k |
| 3 | ~100k+ vectors per tenant, or a 2 s budget breached by stage 2 (derived ~80k BLOB rows, 250k exact sqlite-vec ~0.6 s, so realistic trigger is 250k-500k) | ANN: pgvector HNSW (`halfvec` expression partial indexes per model/dims, `iterative_scan`) on PostgreSQL; in-process HNSW per tenant (usearch) on the SQLite family | 1-10 ms at 250k, recall 0.97+ at 15 % selectivity with x10-x50 over-fetch |
| never as default | libSQL DiskANN with the installed driver | build time and size are unusable (section 5.2) | |

Stepwise plan: (0) index + bounded `neighbours`; (1) BLOB column behind the port, dual-read, backfill; (2) `IVectorIndex` port with `BruteForceIndex` (current behaviour, the default) and `SqliteVecIndex` / `LibsqlExactIndex`
selected by capability probe at open (never required); (3) `PgVectorIndex` behind `STORAGE_PG_URL` conformance on a pgvector server, `HnswCacheIndex` as an opt-in plugin. The bound becomes a per-index property reported in `bound`, so a caller sees "exact over N rows" or "approximate, over-fetch cap hit".

### `IVectorIndex` port sketch (brute force stays the default implementation)

```ts
/** Who may be shown: the same Visibility the repositories join; an index never stores it. */
export type VectorQuery = {
  readonly tenant: string; readonly ownerKind: VectorOwnerKind; readonly model: string; readonly dimensions: number;
  readonly vector: Float32Array; readonly limit: number; readonly visible: Visibility | null; readonly sessionId?: string | null;
};
export type VectorHit = { readonly ownerId: string; readonly score: number; readonly sessionId: string };
export type VectorSearchBound = { readonly exact: boolean; readonly rowsRead: number | null; readonly reason: "none" | "scan_bound" | "over_fetch_cap" | "time" };

export interface IVectorIndex {
  /** "brute" (default), "sqlite-vec", "libsql-exact", "pgvector", "hnsw-cache". */
  readonly kind: string;
  /** Best owner per hit, nearest first, already filtered by `visible` in the database; never text. */
  nearest(query: VectorQuery): Promise<{ readonly hits: readonly VectorHit[]; readonly bound: VectorSearchBound }>;
  /** Called inside the unit that writes/replaces/removes a vector; a no-op for indexes the database maintains itself. */
  onWrite?(vector: SessionVector): Promise<void>;
  onRemove?(ownerKind: VectorOwnerKind, ownerId: string): Promise<void>;
  /** Rebuild or verify after a model change, restore, or bulk import; progress by cursor like `unqueued`. */
  rebuild?(scope: { readonly tenant?: string; readonly model?: string }, after: string | null, limit: number): Promise<string | null>;
  close(): Promise<void>;
}
/** Chosen at open by capability probe; `BruteForceIndex` wraps `uow.vectors.scan` + `cosine` with `SCAN_BOUND` and is always available. */
export type VectorIndexFactory = (storage: IStorage, options: { readonly bound: number }) => Promise<IVectorIndex | null>;
```

Callers (`SessionHistorySearch`, `memories.search`, `neighbours`) call `nearest()`; `scan()` stays on `ISessionVectorRepository` as the brute-force implementation's primitive.

### Migrations the two table layouts need
The repo's `createSchema` only creates missing tables ("a deployed database owns its migrations", docs/STORAGE.md), so each change is a SQL migration plus an entity update.

| layout | step 0 | step 1 (BLOB) | step 3 (ANN) |
|---|---|---|---|
| SQLite family (libSQL, SQLite): `session_vectors` with `vector TEXT` | `create index ix_sv_recent on session_vectors(tenant, owner_kind, model, dimensions, embedded_at desc, owner_id, part_index, chunk_index)` | `alter table session_vectors add column vector_f32 blob null`; backfill in batches from the JSON; `scan()` reads `coalesce(vector_f32, <json path>)` for one release, writes both; then `vector` nullable and later dropped | sqlite-vec: `vec0` shadow table per `(model, dimensions)` keyed by rowid plus `vmap(rowid, owner_kind, owner_id, part, chunk, session_id)`; filled by `onWrite`, rebuilt by `rebuild` |
| PostgreSQL: same table, `vector text` | same index (plain btree) | `alter table session_vectors add column vector_bin bytea null` (or write `real[]`), same backfill and dual-read | pgvector: `create extension vector`; per-model partial expression index `((vector_bin ...)::vector(d))` or, cleaner, a typed `halfvec(d)` column per supported dimension, `hnsw` with `where model = ... and dimensions = ...`; optional list partition by tenant |

Memory facts need nothing separate: their vectors are `owner_kind = 'memory_fact'` rows of the same table, so one migration covers both, and `neighbours()` gets its candidate set from `IVectorIndex` instead of reading every fact.
Rollback is free until the JSON column is dropped (dual-read). Re-embedding on model change already deletes other models' vectors (`deleteOfOwnerExcept`), which also keeps the indexes per model small.

## 7. Not measured (documented expectation, not measured) and what a follow-up run should cover

Not measured, with my estimate:
- pgvector on a real server (HNSW build and query at 250k x 1024; not available here): expect ~1-5 ms per HNSW query, tens of minutes to build at 250k x 1024 (m=16, ef_construction=64), index about 1.2x the vector table; halfvec halves it. Based on PGlite shape (section 5.3) and pgvector documentation.
- Recall with real embedding models (Titan v2, Cohere, nomic) rather than clustered Gaussians; over-fetch factors in section 5.5 depend on how embeddings cluster per tenant (tenant-correlated topics make post-filtering worse than my random owner split).
- Full `searchSessionHistory` and `searchSessionMemory` service calls end to end (scan + cosine loop was replicated; ranking/lexical/RRF is a few ms and was not included).
- `neighbours()` itself: extrapolated from the unbounded scan numbers (section 3.5), not run.
- PostgreSQL server-side memory and CPU during scans; concurrent searches (several parallel scans multiply the ~1 GB peak: 4 concurrent bounded scans at 1024 dims is ~4 GB, estimate).
- 250k at 256 and 1536 dims (only 50k libSQL was run); SQLite and PostgreSQL at those dims; 5k at 256/1536.
- Float16/int8 stored columns with float32 rescoring; usearch i8 with proper scaling; `hnsw` filtered build in usearch with a predicate (not exposed in the JS binding).
- libSQL DiskANN with `max_neighbors`/`compress_neighbors` tuning or `@libsql/client`/newer libsql; the 5,000 x 1024 index never finished.
- Multi-process libSQL file mode with a shared in-process index (cache invalidation across processes).
- Single-rep cells: tenant/narrow variants, unbounded libSQL 250k, ORM drain, POCs, recall (deterministic but single seed).

## 8. Cleanup state

All benchmark processes I started were stopped (no bun or postgres child of the benchmarks is running). The embedded PostgreSQL instances were stopped by the harness helper at the end of each run.
**I could not delete the temporary data folder: `...\scratchpad\investigations\06-bench\tmp\` still holds about 8.9 GB** (subfolders `postgres-1024`, `poc-blob-250000-1024`, `poc-lv-250000-1024`, `poc-sv-250000-1024`, `poc-sv-50000-1024`, `drain-libsql`, `drain-sqlite`, `drain-postgres`;
a few are held open or the delete was blocked by the safety check on a wildcard `rm`). It is all under the scratchpad and can be removed with `Remove-Item -Recurse` on that one folder. The `npm\` folder (sqlite-vec, usearch, PGlite, pgvector from npm) is also scratch only.
Nothing was installed system-wide; no file under `C:\Users\U005345\Documents\GitHub` was touched.

## 9. Digest (12 lines)

1. One bounded scan (5,000 rows, 1024 d) costs 0.55-0.69 s and ~1 GB RSS on libSQL, SQLite and PostgreSQL; the cosine is 20 ms, JSON text is the cost (21.7 KB per vector, 0.13 ms per row).
2. On the SQLite family the "bounded" scan grows with the table: 0.66 -> 2.8 -> 10.6 s (libSQL) and 0.57 -> 3.5 -> 17.9 s (SQLite) at 5k / 50k / 250k; PostgreSQL stays 0.55-0.69 s.
3. One recency index (tenant, kind, model, dims, embedded_at desc, owner_id, part, chunk) cuts libSQL 250k from 10.6 s to 0.35 s; a Float32 BLOB (4,096 B vs 21,675 B, 4.7x smaller) gets scan+cosine to ~80 ms.
4. 500 ms is crossed at ~4k JSON rows read, 2 s at ~15k; BLOB+index crosses 500 ms at ~20k rows and 2 s at ~80k (derived). JSON path needs ~0.1 MB RSS per row: 2 GB fails near 20k rows read.
5. SCAN_BOUND recall@10 vs full scan: 0.095 at 50k and 0.016 at 250k for time-spread neighbours; 0.72 / 0.41 for recent topics; 0.000 for old topics (top-1 cosine 0.66 worse), with no signal to the caller.
6. `memories.neighbours` is unbounded (all clustered facts + vectors per embedded fact): O(N^2) drain, estimated 0.6 s / 1 GB at 5k facts, fails near ~80k; it breaks before search does.
7. libSQL native vectors work in libsql 0.5.29 (exact in SQL: 59 ms / 601 ms / 2.7 s at 5k / 50k / 250k) but DiskANN build is unusable (54 s and 209 MB for 1,000 x 1024) and binding a Buffer in a query panics the process.
8. The embedded PostgreSQL 17.12 has no pgvector (60 contrib extensions, no headers, no compiler, no Docker here); `STORAGE_PG_URL` + a pgvector container is the zero-code route. In PGlite+pgvector 0.8.7: HNSW ef=40 returns 5.5 of 10 rows at 15 % visibility; iterative_scan or ef=200 fixes it.
9. sqlite-vec loads on Windows in bun:sqlite, libsql and better-sqlite3: exact KNN 119 ms (50k) / 595 ms (250k), int8 346 ms; partition key + metadata give a real pre-filter; k capped at 4,096.
10. In-process usearch HNSW at 250k x 1024: 0.45 ms, recall 0.976 (f32, 1 GB RAM, 56 s build); post-filter needs x10-x50 over-fetch at 15 % visibility and x200 at 1 %; visibility must stay a DB join on candidates.
11. Plan: (0) recency index + bound `neighbours`; (1) BLOB column; (2) `IVectorIndex` with `BruteForceIndex` default + exact sqlite-vec/libSQL SQL; (3) pgvector / HNSW cache past ~250-500k vectors per tenant.
12. Load: 22-thread machine at 14-51 % CPU from another agent; bounded cells 3 reps (30/10/3 queries), most variants and all POCs single-run; 8.9 GB of temp data left in `06-bench\tmp` (delete was blocked).

Follow-up run should cover: pgvector on a real server (docker `pgvector/pgvector:pg17` via `STORAGE_PG_URL`); real embeddings for recall; `neighbours()` and the full search services end to end; 250k at 256/1536 dims on all databases; concurrent scans and PostgreSQL server memory; int8/f16 with float rescoring; recall with tenant-correlated topics; a driver-upgrade retest of libSQL DiskANN.
