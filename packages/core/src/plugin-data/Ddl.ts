/**
 * The DDL of the table tier (docs/PLUGIN_DATA.md): pure functions from a validated manifest to a list of SQL statements, per
 * dialect. No I/O: the storage repository runs the statements in one transaction.
 *
 * One table per collection, `plg_<plugin>__<collection>`, with the fixed columns `tenant, scope_kind, scope_id, id, version,
 * created_at, updated_at, deleted_at` (primary key `tenant, scope_kind, scope_id, id`: scope is data) and one column per field.
 * `vector` and `file` fields are no columns (they live in `plugin_vectors` and `plugin_files`). Schema changes are add-only: a
 * new field is `ADD COLUMN`; a removed or renamed field needs an explicit migration op, else the plan is refused.
 */

import { z } from "zod";

import { checkTableName } from "./NameRules";
import { PluginDataFieldType } from "./Names";
import type { PluginCollectionManifest } from "./Manifest";

export const DdlDialect = { Sqlite: "sqlite", Postgres: "postgres" } as const;
export type DdlDialect = (typeof DdlDialect)[keyof typeof DdlDialect];

/** The migration operations a plugin may name; the verbs are the wire spelling. */
export const PluginMigrationOpKind = { AddField: "add_field", DropField: "drop_field", RenameField: "rename_field", AddIndex: "add_index" } as const;
export type PluginMigrationOpKind = (typeof PluginMigrationOpKind)[keyof typeof PluginMigrationOpKind];

export const PluginMigrationOpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal(PluginMigrationOpKind.AddField), field: z.string().min(1) }),
  z.object({ op: z.literal(PluginMigrationOpKind.DropField), field: z.string().min(1) }),
  z.object({ op: z.literal(PluginMigrationOpKind.RenameField), from: z.string().min(1), to: z.string().min(1) }),
  z.object({ op: z.literal(PluginMigrationOpKind.AddIndex), field: z.string().min(1) }),
]);
export type PluginMigrationOp = z.infer<typeof PluginMigrationOpSchema>;

/** `up` runs when the stored schema version is below `version`. */
export const PluginMigrationStepSchema = z.object({ version: z.number().int().positive(), up: z.array(PluginMigrationOpSchema).min(1) });
export type PluginMigrationStep = z.infer<typeof PluginMigrationStepSchema>;

/** A field name is a column name: lowercase words with underscores. */
export const PLUGIN_FIELD_NAME = /^[a-z][a-z0-9_]*$/;
const MAX_IDENTIFIER_BYTES = 63;

/** The columns every table has; a field may not use one of these names. */
export const PLUGIN_TABLE_FIXED_COLUMNS: readonly string[] = ["tenant", "scope_kind", "scope_id", "id", "version", "created_at", "updated_at", "deleted_at"];
export const PLUGIN_TABLE_HIDDEN_COLUMNS: readonly string[] = ["embedded_at", "embedded_model", "embedded_hash"];
const RESERVED: ReadonlySet<string> = new Set([...PLUGIN_TABLE_FIXED_COLUMNS, ...PLUGIN_TABLE_HIDDEN_COLUMNS, "data"]);

export type PluginTablePlan = { readonly ok: true; readonly table: string; readonly statements: readonly string[] } | { readonly ok: false; readonly message: string };

export type PluginTablePlanInput = {
  readonly dialect: DdlDialect;
  readonly plugin: string;
  readonly manifest: Pick<PluginCollectionManifest, "name" | "fields" | "vector">;
  /** The columns the table has now (all of them), or null when the table does not exist. */
  readonly existing: readonly string[] | null;
  /** The migration steps to run, in order (the caller keeps those above the stored version up to the new one). */
  readonly migrations?: readonly PluginMigrationStep[];
};

/** Quotes an identifier (both dialects use double quotes); the text was validated before, a quote inside is refused. */
export function quoteIdentifier(name: string): string {
  if (name.includes('"') || name === "") {
    throw new Error(`invalid identifier ${JSON.stringify(name)}`);
  }
  return `"${name}"`;
}

/** The column type of a field type; `null` for a field that is no column. */
export function columnType(dialect: DdlDialect, type: PluginDataFieldType): string | null {
  const pg = dialect === DdlDialect.Postgres;
  switch (type) {
    case PluginDataFieldType.Text:
      return "text";
    case PluginDataFieldType.Int:
      return pg ? "bigint" : "integer";
    case PluginDataFieldType.Real:
      return pg ? "double precision" : "real";
    case PluginDataFieldType.Bool:
      return pg ? "boolean" : "integer";
    case PluginDataFieldType.Json:
      return pg ? "jsonb" : "text";
    case PluginDataFieldType.Time:
      return pg ? "timestamptz" : "text";
    default:
      return null;
  }
}

type Wanted = { readonly name: string; readonly type: string; readonly index: boolean; readonly unique: boolean };

function fnv(text: string): string {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(text)) {
    hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** An index name within 63 bytes: a prefix, a hash of table and field, and a readable cut of both. */
export function indexName(kind: "ix" | "ux", table: string, field: string): string {
  return `${kind}_${fnv(`${table}.${field}`)}_${`${table}_${field}`.slice(0, 50)}`;
}

function checkField(name: string): string | null {
  if (!PLUGIN_FIELD_NAME.test(name) || new TextEncoder().encode(name).length > MAX_IDENTIFIER_BYTES) {
    return `the field name ${JSON.stringify(name)} is not a column name (lowercase letters, digits and underscores, starting with a letter)`;
  }
  return RESERVED.has(name) ? `the field name ${JSON.stringify(name)} is reserved` : null;
}

function fixedColumns(dialect: DdlDialect, vector: boolean): string[] {
  const big = dialect === DdlDialect.Postgres ? "bigint" : "integer";
  const columns = [
    '"tenant" text not null',
    '"scope_kind" text not null',
    '"scope_id" text not null',
    '"id" text not null',
    `"version" ${big} not null`,
    `"created_at" ${big} not null`,
    `"updated_at" ${big} not null`,
    `"deleted_at" ${big}`,
  ];
  if (vector) {
    columns.push(`"embedded_at" ${big}`, '"embedded_model" text', '"embedded_hash" text');
  }
  return columns;
}

const indexStatements = (table: string, w: Wanted): string[] => {
  const out: string[] = [];
  if (w.index) {
    out.push(`create index if not exists ${quoteIdentifier(indexName("ix", table, w.name))} on ${quoteIdentifier(table)} ("tenant", "scope_kind", "scope_id", ${quoteIdentifier(w.name)}) where "deleted_at" is null`);
  }
  if (w.unique) {
    out.push(`create unique index if not exists ${quoteIdentifier(indexName("ux", table, w.name))} on ${quoteIdentifier(table)} ("tenant", "scope_kind", "scope_id", ${quoteIdentifier(w.name)}) where "deleted_at" is null`);
  }
  return out;
};

const dropIndexes = (table: string, field: string): string[] => [
  `drop index if exists ${quoteIdentifier(indexName("ix", table, field))}`,
  `drop index if exists ${quoteIdentifier(indexName("ux", table, field))}`,
];

/**
 * The statements that make the table match the manifest: create it, or add what is new. A field that left the manifest is refused
 * unless a `drop_field` op names it; a rename is a `rename_field` op. Never silent: a plan that would lose data is `ok: false`.
 */
export function planTable(input: PluginTablePlanInput): PluginTablePlan {
  const { dialect, plugin, manifest, existing } = input;
  const named = checkTableName(plugin, manifest.name);
  if (!named.ok) {
    return { ok: false, message: named.message };
  }
  const table = named.table;
  const wanted = new Map<string, Wanted>();
  for (const [name, spec] of Object.entries(manifest.fields ?? {})) {
    const bad = checkField(name);
    if (bad !== null) {
      return { ok: false, message: bad };
    }
    const type = columnType(dialect, spec.type);
    if (type !== null) {
      wanted.set(name, { name, type, index: spec.index === true, unique: spec.unique === true });
    }
  }
  const hasVector = manifest.vector !== undefined;
  const t = quoteIdentifier(table);
  if (existing === null) {
    const columns = [...fixedColumns(dialect, hasVector), ...[...wanted.values()].map((w) => `${quoteIdentifier(w.name)} ${w.type}`)];
    const create = `create table if not exists ${t} (${columns.join(", ")}, primary key ("tenant", "scope_kind", "scope_id", "id"))`;
    return { ok: true, table, statements: [create, ...[...wanted.values()].flatMap((w) => indexStatements(table, w))] };
  }
  const statements: string[] = [];
  const have = new Set(existing.filter((c) => !RESERVED.has(c)));
  for (const step of [...(input.migrations ?? [])].sort((a, b) => a.version - b.version)) {
    for (const op of step.up) {
      switch (op.op) {
        case PluginMigrationOpKind.DropField:
          if (!have.has(op.field)) {
            return { ok: false, message: `migration ${step.version}: no column ${JSON.stringify(op.field)} to drop` };
          }
          statements.push(...dropIndexes(table, op.field), `alter table ${t} drop column ${quoteIdentifier(op.field)}`);
          have.delete(op.field);
          break;
        case PluginMigrationOpKind.RenameField: {
          const bad = checkField(op.to);
          if (bad !== null) {
            return { ok: false, message: bad };
          }
          if (!have.has(op.from) || have.has(op.to)) {
            return { ok: false, message: `migration ${step.version}: cannot rename ${JSON.stringify(op.from)} to ${JSON.stringify(op.to)}` };
          }
          statements.push(...dropIndexes(table, op.from), `alter table ${t} rename column ${quoteIdentifier(op.from)} to ${quoteIdentifier(op.to)}`);
          have.delete(op.from);
          have.add(op.to);
          break;
        }
        default:
          // add_field and add_index name a field of the manifest: the diff below adds the column and the index
          if (!wanted.has(op.field)) {
            return { ok: false, message: `migration ${step.version}: ${op.op} names ${JSON.stringify(op.field)}, which is not a field of the manifest` };
          }
      }
    }
  }
  for (const name of have) {
    if (!wanted.has(name)) {
      return { ok: false, message: `the field ${JSON.stringify(name)} was removed: add a drop_field migration (a schema is add-only without one)` };
    }
  }
  for (const w of wanted.values()) {
    if (!have.has(w.name)) {
      statements.push(`alter table ${t} add column ${quoteIdentifier(w.name)} ${w.type}`);
    }
  }
  if (hasVector) {
    const big = dialect === DdlDialect.Postgres ? "bigint" : "integer";
    const hidden: Record<string, string> = { embedded_at: big, embedded_model: "text", embedded_hash: "text" };
    for (const [name, type] of Object.entries(hidden)) {
      if (!existing.includes(name)) {
        statements.push(`alter table ${t} add column ${quoteIdentifier(name)} ${type}`);
      }
    }
  }
  for (const w of wanted.values()) {
    statements.push(...indexStatements(table, w));
  }
  return { ok: true, table, statements };
}

/** The statement that drops the table: used only by an explicit purge. */
export function dropTableStatement(table: string): string {
  return `drop table if exists ${quoteIdentifier(table)}`;
}
