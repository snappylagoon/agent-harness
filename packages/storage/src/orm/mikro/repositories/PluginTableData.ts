/**
 * `MikroPluginTableRepository`: the table tier of one collection (`plg_<plugin>__<collection>`, docs/PLUGIN_DATA.md) through
 * parameterised raw SQL. The DDL comes from `planTable` (core) and runs in the unit's transaction. A write goes through
 * `MikroPluginDataRepository.writeRecord`, the ONE writer of a record's change event: this class only says how to change its own row.
 */

import {
  AiErrorCode,
  DdlDialect,
  PluginChangeOp,
  PluginDataFieldType,
  columnType,
  decodePluginCursor,
  dropTableStatement,
  encodePluginCursor,
  planTable,
  quoteIdentifier,
} from "@agent-harness/core";
import type { PluginDataFilter, PluginDataScalar, PluginMigrationStep } from "@agent-harness/core";
import { SessionConflict } from "@agent-harness/sessions/Errors";
import type { PluginRecord } from "@agent-harness/sessions";
import type {
  IPluginTableRepository,
  PluginDataCollectionKey,
  PluginDataKey,
  PluginDataPage,
  PluginDataQuery,
  PluginTableSpec,
  PluginWriteMeta,
} from "@agent-harness/sessions/repositories/PluginData";
import { decodeJson } from "../../../Json";
import type { MikroUnit } from "../Unit";
import type { MikroPluginDataRepository } from "./PluginData";
import { compileAfter, compileFilter, compileOrder } from "./PluginDataFilter";
import { allOf, anyOf, select } from "./Support";
import type { Sql } from "./Support";

type RawRow = Record<string, unknown>;

const BUILTIN = new Set(["id", "version", "created_at", "updated_at"]);
const date = (v: unknown): Date | null => (v === null || v === undefined ? null : new Date(Number(v)));
const text = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

export class MikroPluginTableRepository implements IPluginTableRepository {
  private readonly table: string;
  private readonly t: string;
  private readonly pg: boolean;
  /** The columns of the fields, by name, with their field type. */
  private readonly columns: ReadonlyMap<string, PluginDataFieldType>;

  constructor(
    private readonly unit: MikroUnit,
    private readonly ledger: MikroPluginDataRepository,
    private readonly spec: PluginTableSpec,
  ) {
    this.pg = unit.dialect === "postgres";
    const dialect = this.pg ? DdlDialect.Postgres : DdlDialect.Sqlite;
    const plan = planTable({ dialect, plugin: spec.plugin, manifest: spec.manifest, existing: null });
    if (!plan.ok) {
      throw new SessionConflict(AiErrorCode.InvalidInput, plan.message, { plugin: spec.plugin, collection: spec.manifest.name });
    }
    this.table = plan.table;
    this.t = quoteIdentifier(plan.table);
    this.columns = new Map(
      Object.entries(spec.manifest.fields ?? {})
        .filter(([, f]) => columnType(dialect, f.type) !== null)
        .map(([name, f]) => [name, f.type] as const),
    );
  }

  private get dialect(): DdlDialect {
    return this.pg ? DdlDialect.Postgres : DdlDialect.Sqlite;
  }

  async migrate(migrations: readonly PluginMigrationStep[]): Promise<void> {
    if (this.pg) {
      await select(this.unit, "select pg_advisory_xact_lock(hashtext(?))", [this.table]);
    }
    const found = this.pg
      ? await select<{ name: string }>(this.unit, "select column_name as name from information_schema.columns where table_name = ? and table_schema = current_schema()", [this.table])
      : await select<{ name: string }>(this.unit, "select name from pragma_table_info(?)", [this.table]);
    const plan = planTable({
      dialect: this.dialect,
      plugin: this.spec.plugin,
      manifest: this.spec.manifest,
      existing: found.length === 0 ? null : found.map((row) => String(row.name)),
      migrations,
    });
    if (!plan.ok) {
      throw new SessionConflict(AiErrorCode.InvalidInput, plan.message, { plugin: this.spec.plugin, collection: this.spec.manifest.name });
    }
    for (const statement of plan.statements) {
      await this.execute(statement, []);
    }
  }

  async dropTable(): Promise<void> {
    await this.execute(dropTableStatement(this.table), []);
  }

  private async execute(statement: string, params: readonly unknown[]): Promise<number> {
    return await this.unit.use(async (em) => {
      const result = (await em.execute(statement, [...params] as never, "run")) as { affectedRows?: number; rowCount?: number } | undefined;
      return Number(result?.affectedRows ?? result?.rowCount ?? 0);
    });
  }

  /** The column expression of a field in a filter or an order (`r` is the table alias); undefined for the built-ins. */
  private readonly resolve = (field: string): string | undefined => (this.columns.has(field) ? `r.${quoteIdentifier(field)}` : undefined);

  private cell(name: string, value: unknown): unknown {
    if (value === undefined || value === null) {
      return null;
    }
    switch (this.columns.get(name)) {
      case PluginDataFieldType.Bool:
        return this.pg ? Boolean(value) : value ? 1 : 0;
      case PluginDataFieldType.Json:
        return JSON.stringify(value);
      case PluginDataFieldType.Time:
        return value instanceof Date ? value.toISOString() : String(value);
      default:
        return value;
    }
  }

  private marker(name: string): string {
    return this.pg && this.columns.get(name) === PluginDataFieldType.Json ? "?::jsonb" : "?";
  }

  /** The field columns and values of a record's data, in column order; an undeclared key raises `invalid_input`. */
  private cells(data: Record<string, unknown>): { names: string[]; values: unknown[] } {
    for (const key of Object.keys(data)) {
      if (!this.columns.has(key)) {
        throw new SessionConflict(AiErrorCode.InvalidInput, `the field ${JSON.stringify(key)} is not a column of the table tier`, { field: key });
      }
    }
    const names = [...this.columns.keys()];
    return { names, values: names.map((name) => this.cell(name, data[name])) };
  }

  private recordOf(row: RawRow): PluginRecord {
    const data: Record<string, unknown> = {};
    for (const [name, type] of this.columns) {
      const value = row[name];
      if (value === null || value === undefined) {
        continue;
      }
      switch (type) {
        case PluginDataFieldType.Bool:
          data[name] = value === true || Number(value) === 1;
          break;
        case PluginDataFieldType.Int:
        case PluginDataFieldType.Real:
          data[name] = Number(value);
          break;
        case PluginDataFieldType.Json:
          data[name] = typeof value === "string" ? decodeJson(value) : value;
          break;
        case PluginDataFieldType.Time:
          data[name] = value instanceof Date ? value.toISOString() : String(value);
          break;
        default:
          data[name] = value;
      }
    }
    return {
      tenant: String(row["tenant"]),
      plugin: this.spec.plugin,
      collection: this.spec.manifest.name,
      scopeKind: String(row["scope_kind"]),
      scopeId: String(row["scope_id"]),
      id: String(row["id"]),
      version: Number(row["version"]),
      data,
      createdAt: date(row["created_at"]),
      updatedAt: date(row["updated_at"]),
      deletedAt: date(row["deleted_at"]),
      embeddedAt: date(row["embedded_at"]),
      embeddedModel: text(row["embedded_model"]),
      embeddedHash: text(row["embedded_hash"]),
    };
  }

  private own(key: PluginDataKey): void {
    if (key.plugin !== this.spec.plugin || key.collection !== this.spec.manifest.name) {
      throw new SessionConflict(AiErrorCode.InvalidInput, "the key names another collection than the table", {});
    }
  }

  private async read(key: PluginDataKey, id: string, live: boolean): Promise<PluginRecord | null> {
    this.own(key);
    const rows = await select<RawRow>(
      this.unit,
      `select r.* from ${this.t} r where r.tenant = ? and r.scope_kind = ? and r.scope_id = ? and r.id = ?${live ? " and r.deleted_at is null" : ""}`,
      [key.tenant, key.scopeKind, key.scopeId, id],
    );
    return rows[0] === undefined ? null : this.recordOf(rows[0]);
  }

  private async insertRow(row: PluginRecord, ignoreConflict: boolean): Promise<number> {
    const { names, values } = this.cells(row.data);
    const fixed = ["tenant", "scope_kind", "scope_id", "id", "version", "created_at", "updated_at", "deleted_at"];
    const fixedValues = [row.tenant, row.scopeKind, row.scopeId, row.id, row.version, row.createdAt?.getTime() ?? null, row.updatedAt?.getTime() ?? null, row.deletedAt?.getTime() ?? null];
    const columns = [...fixed, ...names].map(quoteIdentifier).join(", ");
    const markers = [...fixed.map(() => "?"), ...names.map((n) => this.marker(n))].join(", ");
    const conflict = ignoreConflict ? ' on conflict ("tenant", "scope_kind", "scope_id", "id") do nothing' : "";
    return await this.execute(`insert into ${this.t} (${columns}) values (${markers})${conflict}`, [...fixedValues, ...values]);
  }

  /** Changes the row if its version is still `from` (and it is live or soft-deleted as asked); the number of rows changed. */
  private async race(key: PluginDataKey, id: string, from: number, next: PluginRecord, deleted: "live" | "gone" | "any"): Promise<number> {
    const { names, values } = this.cells(next.data);
    const sets = [...names.map((n) => `${quoteIdentifier(n)} = ${this.marker(n)}`), '"version" = ?', '"updated_at" = ?', '"deleted_at" = ?'];
    const guard = deleted === "live" ? " and deleted_at is null" : deleted === "gone" ? " and deleted_at is not null" : "";
    return await this.execute(
      `update ${this.t} set ${sets.join(", ")} where tenant = ? and scope_kind = ? and scope_id = ? and id = ? and version = ?${guard}`,
      [...values, next.version, next.updatedAt?.getTime() ?? null, next.deletedAt?.getTime() ?? null, key.tenant, key.scopeKind, key.scopeId, id, from],
    );
  }

  private fresh(key: PluginDataKey, id: string, data: Record<string, unknown>, now: Date): PluginRecord {
    return { ...key, id, version: 1, data, createdAt: now, updatedAt: now, deletedAt: null, embeddedAt: null, embeddedModel: null, embeddedHash: null };
  }

  async create(key: PluginDataKey, id: string, data: Record<string, unknown>, meta: PluginWriteMeta = {}): Promise<PluginRecord | null> {
    const now = this.unit.now();
    const stored = await this.read(key, id, false);
    if (stored === null) {
      const row = this.fresh(key, id, data, now);
      this.cells(data);
      await this.ledger.writeRecord(PluginChangeOp.Create, null, row, meta, async () => (await this.insertRow(row, false)) > 0);
      return row;
    }
    if (stored.deletedAt === null) {
      return null;
    }
    const revived: PluginRecord = { ...stored, data, version: stored.version + 1, updatedAt: now, deletedAt: null };
    const won = await this.ledger.writeRecord(PluginChangeOp.Create, null, revived, meta, async () => (await this.race(key, id, stored.version, revived, "gone")) > 0);
    return won ? revived : null;
  }

  async get(key: PluginDataKey, id: string): Promise<PluginRecord | null> {
    return await this.read(key, id, true);
  }

  async list(key: PluginDataKey, options: { readonly limit: number; readonly afterId?: string }): Promise<readonly PluginRecord[]> {
    this.own(key);
    const after = options.afterId === undefined ? "" : " and r.id > ?";
    const found = await select<RawRow>(
      this.unit,
      `select r.* from ${this.t} r where r.tenant = ? and r.scope_kind = ? and r.scope_id = ? and r.deleted_at is null${after} order by r.id asc limit ${Math.max(1, Math.floor(options.limit))}`,
      [key.tenant, key.scopeKind, key.scopeId, ...(options.afterId === undefined ? [] : [options.afterId])],
    );
    return found.map((row) => this.recordOf(row));
  }

  async update(key: PluginDataKey, id: string, data: Record<string, unknown>, expectedVersion: number, meta: PluginWriteMeta = {}): Promise<PluginRecord | null> {
    const stored = await this.get(key, id);
    if (stored === null || stored.version !== expectedVersion) {
      return null;
    }
    const next: PluginRecord = { ...stored, data, version: expectedVersion + 1, updatedAt: this.unit.now() };
    this.cells(data);
    const won = await this.ledger.writeRecord(PluginChangeOp.Update, stored, next, meta, async () => (await this.race(key, id, expectedVersion, next, "live")) > 0);
    return won ? next : null;
  }

  async delete(key: PluginDataKey, id: string, meta: PluginWriteMeta = {}): Promise<boolean> {
    const stored = await this.get(key, id);
    if (stored === null) {
      return false;
    }
    const now = this.unit.now();
    const gone: PluginRecord = { ...stored, version: stored.version + 1, updatedAt: now, deletedAt: now };
    return await this.ledger.writeRecord(PluginChangeOp.Delete, stored, gone, meta, async () => (await this.race(key, id, stored.version, gone, "live")) > 0);
  }

  async upsert(key: PluginDataKey, id: string, data: Record<string, unknown>, meta: PluginWriteMeta = {}): Promise<PluginRecord | null> {
    const now = this.unit.now();
    const fresh = this.fresh(key, id, data, now);
    this.cells(data);
    let inserted = false;
    await this.ledger.writeRecord(PluginChangeOp.Create, null, fresh, meta, async () => {
      inserted = (await this.insertRow(fresh, true)) === 1;
      return inserted;
    });
    if (inserted) {
      return fresh;
    }
    const stored = await this.read(key, id, false);
    if (stored === null) {
      return null;
    }
    const next: PluginRecord = { ...stored, data, version: stored.version + 1, updatedAt: now, deletedAt: null };
    const live = stored.deletedAt === null;
    const won = await this.ledger.writeRecord(live ? PluginChangeOp.Update : PluginChangeOp.Create, live ? stored : null, next, meta, async () => (await this.race(key, id, stored.version, next, "any")) > 0);
    return won ? next : null;
  }

  async query(keys: readonly PluginDataKey[], options: PluginDataQuery): Promise<PluginDataPage> {
    keys.forEach((key) => this.own(key));
    const order = options.order ?? [];
    const limit = Math.max(1, Math.floor(options.limit));
    const parts: Sql[] = [this.visible(keys)];
    if (options.filter !== undefined) {
      parts.push(compileFilter(this.unit.dialect, options.filter, this.resolve));
    }
    if (options.after !== undefined) {
      const cursor = decodePluginCursor(options.after);
      if (cursor === null || cursor.values.length !== order.length) {
        throw new SessionConflict(AiErrorCode.InvalidInput, "the cursor does not belong to this query", {});
      }
      parts.push(compileAfter(this.unit.dialect, order, cursor.values, cursor.id, this.resolve));
    }
    const where = allOf(parts);
    const ordered = compileOrder(this.unit.dialect, order, this.resolve);
    const found = await select<RawRow>(this.unit, `select r.* from ${this.t} r where ${where.text} order by ${ordered.text} limit ${limit + 1}`, [...where.params, ...ordered.params]);
    const rows = found.slice(0, limit).map((row) => this.recordOf(row));
    const last = rows[rows.length - 1];
    const next = found.length > limit && last !== undefined ? encodePluginCursor({ values: order.map((entry) => this.sortValue(last, entry.field)), id: last.id }) : null;
    return { rows, nextCursor: next };
  }

  async count(keys: readonly PluginDataKey[], filter?: PluginDataFilter): Promise<number> {
    keys.forEach((key) => this.own(key));
    const where = allOf([this.visible(keys), filter === undefined ? undefined : compileFilter(this.unit.dialect, filter, this.resolve)]);
    const found = await select<{ n: number | string }>(this.unit, `select count(*) as n from ${this.t} r where ${where.text}`, where.params);
    return Number(found[0]?.n ?? 0);
  }

  async usage(key: PluginDataCollectionKey): Promise<{ readonly rows: number; readonly bytes: number }> {
    const size = ["id", ...this.columns.keys()].map((name) => `coalesce(length(cast(${quoteIdentifier(name)} as text)), 0)`).join(" + ");
    const found = await select<{ n: number | string; bytes: number | string | null }>(
      this.unit,
      `select count(*) as n, coalesce(sum(${size}), 0) as bytes from ${this.t} where tenant = ? and deleted_at is null`,
      [key.tenant],
    );
    return { rows: Number(found[0]?.n ?? 0), bytes: Number(found[0]?.bytes ?? 0) };
  }

  async adopt(records: readonly PluginRecord[]): Promise<number> {
    for (const record of records) {
      await this.insertRow(record, false);
    }
    return records.length;
  }

  async purge(key: PluginDataCollectionKey): Promise<number> {
    return await this.execute(`delete from ${this.t} where tenant = ?`, [key.tenant]);
  }

  private sortValue(row: PluginRecord, field: string): PluginDataScalar | null {
    const value: unknown = BUILTIN.has(field)
      ? field === "id"
        ? row.id
        : field === "version"
          ? row.version
          : field === "created_at"
            ? row.createdAt?.getTime()
            : row.updatedAt?.getTime()
      : row.data[field];
    return typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? value : null;
  }

  /** The live rows of the given scopes; an id live in a later scope hides the rows of the earlier ones. */
  private visible(keys: readonly PluginDataKey[]): Sql {
    const scopes = keys.map((key, index) => {
      const own: Sql = { text: "r.tenant = ? and r.scope_kind = ? and r.scope_id = ?", params: [key.tenant, key.scopeKind, key.scopeId] };
      const later = keys.slice(index + 1);
      if (later.length === 0) {
        return own;
      }
      const shadow = later.map(() => "(s.scope_kind = ? and s.scope_id = ?)").join(" or ");
      return {
        text: `${own.text} and not exists (select 1 from ${this.t} s where s.tenant = r.tenant and s.id = r.id and s.deleted_at is null and (${shadow}))`,
        params: [...own.params, ...later.flatMap((k) => [k.scopeKind, k.scopeId])],
      };
    });
    return allOf([anyOf(scopes), { text: "r.deleted_at is null", params: [] }]);
  }
}
