/** `MikroPluginDataRepository`: `IPluginDataRepository` over MikroORM. Every record statement carries the whole key; no event is emitted here. */

import { AiErrorCode, decodePluginCursor, encodePluginCursor } from "@agent-harness/core";
import type { PluginDataFilter, PluginDataScalar } from "@agent-harness/core";
import { SessionConflict } from "@agent-harness/sessions/Errors";
import type { PluginCollectionRecord, PluginMigrationRecord, PluginRecord } from "@agent-harness/sessions";
import type { IPluginDataRepository, PluginDataCollectionKey, PluginDataKey, PluginDataPage, PluginDataQuery } from "@agent-harness/sessions/repositories/PluginData";
import { PluginCollectionEntity, PluginMigrationEntity, PluginRecordEntity } from "../Entities";
import type { MikroUnit } from "../Unit";
import { decodeJson } from "../../../Json";
import { compileAfter, compileFilter, compileOrder } from "./PluginDataFilter";
import { allOf, anyOf, select, without } from "./Support";
import type { Sql } from "./Support";

export class MikroPluginDataRepository implements IPluginDataRepository {
  constructor(private readonly unit: MikroUnit) {}

  async getCollection(tenant: string, plugin: string, name: string): Promise<PluginCollectionRecord | null> {
    return await this.unit.one<PluginCollectionRecord>(PluginCollectionEntity, { tenant, plugin, name });
  }

  async putCollection(record: PluginCollectionRecord): Promise<PluginCollectionRecord> {
    const now = this.unit.now();
    const stored = await this.getCollection(record.tenant, record.plugin, record.name);
    if (stored === null) {
      const row = { ...record, createdAt: record.createdAt ?? now, updatedAt: now };
      await this.unit.insert(PluginCollectionEntity, row);
      return row;
    }
    const row = { ...record, createdAt: stored.createdAt, updatedAt: now };
    await this.unit.update(PluginCollectionEntity, { tenant: record.tenant, plugin: record.plugin, name: record.name }, without(row, "tenant", "plugin", "name"));
    return row;
  }

  async listMigrations(tenant: string, plugin: string, collection: string): Promise<readonly PluginMigrationRecord[]> {
    return await this.unit.rows<PluginMigrationRecord>(PluginMigrationEntity, { tenant, plugin, collection }, { orderBy: { version: "asc" } });
  }

  async recordMigration(record: PluginMigrationRecord): Promise<PluginMigrationRecord> {
    const where = { tenant: record.tenant, plugin: record.plugin, collection: record.collection, version: record.version };
    const stored = await this.unit.one<PluginMigrationRecord>(PluginMigrationEntity, where);
    if (stored !== null) {
      if (stored.checksum !== record.checksum) {
        throw new SessionConflict(
          AiErrorCode.ChecksumMismatch,
          `migration ${record.version} of '${record.plugin}/${record.collection}' was applied with another checksum`,
          { plugin: record.plugin, collection: record.collection, version: record.version },
        );
      }
      return stored;
    }
    const row = { ...record, appliedAt: record.appliedAt ?? this.unit.now() };
    await this.unit.insert(PluginMigrationEntity, row);
    return row;
  }

  async create(key: PluginDataKey, id: string, data: Record<string, unknown>): Promise<PluginRecord | null> {
    const now = this.unit.now();
    const stored = await this.unit.one<PluginRecord>(PluginRecordEntity, { ...key, id });
    if (stored === null) {
      const row: PluginRecord = { ...key, id, version: 1, data, createdAt: now, updatedAt: now, deletedAt: null, embeddedAt: null, embeddedModel: null, embeddedHash: null };
      await this.unit.insert(PluginRecordEntity, row);
      return row;
    }
    if (stored.deletedAt === null) {
      return null;
    }
    const revived = { data, version: stored.version + 1, updatedAt: now, deletedAt: null };
    const changed = await this.unit.race(PluginRecordEntity, { ...key, id, version: stored.version, deletedAt: { $ne: null } }, revived);
    return changed === 0 ? null : { ...stored, ...revived };
  }

  async purge(key: PluginDataCollectionKey): Promise<number> {
    return await this.unit.delete(PluginRecordEntity, { ...key });
  }

  async get(key: PluginDataKey, id: string): Promise<PluginRecord | null> {
    return await this.unit.one<PluginRecord>(PluginRecordEntity, { ...key, id, deletedAt: null });
  }

  async list(key: PluginDataKey, options: { readonly limit: number; readonly afterId?: string }): Promise<readonly PluginRecord[]> {
    const after = options.afterId === undefined ? {} : { id: { $gt: options.afterId } };
    return await this.unit.rows<PluginRecord>(PluginRecordEntity, { ...key, ...after, deletedAt: null }, { orderBy: { id: "asc" }, limit: options.limit });
  }

  async update(key: PluginDataKey, id: string, data: Record<string, unknown>, expectedVersion: number): Promise<PluginRecord | null> {
    const next = { data, version: expectedVersion + 1, updatedAt: this.unit.now() };
    const changed = await this.unit.race(PluginRecordEntity, { ...key, id, version: expectedVersion, deletedAt: null }, next);
    return changed === 0 ? null : await this.get(key, id);
  }

  async delete(key: PluginDataKey, id: string): Promise<boolean> {
    const stored = await this.get(key, id);
    if (stored === null) {
      return false;
    }
    const now = this.unit.now();
    const changed = await this.unit.race(PluginRecordEntity, { ...key, id, version: stored.version, deletedAt: null }, { version: stored.version + 1, updatedAt: now, deletedAt: now });
    return changed > 0;
  }

  async query(keys: readonly PluginDataKey[], options: PluginDataQuery): Promise<PluginDataPage> {
    const order = options.order ?? [];
    const limit = Math.max(1, Math.floor(options.limit));
    const parts: Sql[] = [visible(keys)];
    if (options.filter !== undefined) {
      parts.push(compileFilter(this.unit.dialect, options.filter));
    }
    if (options.after !== undefined) {
      const cursor = decodePluginCursor(options.after);
      if (cursor === null || cursor.values.length !== order.length) {
        throw new SessionConflict(AiErrorCode.InvalidInput, "the cursor does not belong to this query", {});
      }
      parts.push(compileAfter(this.unit.dialect, order, cursor.values, cursor.id));
    }
    const where = allOf(parts);
    const ordered = compileOrder(this.unit.dialect, order);
    const found = await select<RawRow>(
      this.unit,
      `select r.* from ${TABLE} r where ${where.text} order by ${ordered.text} limit ${limit + 1}`,
      [...where.params, ...ordered.params],
    );
    const rows = found.slice(0, limit).map(recordOf);
    const last = rows[rows.length - 1];
    const next = found.length > limit && last !== undefined ? encodePluginCursor({ values: order.map((entry) => sortValue(last, entry.field)), id: last.id }) : null;
    return { rows, nextCursor: next };
  }

  async count(keys: readonly PluginDataKey[], filter?: PluginDataFilter): Promise<number> {
    const where = allOf([visible(keys), filter === undefined ? undefined : compileFilter(this.unit.dialect, filter)]);
    const found = await select<{ n: number | string }>(this.unit, `select count(*) as n from ${TABLE} r where ${where.text}`, where.params);
    return Number(found[0]?.n ?? 0);
  }

  async usage(key: PluginDataCollectionKey): Promise<{ readonly rows: number; readonly bytes: number }> {
    const found = await select<{ n: number | string; bytes: number | string | null }>(
      this.unit,
      `select count(*) as n, coalesce(sum(length(data)), 0) as bytes from ${TABLE} where tenant = ? and plugin = ? and collection = ? and deleted_at is null`,
      [key.tenant, key.plugin, key.collection],
    );
    return { rows: Number(found[0]?.n ?? 0), bytes: Number(found[0]?.bytes ?? 0) };
  }

  async upsert(key: PluginDataKey, id: string, data: Record<string, unknown>): Promise<PluginRecord | null> {
    const now = this.unit.now();
    const fresh: PluginRecord = { ...key, id, version: 1, data, createdAt: now, updatedAt: now, deletedAt: null, embeddedAt: null, embeddedModel: null, embeddedHash: null };
    const inserted = await this.unit.use((em) => em.createQueryBuilder(PluginRecordEntity).insert(fresh as never).onConflict().ignore().execute("run"));
    if (inserted.affectedRows === 1) {
      return fresh;
    }
    const stored = await this.unit.one<PluginRecord>(PluginRecordEntity, { ...key, id });
    if (stored === null) {
      return null;
    }
    const next = { data, version: stored.version + 1, updatedAt: now, deletedAt: null };
    const changed = await this.unit.race(PluginRecordEntity, { ...key, id, version: stored.version }, next);
    return changed === 0 ? null : { ...stored, ...next };
  }
}

const TABLE = "plugin_records";

type RawRow = Record<string, unknown>;

const date = (v: unknown): Date | null => (v === null || v === undefined ? null : new Date(Number(v)));

export function recordOf(row: RawRow): PluginRecord {
  const data = typeof row["data"] === "string" ? decodeJson(row["data"]) : row["data"];
  return {
    tenant: String(row["tenant"]),
    plugin: String(row["plugin"]),
    collection: String(row["collection"]),
    scopeKind: String(row["scope_kind"]),
    scopeId: String(row["scope_id"]),
    id: String(row["id"]),
    version: Number(row["version"]),
    data: (data ?? {}) as Record<string, unknown>,
    createdAt: date(row["created_at"]),
    updatedAt: date(row["updated_at"]),
    deletedAt: date(row["deleted_at"]),
    embeddedAt: date(row["embedded_at"]),
    embeddedModel: row["embedded_model"] === null || row["embedded_model"] === undefined ? null : String(row["embedded_model"]),
    embeddedHash: row["embedded_hash"] === null || row["embedded_hash"] === undefined ? null : String(row["embedded_hash"]),
  };
}

/** A row's value for a sort field, as the cursor keeps it (null when the field is absent or not a scalar). */
function sortValue(row: PluginRecord, field: string): PluginDataScalar | null {
  const value: unknown =
    field === "id" ? row.id : field === "version" ? row.version : field === "created_at" ? row.createdAt?.getTime() : field === "updated_at" ? row.updatedAt?.getTime() : row.data[field];
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? value : null;
}

/**
 * The live rows of the given scopes; an id live in a later scope hides the rows of the earlier ones. Every statement carries the
 * keys itself, so no filter can widen it.
 */
function visible(keys: readonly PluginDataKey[]): Sql {
  const scopes = keys.map((key, index) => {
    const own: Sql = { text: "r.tenant = ? and r.plugin = ? and r.collection = ? and r.scope_kind = ? and r.scope_id = ?", params: [key.tenant, key.plugin, key.collection, key.scopeKind, key.scopeId] };
    const later = keys.slice(index + 1);
    if (later.length === 0) {
      return own;
    }
    const shadow = later.map(() => "(s.scope_kind = ? and s.scope_id = ?)").join(" or ");
    return {
      text: `${own.text} and not exists (select 1 from ${TABLE} s where s.tenant = r.tenant and s.plugin = r.plugin and s.collection = r.collection and s.id = r.id and s.deleted_at is null and (${shadow}))`,
      params: [...own.params, ...later.flatMap((k) => [k.scopeKind, k.scopeId])],
    };
  });
  return allOf([anyOf(scopes), { text: "r.deleted_at is null", params: [] }]);
}
