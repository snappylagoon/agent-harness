/** `MikroPluginDataRepository`: `IPluginDataRepository` over MikroORM. Every record statement carries the whole key. `writeRecord` is the ONE writer of a record and its change event (tests/guards/PluginWritePath.test.ts). */

import { AiErrorCode, PLUGIN_EVENT_REDACTED, PLUGIN_EVENT_RETENTION, PluginChangeOp, decodePluginCursor, encodePluginCursor, newId } from "@agent-harness/core";
import type { PluginDataFilter, PluginDataScalar } from "@agent-harness/core";
import { SessionConflict } from "@agent-harness/sessions/Errors";
import type { PluginCollectionRecord, PluginEventRecord, PluginFileRecord, PluginMigrationRecord, PluginRecord } from "@agent-harness/sessions";
import { pluginDataEventType } from "@agent-harness/event-bus";
import type { EventTypeName } from "@agent-harness/event-bus";
import type { IPluginDataRepository, PluginDataCollectionKey, PluginDataKey, PluginDataPage, PluginDataQuery, PluginWriteMeta } from "@agent-harness/sessions/repositories/PluginData";
import { PluginCollectionEntity, PluginEventEntity, PluginFileEntity, PluginMigrationEntity, PluginRecordEntity } from "../Entities";
import type { MikroUnit } from "../Unit";
import { decodeJson } from "../../../Json";
import { compileAfter, compileFilter, compileOrder } from "./PluginDataFilter";
import { emitEvent } from "./Emit";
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

  async create(key: PluginDataKey, id: string, data: Record<string, unknown>, meta: PluginWriteMeta = {}): Promise<PluginRecord | null> {
    const now = this.unit.now();
    const stored = await this.unit.one<PluginRecord>(PluginRecordEntity, { ...key, id });
    if (stored === null) {
      const row: PluginRecord = { ...key, id, version: 1, data, createdAt: now, updatedAt: now, deletedAt: null, embeddedAt: null, embeddedModel: null, embeddedHash: null };
      await this.writeRecord(PluginChangeOp.Create, null, row, meta, async () => {
        await this.unit.insert(PluginRecordEntity, row);
        return true;
      });
      return row;
    }
    if (stored.deletedAt === null) {
      return null;
    }
    const revived: PluginRecord = { ...stored, data, version: stored.version + 1, updatedAt: now, deletedAt: null };
    const won = await this.writeRecord(PluginChangeOp.Create, null, revived, meta, async () => {
      const where = { ...key, id, version: stored.version, deletedAt: { $ne: null } };
      return (await this.unit.race(PluginRecordEntity, where, { data, version: revived.version, updatedAt: now, deletedAt: null })) > 0;
    });
    return won ? revived : null;
  }

  async putFile(record: PluginFileRecord): Promise<PluginFileRecord> {
    const where = { ...fileWhere(record, record.recordId), field: record.field, sha256: record.sha256 };
    const stored = await this.unit.one<PluginFileRecord>(PluginFileEntity, where);
    if (stored !== null) {
      return stored;
    }
    const row = { ...record, createdAt: record.createdAt ?? this.unit.now() };
    await this.unit.insert(PluginFileEntity, row);
    return row;
  }

  async listFiles(key: PluginDataKey, recordId: string, field?: string): Promise<readonly PluginFileRecord[]> {
    const where = field === undefined ? fileWhere(key, recordId) : { ...fileWhere(key, recordId), field };
    return await this.unit.rows<PluginFileRecord>(PluginFileEntity, where, { orderBy: { createdAt: "asc", sha256: "asc" } });
  }

  async deleteFile(key: PluginDataKey, recordId: string, field: string, sha256: string): Promise<boolean> {
    return (await this.unit.delete(PluginFileEntity, { ...fileWhere(key, recordId), field, sha256 })) > 0;
  }

  async deleteFilesOfRecord(key: PluginDataKey, recordId: string): Promise<number> {
    return await this.unit.delete(PluginFileEntity, fileWhere(key, recordId));
  }

  async fileUsage(key: PluginDataCollectionKey): Promise<{ readonly files: number; readonly bytes: number }> {
    const found = await select<{ n: number | string; bytes: number | string | null }>(
      this.unit,
      `select count(*) as n, coalesce(sum(b), 0) as bytes from (select max(bytes) as b from ${FILES} where tenant = ? and plugin = ? and collection = ? group by sha256) h`,
      [key.tenant, key.plugin, key.collection],
    );
    return { files: Number(found[0]?.n ?? 0), bytes: Number(found[0]?.bytes ?? 0) };
  }

  async referencedHashes(key: PluginDataCollectionKey): Promise<ReadonlySet<string>> {
    const found = await select<{ sha256: string }>(this.unit, `select distinct sha256 from ${FILES} where tenant = ? and plugin = ? and collection = ?`, [key.tenant, key.plugin, key.collection]);
    return new Set(found.map((row) => String(row.sha256)));
  }

  async purge(key: PluginDataCollectionKey): Promise<number> {
    await this.unit.delete(PluginFileEntity, { ...key });
    await this.unit.delete(PluginEventEntity, { ...key });
    return await this.unit.delete(PluginRecordEntity, { ...key });
  }

  async takeRecords(key: PluginDataCollectionKey): Promise<readonly PluginRecord[]> {
    const found = await select<RawRow>(this.unit, `select * from ${TABLE} where tenant = ? and plugin = ? and collection = ? and deleted_at is null order by scope_kind, scope_id, id`, [key.tenant, key.plugin, key.collection]);
    await this.unit.delete(PluginRecordEntity, { ...key });
    return found.map(recordOf);
  }

  async get(key: PluginDataKey, id: string): Promise<PluginRecord | null> {
    return await this.unit.one<PluginRecord>(PluginRecordEntity, { ...key, id, deletedAt: null });
  }

  async list(key: PluginDataKey, options: { readonly limit: number; readonly afterId?: string }): Promise<readonly PluginRecord[]> {
    const after = options.afterId === undefined ? {} : { id: { $gt: options.afterId } };
    return await this.unit.rows<PluginRecord>(PluginRecordEntity, { ...key, ...after, deletedAt: null }, { orderBy: { id: "asc" }, limit: options.limit });
  }

  async update(key: PluginDataKey, id: string, data: Record<string, unknown>, expectedVersion: number, meta: PluginWriteMeta = {}): Promise<PluginRecord | null> {
    const stored = await this.get(key, id);
    if (stored === null || stored.version !== expectedVersion) {
      return null;
    }
    const next: PluginRecord = { ...stored, data, version: expectedVersion + 1, updatedAt: this.unit.now() };
    const won = await this.writeRecord(PluginChangeOp.Update, stored, next, meta, async () => {
      const where = { ...key, id, version: expectedVersion, deletedAt: null };
      return (await this.unit.race(PluginRecordEntity, where, { data, version: next.version, updatedAt: next.updatedAt })) > 0;
    });
    return won ? next : null;
  }

  async delete(key: PluginDataKey, id: string, meta: PluginWriteMeta = {}): Promise<boolean> {
    const stored = await this.get(key, id);
    if (stored === null) {
      return false;
    }
    const now = this.unit.now();
    const gone: PluginRecord = { ...stored, version: stored.version + 1, updatedAt: now, deletedAt: now };
    return await this.writeRecord(PluginChangeOp.Delete, stored, gone, meta, async () => {
      const where = { ...key, id, version: stored.version, deletedAt: null };
      return (await this.unit.race(PluginRecordEntity, where, { version: gone.version, updatedAt: now, deletedAt: now })) > 0;
    });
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

  async upsert(key: PluginDataKey, id: string, data: Record<string, unknown>, meta: PluginWriteMeta = {}): Promise<PluginRecord | null> {
    const now = this.unit.now();
    const fresh: PluginRecord = { ...key, id, version: 1, data, createdAt: now, updatedAt: now, deletedAt: null, embeddedAt: null, embeddedModel: null, embeddedHash: null };
    let inserted = false;
    await this.writeRecord(PluginChangeOp.Create, null, fresh, meta, async () => {
      const result = await this.unit.use((em) => em.createQueryBuilder(PluginRecordEntity).insert(fresh as never).onConflict().ignore().execute("run"));
      inserted = result.affectedRows === 1;
      return inserted;
    });
    if (inserted) {
      return fresh;
    }
    const stored = await this.unit.one<PluginRecord>(PluginRecordEntity, { ...key, id });
    if (stored === null) {
      return null;
    }
    const next: PluginRecord = { ...stored, data, version: stored.version + 1, updatedAt: now, deletedAt: null };
    const live = stored.deletedAt === null;
    const won = await this.writeRecord(live ? PluginChangeOp.Update : PluginChangeOp.Create, live ? stored : null, next, meta, async () => {
      return (await this.unit.race(PluginRecordEntity, { ...key, id, version: stored.version }, { data, version: next.version, updatedAt: now, deletedAt: null })) > 0;
    });
    return won ? next : null;
  }

  async events(key: PluginDataCollectionKey, afterSeq: number, limit: number): Promise<readonly PluginEventRecord[]> {
    if (afterSeq > 0) {
      const first = await this.unit.rows<{ seq: number }>(PluginEventEntity, { ...key }, { orderBy: { seq: "asc" }, limit: 1 });
      if (first[0] !== undefined && afterSeq < Number(first[0].seq) - 1) {
        throw new SessionConflict(AiErrorCode.CursorExpired, `the events of '${key.plugin}/${key.collection}' before seq ${first[0].seq} were pruned`, { after_seq: afterSeq, first_seq: Number(first[0].seq) });
      }
    }
    return await this.unit.rows<PluginEventRecord>(PluginEventEntity, { ...key, seq: { $gt: afterSeq } }, { orderBy: { seq: "asc" }, limit: Math.max(1, Math.floor(limit)) });
  }

  async eventHead(key: PluginDataCollectionKey): Promise<number> {
    const top = await this.unit.rows<{ seq: number }>(PluginEventEntity, { ...key }, { orderBy: { seq: "desc" }, limit: 1 });
    return top[0] === undefined ? 0 : Number(top[0].seq);
  }

  async pruneEvents(now: Date): Promise<number> {
    let removed = await this.unit.delete(PluginEventEntity, { occurredAt: { $lt: new Date(now.getTime() - PLUGIN_EVENT_RETENTION.days * 86_400_000) } });
    const tenants = await select<{ tenant: string }>(this.unit, "select distinct tenant from plugin_events");
    for (const { tenant } of tenants) {
      // the oldest seq of the newest `rows`: everything below it goes
      const oldest = await select<{ seq: number | string }>(
        this.unit,
        "select seq from plugin_events where tenant = ? order by seq desc limit 1 offset ?",
        [tenant, PLUGIN_EVENT_RETENTION.rows - 1],
      );
      if (oldest[0] !== undefined) {
        removed += await this.unit.delete(PluginEventEntity, { tenant, seq: { $lt: Number(oldest[0].seq) } });
      }
    }
    return removed;
  }

  /**
   * THE write path of a record: `write` changes the row and says whether it won; a winner gets its change event in the same unit,
   * and the wake goes out after the commit (the transactional bus path). A loser writes nothing. On PostgreSQL the advisory lock
   * makes seq order equal commit order; on SQLite and libSQL the single writer transaction does.
   */
  async writeRecord(op: PluginChangeOp, before: PluginRecord | null, after: PluginRecord, meta: PluginWriteMeta, write: () => Promise<boolean>): Promise<boolean> {
    if (!(await write())) {
      return false;
    }
    const secrets = meta.secretFields ?? [];
    const was = op === PluginChangeOp.Create ? null : before === null ? null : redact(before.data, secrets);
    const now = op === PluginChangeOp.Delete ? null : redact(after.data, secrets);
    const tooBig = byteSize([was, now]) > (meta.maxPayloadBytes ?? PAYLOAD_CAP_BYTES);
    if (this.unit.dialect === "postgres") {
      await select(this.unit, `select pg_advisory_xact_lock(${PLUGIN_EVENTS_LOCK})`);
    }
    const row: Omit<PluginEventRecord, "seq"> = {
      id: newId(),
      tenant: after.tenant,
      plugin: after.plugin,
      collection: after.collection,
      recordId: after.id,
      op,
      before: tooBig ? null : was,
      after: tooBig ? null : now,
      changed: changedFields(op, before?.data ?? null, after.data),
      version: after.version,
      schemaVersion: meta.schemaVersion ?? 1,
      scopeKind: after.scopeKind,
      scopeId: after.scopeId,
      occurredAt: this.unit.now(),
      causedBy: meta.causedBy ?? null,
      correlationId: meta.correlationId ?? null,
      depth: meta.depth ?? 0,
    };
    // not `unit.insert`: the new seq is wanted back
    const seq = Number(await this.unit.use(async (em) => await em.insert(PluginEventEntity, row as never)));
    await emitEvent(this.unit, pluginDataEventType(row.plugin, row.collection, op) as EventTypeName, `${row.plugin}/${row.collection}`, {
      tenant: row.tenant,
      plugin: row.plugin,
      collection: row.collection,
      seq,
      scope_kind: row.scopeKind,
      scope_id: row.scopeId,
    });
    return true;
  }
}

/** One named constant for the PostgreSQL advisory lock that orders the plugin events. */
const PLUGIN_EVENTS_LOCK = 7_300_301;

/** A change event with a payload over this many bytes keeps its ids and `changed`, not the values. */
const PAYLOAD_CAP_BYTES = 64 * 1024;

const byteSize = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length;

/** The data with each secret top-level field replaced by the marker (a field that is absent stays absent). */
function redact(data: Record<string, unknown>, secrets: readonly string[]): Record<string, unknown> {
  const copy = { ...data };
  for (const name of secrets) {
    if (name in copy) {
      copy[name] = PLUGIN_EVENT_REDACTED;
    }
  }
  return copy;
}

/** The field names a write touched: all the fields of a create or delete, the ones that differ for an update (secret names included). */
function changedFields(op: PluginChangeOp, before: Record<string, unknown> | null, after: Record<string, unknown>): string[] {
  if (op === PluginChangeOp.Create) {
    return Object.keys(after).sort();
  }
  const from = before ?? {};
  if (op === PluginChangeOp.Delete) {
    return Object.keys(from).sort();
  }
  const names = new Set([...Object.keys(from), ...Object.keys(after)]);
  return [...names].filter((name) => JSON.stringify(from[name]) !== JSON.stringify(after[name])).sort();
}

const TABLE = "plugin_records";
const FILES = "plugin_files";

/** The key of a record's file rows. */
const fileWhere = (key: PluginDataKey, recordId: string) => ({
  tenant: key.tenant,
  plugin: key.plugin,
  collection: key.collection,
  scopeKind: key.scopeKind,
  scopeId: key.scopeId,
  recordId,
});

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
