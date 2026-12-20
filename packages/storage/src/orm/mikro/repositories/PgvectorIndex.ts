
import type { SessionVector, VectorOwnerKind } from "@agent-harness/sessions";
import type { IVectorIndex, Nearest, NearestQuery } from "@agent-harness/sessions/repositories/VectorIndex";
import type { MikroUnit } from "../Unit";
import { historyCandidates, MikroSessionVectorRepository } from "./Embeddings";
import { memoryCandidateSql } from "./VectorIndex";
import { run, select } from "./Support";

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

  get vectors(): MikroSessionVectorRepository {
    return this.rows;
  }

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
      await select(this.unit, "select set_config('hnsw.iterative_scan', 'relaxed_order', true)");
    }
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
      score: Number.isFinite(Number(row.score)) ? Number(row.score) : 0,
    }));
    return { hits, scanned: hits.length, truncated: false };
  }
}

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
