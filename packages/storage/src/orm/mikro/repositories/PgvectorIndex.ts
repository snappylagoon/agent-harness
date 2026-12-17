/**
 * `MikroPgvectorIndex`: an opt-in `IVectorIndex` for PostgreSQL with the pgvector extension (`openStorage(url, { vectorIndex: "pgvector" })`).
 * The default stays brute force (`VectorIndex.ts`).
 *
 * The vector's values are kept in the Float32 blob as always (the system of record) and, on the same row, in an `embedding vector`
 * column that pgvector ranks: the vector repository calls `fill` after every write, in the same unit, and a row's `embedding` goes
 * with the row. The candidate set is the SAME SQL the brute-force index reads (`historyCandidates`, `memoryCandidateSql`): tenant, the
 * session's visibility joined in the query, the owner's boundary. pgvector only orders what those joins let through, so a vector of
 * another tenant or of a session the caller may not see is never returned.
 *
 * Differences from brute force, on purpose:
 *   - it ranks the whole candidate set in the database (cosine distance `<=>`), not only the newest `scanLimit` rows: `scanLimit` is
 *     the most vectors ranked (the nearest), and `truncated` is always false (nothing newer was preferred over a nearer one);
 *   - with an HNSW index (`installPgvector({ dimensions })`) the order is approximate (`hnsw.iterative_scan = relaxed_order` keeps a
 *     selective filter from starving the result); without one it is exact (a scan of the candidates in the database);
 *   - a vector with a value that is not finite has no `embedding` (pgvector refuses it) and is never a candidate.
 */

import type { SessionVector, VectorOwnerKind } from "@agent-harness/sessions";
import type { IVectorIndex, Nearest, NearestQuery } from "@agent-harness/sessions/repositories/VectorIndex";
import type { MikroUnit } from "../Unit";
import { historyCandidates, MikroSessionVectorRepository } from "./Embeddings";
import { memoryCandidateSql } from "./VectorIndex";
import { run, select } from "./Support";

/**
 * A vector as pgvector's text input (`[1,2,3]`); null when a value is not finite, which pgvector cannot hold. Nine significant digits
 * are what a Float32 needs, and the shorter text matters: a statement with a parameter of about 16 KB or more took 40 ms a call
 * through Docker's localhost forwarding (1024 values at 17 digits: 43 ms; at 9 digits it is under the size where that starts).
 */
export function literal(vector: readonly number[]): string | null {
  return vector.every((value) => Number.isFinite(value)) ? `[${vector.map((value) => Number(Math.fround(value).toPrecision(9))).join(",")}]` : null;
}

export class MikroPgvectorIndex implements IVectorIndex {
  private readonly rows: MikroSessionVectorRepository;

  constructor(
    private readonly unit: MikroUnit,
    private readonly approximate: boolean,
  ) {
    this.rows = new MikroSessionVectorRepository(unit, async (vector) => await this.fill(vector));
  }

  /** The vector repository to use with this index: its writes fill the `embedding` column. */
  get vectors(): MikroSessionVectorRepository {
    return this.rows;
  }

  /** Set the `embedding` of the row just written. */
  async fill(vector: SessionVector): Promise<void> {
    const text = literal(vector.vector);
    if (text === null) {
      return;
    }
    await run(
      this.unit,
      "update session_vectors set embedding = ?::vector where owner_kind = ? and owner_id = ? and model = ? and part_index = ? and chunk_index = ?",
      [text, vector.ownerKind, vector.ownerId, vector.model, vector.partIndex, vector.chunkIndex],
    );
  }

  async put(vector: SessionVector): Promise<void> {
    await this.rows.write(vector);
  }

  async remove(ownerKind: VectorOwnerKind, ownerId: string): Promise<number> {
    return await this.rows.deleteOfOwner(ownerKind, ownerId);
  }

  async nearest(query: NearestQuery): Promise<Nearest> {
    const text = literal(query.vector);
    const size = query.vector.length;
    if (text === null || size === 0 || !Number.isInteger(size)) {
      return { hits: [], scanned: 0, truncated: false };
    }
    const { within } = query;
    let candidates: { readonly from: string; readonly params: unknown[] };
    if (within.kind === "history") {
      const { joins, where } = historyCandidates(this.unit, within);
      candidates = {
        from: `from session_vectors v${joins}
        where v.tenant = ? and v.owner_kind = ? and v.model = ? and v.dimensions = ?${within.sessionId == null ? "" : " and v.session_id = ?"} and ${where.text}`,
        params: [within.tenant, within.ownerKind, query.model, size, ...(within.sessionId == null ? [] : [within.sessionId]), ...where.params],
      };
    } else {
      const found = memoryCandidateSql(query);
      if (found === null) {
        return { hits: [], scanned: 0, truncated: false };
      }
      candidates = found;
    }
    if (this.approximate) {
      // a filter (visibility, boundary) is applied to what the HNSW index returns: keep asking it for more until `limit` rows pass
      await select(this.unit, "select set_config('hnsw.iterative_scan', 'relaxed_order', true)");
    }
    // the cast gives the expression the index was made on (`installPgvector`); the dimensions are an integer of ours, never text
    const rows = await select<{ owner_kind: string; owner_id: string; score: number | string | null }>(
      this.unit,
      `select owner_kind, owner_id, max(1 - d) as score
         from (select v.owner_kind, v.owner_id, (v.embedding::vector(${size}) <=> ?::vector(${size})) as d
                 ${candidates.from} and v.embedding is not null
                order by d
                limit ?) ranked
        group by owner_kind, owner_id
        order by score desc, owner_id asc
        limit ?`,
      [text, ...candidates.params, query.scanLimit, query.k],
    );
    const hits = rows.map((row) => ({
      ownerKind: row.owner_kind as VectorOwnerKind,
      ownerId: row.owner_id,
      // a zero vector has no cosine: 0, as the code cosine says
      score: Number.isFinite(Number(row.score)) ? Number(row.score) : 0,
    }));
    return { hits, scanned: hits.length, truncated: false };
  }
}

/**
 * Make what the index needs, once, in PostgreSQL (the extension, the `embedding` column, and an HNSW index on the cosine of each
 * given size). Idempotent. The `vector` extension must be installed on the server (the `pgvector/pgvector` image has it).
 */
export async function installPgvector(execute: (statement: string) => Promise<unknown>, dimensions: readonly number[] = []): Promise<void> {
  await execute("create extension if not exists vector");
  await execute("alter table session_vectors add column if not exists embedding vector");
  for (const size of dimensions) {
    if (!Number.isInteger(size) || size <= 0 || size > 2000) {
      throw new Error(`an HNSW index holds vectors of at most 2000 dimensions; got ${size}`);
    }
    await execute(
      `create index if not exists ix_session_vectors_hnsw_${size} on session_vectors using hnsw ((embedding::vector(${size})) vector_cosine_ops) where dimensions = ${size}`,
    );
  }
}
