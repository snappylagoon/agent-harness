/**
 * The column kinds and the table builder every entity file of the mikro adapter uses: the on-disk shapes of the schema
 * (`Types.ts`). An entity is only a description; the repositories never hold one.
 */

import { EntitySchema } from "@mikro-orm/core";

import { SessionConfigSchema, upgradeLegacySessionConfig } from "@agent-harness/sessions";
import { EpochMs, JsonText, validatedJson } from "./Types";

export type Options = Record<string, unknown>;

export const text = (field: string, options: Options = {}): Options => ({ type: "string", columnType: "text", fieldName: field, ...options });
export const nullableText = (field: string): Options => text(field, { nullable: true });
export const integer = (field: string, options: Options = {}): Options => ({ type: "integer", fieldName: field, ...options });
/** A `Date` stored as integer epoch milliseconds; nullable unless said otherwise. */
export const epoch = (field: string, options: Options = {}): Options => ({ type: EpochMs, fieldName: field, nullable: true, ...options });
/** Free-form JSON in a text column (`encodeJson`'s form). */
export const json = (field: string, options: Options = {}): Options => ({ type: JsonText, fieldName: field, ...options });
/** JSON in a text column, read back validated by `schema` (`sparse`: returned as stored). */
export const typedJson = (schema: Parameters<typeof validatedJson>[0], field: string, options: { readonly sparse?: boolean } & Options = {}): Options => {
  const { sparse, ...rest } = options;
  return { type: validatedJson(schema, sparse === undefined ? {} : { sparse }), fieldName: field, ...rest };
};
export const flag = (field: string): Options => ({ type: "boolean", fieldName: field });

/** A foreign key whose property holds the plain key (`mapToPk`), never the referenced entity. */
export const reference = (target: () => EntitySchema<any>, field: string, options: Options = {}): Options => ({
  kind: "m:1",
  entity: target,
  mapToPk: true,
  fieldName: field,
  type: "string",
  columnType: "text",
  deleteRule: "no action",
  updateRule: "no action",
  ...options,
});

/** The prefix of a property that exists only to make the database declare a constraint (`constraint`): it never reaches a record. */
export const CONSTRAINT_PREFIX = "fk_";

/**
 * A composite foreign key, declared by a relation property that shares columns with scalar properties already on the entity
 * (so it adds no column: only the `FOREIGN KEY` clause). Its name starts with `CONSTRAINT_PREFIX`; `plain` (Unit.ts) drops it from
 * every row read, so a record never has it, and nothing writes it (an insert or update carries the record's own fields).
 */
export const constraint = (
  target: () => EntitySchema<any>,
  columns: readonly string[],
  referenced: readonly string[],
  options: Options = {},
): Options => ({
  kind: "m:1",
  entity: target,
  mapToPk: true,
  fieldNames: [...columns],
  referencedColumnNames: [...referenced],
  nullable: true,
  deleteRule: "no action",
  updateRule: "no action",
  ...options,
});

export function table(name: string, tableName: string, properties: Record<string, Options>, extra: Options = {}): EntitySchema<any> {
  return new EntitySchema({ name, tableName, properties, ...extra } as never) as EntitySchema<any>;
}

/** What a table's entity is, for the check that every field of a record is a property of its entity. */
export type RecordEntity = { readonly entity: EntitySchema<any>; readonly fields: readonly string[] };

/** `SettingsLayer`'s fields, as fresh properties for the type's settings table. */
export const layer = (): Record<string, Options> => ({
  config: json("config", { type: validatedJson(SessionConfigSchema, { sparse: true, upgrade: upgradeLegacySessionConfig }) }),
  createdAt: epoch("created_at"),
  createdBy: nullableText("created_by"),
});

/**
 * A unique index over only the rows where `where` holds (or over expressions): MikroORM has no structured spelling for the
 * expression, so the statement is given whole, in the one form both SQLite and PostgreSQL read, and it names the table's schema
 * when the tables live in one.
 */
export const partialUnique = (name: string, tableName: string, columns: string, where: string): Options => ({
  name,
  expression: (_columns: unknown, table: { readonly schema?: string }): string =>
    `create unique index "${name}" on ${table.schema === undefined || table.schema === "" ? "" : `"${table.schema}".`}"${tableName}" (${columns}) where ${where}`,
});

/**
 * A plain index whose columns are given as SQL (a column in descending order, which the property form cannot say), in the one
 * form both SQLite and PostgreSQL read; it names the table schema as `partialUnique` does.
 */
export const orderedIndex = (name: string, tableName: string, columns: string): Options => ({
  name,
  expression: (_columns: unknown, table: { readonly schema?: string }): string =>
    `create index "${name}" on ${table.schema === undefined || table.schema === "" ? "" : `"${table.schema}".`}"${tableName}" (${columns})`,
});

/**
 * A plain composite unique index over `properties` (entity property names), for `uniques`: one row per combination, on libSQL,
 * SQLite and PostgreSQL. A conflicting insert can be told to do nothing with `onConflict(properties).ignore()`.
 */
export const uniqueIndex = (name: string, properties: readonly string[]): Options => ({ name, properties: [...properties] });
