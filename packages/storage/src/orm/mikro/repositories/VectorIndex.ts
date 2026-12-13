/**
 * `MikroBruteForceVectorIndex` (`uow.vectorIndex`): the default `IVectorIndex`. The vectors are the `session_vectors` rows (a Float32
 * blob each), so `put` and `remove` are the vector repository's writes in the same unit, and `nearest` reads the newest `scanLimit`
 * candidate rows with the candidate set joined in SQL (the session's visibility, the owner's boundary) and ranks them by an exact
 * cosine in code. Nothing is cached: a rolled-back write never shows.
 */

import type { SessionVector, VectorOwnerKind } from "@agent-harness/sessions";
import type { IVectorIndex, Nearest, NearestQuery } from "@agent-harness/sessions/repositories/VectorIndex";
import { cosine } from "@agent-harness/sessions/search/Rank";
import type { MikroUnit } from "../Unit";
import { decodeVector, type VectorBytes } from "../VectorCodec";
import { MikroSessionVectorRepository } from "./Embeddings";
import { inList, select } from "./Support";

type Candidate = { readonly ownerKind: VectorOwnerKind; readonly ownerId: string; readonly vector: readonly number[] };

export class MikroBruteForceVectorIndex implements IVectorIndex {
  private readonly rows: MikroSessionVectorRepository;

  constructor(private readonly unit: MikroUnit) {
    this.rows = new MikroSessionVectorRepository(unit);
  }

  async put(vector: SessionVector): Promise<void> {
    await this.rows.write(vector);
  }

  async remove(ownerKind: VectorOwnerKind, ownerId: string): Promise<number> {
    return await this.rows.deleteOfOwner(ownerKind, ownerId);
  }

  async nearest(query: NearestQuery): Promise<Nearest> {
    const { vector, within } = query;
    // one row more than the bound says the bound cut
    const read = query.scanLimit + 1;
    const candidates: readonly Candidate[] =
      within.kind === "history"
        ? await this.rows.scan({
            tenant: within.tenant,
            ownerKind: within.ownerKind,
            model: query.model,
            dimensions: vector.length,
            limit: read,
            visible: within.visible ?? null,
            sessionId: within.sessionId ?? null,
            candidates: within.candidates ?? null,
          })
        : await this.memoryCandidates(query, read);
    const truncated = candidates.length > query.scanLimit;
    const best = new Map<string, { ownerKind: VectorOwnerKind; ownerId: string; score: number }>();
    for (const one of candidates.slice(0, query.scanLimit)) {
      const score = cosine(vector, one.vector);
      const key = `${one.ownerKind}\u0000${one.ownerId}`;
      const held = best.get(key);
      if (held === undefined || score > held.score) {
        best.set(key, { ownerKind: one.ownerKind, ownerId: one.ownerId, score });
      }
    }
    const hits = [...best.values()]
      .sort((a, b) => b.score - a.score || (a.ownerId < b.ownerId ? -1 : a.ownerId > b.ownerId ? 1 : 0))
      .slice(0, query.k);
    return { hits, scanned: best.size, truncated };
  }

  /** The newest `limit` vectors of the active, clustered facts of the boundary (a join on the fact), never the excluded one. */
  private async memoryCandidates(query: NearestQuery, limit: number): Promise<Candidate[]> {
    const found = memoryCandidateSql(query);
    if (found === null) {
      return [];
    }
    const rows = await select<{ owner_id: string; vector: VectorBytes }>(
      this.unit,
      `select v.owner_id, v.vector ${found.from}
        order by v.embedded_at desc, v.owner_id asc, v.part_index asc, v.chunk_index asc
        limit ?`,
      [...found.params, limit],
    );
    return rows.map((row) => ({ ownerKind: "memory_fact" as const, ownerId: row.owner_id, vector: decodeVector(row.vector) }));
  }
}

/**
 * The candidate set of a memory query, in SQL, shared by every index: the vectors of the active, clustered facts of the boundary
 * (a join on the fact: tenant, agent, team, types, owner), of the query's model and size, never the excluded fact. Null: the boundary
 * has no session types, so no candidates. `from` begins at `from session_vectors v`.
 */
export function memoryCandidateSql(query: NearestQuery): { readonly from: string; readonly params: unknown[] } | null {
  const within = query.within;
  if (within.kind !== "memory" || within.boundary.sessionTypes.length === 0) {
    return null;
  }
  const { boundary, exclude } = within;
  const types = inList("m.session_type", boundary.sessionTypes);
  return {
    from: `from session_vectors v join session_memories m on m.id = v.owner_id
        where v.tenant = ? and v.owner_kind = 'memory_fact' and v.model = ? and v.dimensions = ?
          and m.tenant = ? and m.agent_ref = ? and ${boundary.teamRef === null ? "m.team_ref is null" : "m.team_ref = ?"}
          and ${types.text}${boundary.visibility === "owner" ? " and m.owner_id = ?" : ""}
          and m.superseded_by is null and m.cluster_id is not null and m.id <> ?`,
    params: [
      boundary.tenant,
      query.model,
      query.vector.length,
      boundary.tenant,
      boundary.agentRef,
      ...(boundary.teamRef === null ? [] : [boundary.teamRef]),
      ...types.params,
      ...(boundary.visibility === "owner" ? [boundary.ownerId] : []),
      exclude,
    ],
  };
}
