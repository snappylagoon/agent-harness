/**
 * `MikroPluginVectorsPgvector`: the opt-in `IPluginVectorRepository` for PostgreSQL with pgvector (`openStorage(url, { vectorIndex: "pgvector" })`).
 * As for sessions (`PgvectorIndex.ts`), the Float32 blob stays the system of record and an `embedding vector` column on the same row
 * is what pgvector ranks; `put` fills it in the same unit. The candidate set is the SAME SQL as brute force (`generationCandidates`:
 * one generation, the live records, the scopes asked for), so pgvector only orders what the joins let through.
 *
 * Differences from brute force, on purpose: it ranks the whole generation in the database (`scanLimit` is the most vectors ranked,
 * the nearest) and `truncated` is always false; with an HNSW index (`installPluginVectorsPgvector`) the cosine order is approximate
 * (`approximate` says so), the dot and l2 metrics are exact scans; a vector with a value that is not finite has no `embedding` and is never a candidate.
 */

import type { PluginDataVectorMetric } from "@agent-harness/core";
import type { PluginVectorRecord } from "@agent-harness/sessions";
import type { PluginVectorCapabilities, PluginVectorNearest, PluginVectorQuery } from "@agent-harness/sessions/repositories/PluginVectors";
import type { MikroUnit } from "../Unit";
import { literal } from "./PgvectorIndex";
import { MikroPluginVectorRepository, generationCandidates } from "./PluginVectors";
import { run, select } from "./Support";

/** The pgvector operator of a metric, and how its distance becomes a score (higher is nearer). */
const OPERATORS: Readonly<Record<PluginDataVectorMetric, { readonly operator: string; readonly score: (distance: number) => number }>> = {
  cosine: { operator: "<=>", score: (distance) => 1 - distance },
  // `<#>` is the NEGATIVE inner product
  dot: { operator: "<#>", score: (distance) => -distance },
  l2: { operator: "<->", score: (distance) => -distance },
};

/** An HNSW index holds vectors of at most this many dimensions. */
export const PGVECTOR_MAX_INDEXED_DIMENSION = 2000;

export class MikroPluginVectorsPgvector extends MikroPluginVectorRepository {
  constructor(
    unit: MikroUnit,
    private readonly approximate: boolean,
  ) {
    super(unit);
  }

  override async capabilities(): Promise<PluginVectorCapabilities> {
    return { exact: !this.approximate, approximate: this.approximate, scanBounded: false, maxDimension: PGVECTOR_MAX_INDEXED_DIMENSION, nativeIndex: true };
  }

  /** Set the `embedding` of the row just written. */
  protected override async afterPut(vector: PluginVectorRecord): Promise<void> {
    const text = literal(vector.vector);
    if (text === null) {
      return;
    }
    await run(
      this.unit,
      `update plugin_vectors set embedding = ?::vector
        where tenant = ? and plugin = ? and collection = ? and scope_kind = ? and scope_id = ? and record_id = ? and model = ? and generation = ? and chunk_index = ?`,
      [text, vector.tenant, vector.plugin, vector.collection, vector.scopeKind, vector.scopeId, vector.recordId, vector.model, vector.generation, vector.chunkIndex],
    );
  }

  override async nearest(query: PluginVectorQuery): Promise<PluginVectorNearest> {
    const text = literal(query.vector);
    const size = query.vector.length;
    if (text === null || size === 0 || !Number.isInteger(size)) {
      return { hits: [], scanned: 0, truncated: false };
    }
    const { operator, score } = OPERATORS[query.metric];
    const found = generationCandidates(query, size);
    if (this.approximate) {
      // the scope filter applies to what the HNSW index returns: keep asking it for more until `limit` rows pass
      await select(this.unit, "select set_config('hnsw.iterative_scan', 'relaxed_order', true)");
    }
    // the cast gives the expression the index was made on (`installPluginVectorsPgvector`); the dimensions are an integer of ours, never text
    const rows = await select<{ record_id: string; scope_kind: string; scope_id: string; d: number | string | null }>(
      this.unit,
      `select record_id, scope_kind, scope_id, min(d) as d
         from (select v.record_id, v.scope_kind, v.scope_id, (v.embedding::vector(${size}) ${operator} ?::vector(${size})) as d
                 ${found.from} and v.embedding is not null
                order by d
                limit ?) ranked
        group by record_id, scope_kind, scope_id
        order by d asc, record_id asc
        limit ?`,
      [text, ...found.params, query.scanLimit, query.k],
    );
    const hits = rows.map((row) => ({
      recordId: row.record_id,
      scopeKind: row.scope_kind,
      scopeId: row.scope_id,
      // a zero vector has no cosine: 0, as the code cosine says
      score: Number.isFinite(Number(row.d)) ? score(Number(row.d)) : 0,
    }));
    return { hits, scanned: hits.length, truncated: false };
  }
}

/**
 * Make what the adapter needs, once, in PostgreSQL (the `embedding` column on `plugin_vectors`, and a partial HNSW index on the
 * cosine of each given size). Idempotent; the extension is made by `installPgvector`, which runs first.
 */
export async function installPluginVectorsPgvector(execute: (statement: string) => Promise<unknown>, dimensions: readonly number[] = []): Promise<void> {
  await execute("create extension if not exists vector");
  await execute("alter table plugin_vectors add column if not exists embedding vector");
  for (const size of dimensions) {
    if (!Number.isInteger(size) || size <= 0 || size > PGVECTOR_MAX_INDEXED_DIMENSION) {
      throw new Error(`an HNSW index holds vectors of at most ${PGVECTOR_MAX_INDEXED_DIMENSION} dimensions; got ${size}`);
    }
    await execute(
      `create index if not exists ix_plugin_vectors_hnsw_${size} on plugin_vectors using hnsw ((embedding::vector(${size})) vector_cosine_ops) where dimensions = ${size}`,
    );
  }
}
