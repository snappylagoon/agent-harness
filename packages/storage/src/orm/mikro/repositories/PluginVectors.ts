/**
 * `MikroPluginVectorRepository` (`uow.pluginVectors`): `IPluginVectorRepository` over MikroORM, brute force. The vectors are
 * `plugin_vectors` rows (a Float32 blob each); `nearest` reads the newest `scanLimit + 1` rows of one generation (the extra row says
 * the bound cut), joined to the LIVE records, and ranks them in code by the collection's metric. Nothing is cached: a rolled-back
 * write never shows. The pgvector adapter (`PluginVectorsPgvector.ts`) extends this class and ranks in the database instead.
 */

import { AiErrorCode } from "@agent-harness/core";
import type { PluginDataVectorMetric } from "@agent-harness/core";
import type { PluginRecord, PluginVectorRecord, PluginVectorStateRecord } from "@agent-harness/sessions";
import { SessionConflict } from "@agent-harness/sessions/Errors";
import type { PluginDataCollectionKey, PluginDataKey } from "@agent-harness/sessions/repositories/PluginData";
import type {
  IPluginVectorRepository,
  PluginUnembedded,
  PluginVectorCapabilities,
  PluginVectorHit,
  PluginVectorNearest,
  PluginVectorQuery,
} from "@agent-harness/sessions/repositories/PluginVectors";
import { cosine } from "@agent-harness/sessions/search/Rank";
import { PluginRecordEntity, PluginVectorEntity, PluginVectorStateEntity } from "../Entities";
import type { MikroUnit } from "../Unit";
import { decodeVector, type VectorBytes } from "../VectorCodec";
import { recordOf } from "./PluginData";
import { select, without } from "./Support";
import type { Sql } from "./Support";

/** Brute force: exact over the newest `scanLimit` rows. */
export const BRUTE_FORCE_CAPABILITIES: PluginVectorCapabilities = { exact: true, approximate: false, scanBounded: true, maxDimension: 65535, nativeIndex: false };

/** A higher score is nearer for every metric: the cosine, the dot product, and the negated euclidean distance. 0 for vectors of different sizes. */
export function vectorScore(metric: PluginDataVectorMetric, left: readonly number[], right: readonly number[]): number {
  if (left.length !== right.length) {
    return 0;
  }
  switch (metric) {
    case "dot":
      return left.reduce((sum, value, index) => sum + value * (right[index] as number), 0);
    case "l2":
      return -Math.sqrt(left.reduce((sum, value, index) => sum + (value - (right[index] as number)) ** 2, 0));
    default:
      return cosine(left, right);
  }
}

/** The SQL of one collection's generation joined to its live records, with the optional scope filter. `from` begins at `from plugin_vectors v`. */
export function generationCandidates(query: Pick<PluginVectorQuery, "tenant" | "plugin" | "collection" | "generation" | "scopes">, size: number): Sql & { readonly from: string } {
  const scopes = query.scopes ?? [];
  const scoped = scopes.length === 0 ? "" : ` and (${scopes.map(() => "(v.scope_kind = ? and v.scope_id = ?)").join(" or ")})`;
  const text = `from plugin_vectors v
        join plugin_records r on r.tenant = v.tenant and r.plugin = v.plugin and r.collection = v.collection
          and r.scope_kind = v.scope_kind and r.scope_id = v.scope_id and r.id = v.record_id and r.deleted_at is null
        where v.tenant = ? and v.plugin = ? and v.collection = ? and v.generation = ? and v.dimensions = ?${scoped}`;
  return { from: text, text, params: [query.tenant, query.plugin, query.collection, query.generation, size, ...scopes.flatMap((s) => [s.scopeKind, s.scopeId])] };
}

export class MikroPluginVectorRepository implements IPluginVectorRepository {
  constructor(protected readonly unit: MikroUnit) {}

  async capabilities(): Promise<PluginVectorCapabilities> {
    return BRUTE_FORCE_CAPABILITIES;
  }

  async getState(key: PluginDataCollectionKey): Promise<PluginVectorStateRecord | null> {
    return await this.unit.one<PluginVectorStateRecord>(PluginVectorStateEntity, { ...key });
  }

  async putState(record: PluginVectorStateRecord): Promise<PluginVectorStateRecord> {
    const row = { ...record, updatedAt: this.unit.now() };
    const where = { tenant: record.tenant, plugin: record.plugin, collection: record.collection };
    if ((await this.getState(where)) === null) {
      await this.unit.insert(PluginVectorStateEntity, row);
    } else {
      await this.unit.update(PluginVectorStateEntity, where, without(row, "tenant", "plugin", "collection"));
    }
    return row;
  }

  async put(vector: PluginVectorRecord): Promise<void> {
    if (vector.vector.length !== vector.dimensions) {
      throw new SessionConflict(
        AiErrorCode.VectorDimensionMismatch,
        `a vector of ${vector.vector.length} values for ${vector.dimensions} declared dimensions of '${vector.plugin}/${vector.collection}'`,
        { plugin: vector.plugin, collection: vector.collection, expected: vector.dimensions, actual: vector.vector.length },
      );
    }
    const row = { ...vector, embeddedAt: vector.embeddedAt ?? this.unit.now() };
    await this.unit.delete(PluginVectorEntity, keyOf(row));
    await this.unit.insert(PluginVectorEntity, row);
    await this.afterPut(row);
  }

  /** The adapter's hook: runs in the same unit after a row is written. */
  protected async afterPut(_vector: PluginVectorRecord): Promise<void> {}

  async deleteRecord(key: PluginDataKey, recordId: string): Promise<number> {
    return await this.unit.delete(PluginVectorEntity, { ...key, recordId });
  }

  async deleteGeneration(key: PluginDataCollectionKey, generation: number): Promise<number> {
    return await this.unit.delete(PluginVectorEntity, { ...key, generation });
  }

  async countGeneration(key: PluginDataCollectionKey, generation: number): Promise<number> {
    return await this.unit.count(PluginVectorEntity, { ...key, generation });
  }

  async nearest(query: PluginVectorQuery): Promise<PluginVectorNearest> {
    const found = generationCandidates(query, query.vector.length);
    // one row more than the bound says the bound cut
    const rows = await select<{ record_id: string; scope_kind: string; scope_id: string; vector: VectorBytes }>(
      this.unit,
      `select v.record_id, v.scope_kind, v.scope_id, v.vector ${found.from}
        order by v.embedded_at desc, v.record_id asc, v.chunk_index asc
        limit ?`,
      [...found.params, query.scanLimit + 1],
    );
    const truncated = rows.length > query.scanLimit;
    const best = new Map<string, PluginVectorHit>();
    for (const row of rows.slice(0, query.scanLimit)) {
      const score = vectorScore(query.metric, query.vector, decodeVector(row.vector));
      const id = `${row.scope_kind}\u0000${row.scope_id}\u0000${row.record_id}`;
      const held = best.get(id);
      if (held === undefined || score > held.score) {
        best.set(id, { recordId: row.record_id, scopeKind: row.scope_kind, scopeId: row.scope_id, score });
      }
    }
    const hits = [...best.values()].sort((a, b) => b.score - a.score || (a.recordId < b.recordId ? -1 : a.recordId > b.recordId ? 1 : 0)).slice(0, query.k);
    return { hits, scanned: best.size, truncated };
  }

  async listUnembedded(key: PluginDataCollectionKey, options: { readonly model: string; readonly limit: number }): Promise<readonly PluginUnembedded[]> {
    const rows = await select(
      this.unit,
      `select r.* from plugin_records r
        where r.tenant = ? and r.plugin = ? and r.collection = ? and r.deleted_at is null
          and (r.embedded_hash is null or r.embedded_model is null or r.embedded_model <> ? or r.embedded_at is null or r.embedded_at < r.updated_at)
        order by r.updated_at asc, r.id asc
        limit ?`,
      [key.tenant, key.plugin, key.collection, options.model, options.limit],
    );
    return rows.map((row) => {
      const record: PluginRecord = recordOf(row);
      return { record, embeddedHash: record.embeddedHash };
    });
  }

  async markEmbedded(key: PluginDataKey, marks: readonly { readonly id: string; readonly hash: string }[], model: string, at: Date): Promise<void> {
    for (const mark of marks) {
      await this.unit.update(PluginRecordEntity, { ...key, id: mark.id }, { embeddedAt: at, embeddedModel: model, embeddedHash: mark.hash });
    }
  }
}

function keyOf(vector: PluginVectorRecord): Record<string, unknown> {
  const { tenant, plugin, collection, scopeKind, scopeId, recordId, model, generation, chunkIndex } = vector;
  return { tenant, plugin, collection, scopeKind, scopeId, recordId, model, generation, chunkIndex };
}
