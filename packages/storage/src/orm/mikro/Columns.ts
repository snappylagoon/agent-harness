
import { EntitySchema } from "@mikro-orm/core";

import { SessionConfigSchema, upgradeLegacySessionConfig } from "@agent-harness/sessions";
import { EpochMs, JsonText, validatedJson } from "./Types";

export type Options = Record<string, unknown>;

export const text = (field: string, options: Options = {}): Options => ({ type: "string", columnType: "text", fieldName: field, ...options });
export const nullableText = (field: string): Options => text(field, { nullable: true });
export const integer = (field: string, options: Options = {}): Options => ({ type: "integer", fieldName: field, ...options });
export const epoch = (field: string, options: Options = {}): Options => ({ type: EpochMs, fieldName: field, nullable: true, ...options });
export const json = (field: string, options: Options = {}): Options => ({ type: JsonText, fieldName: field, ...options });
export const typedJson = (schema: Parameters<typeof validatedJson>[0], field: string, options: { readonly sparse?: boolean; readonly cached?: boolean } & Options = {}): Options => {
  const { sparse, cached, ...rest } = options;
  return { type: validatedJson(schema, { ...(sparse === undefined ? {} : { sparse }), ...(cached === undefined ? {} : { cached }) }), fieldName: field, ...rest };
};
export const flag = (field: string): Options => ({ type: "boolean", fieldName: field });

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

export const CONSTRAINT_PREFIX = "fk_";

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

export type RecordEntity = { readonly entity: EntitySchema<any>; readonly fields: readonly string[] };

export const layer = (): Record<string, Options> => ({
  config: json("config", { type: validatedJson(SessionConfigSchema, { sparse: true, upgrade: upgradeLegacySessionConfig }) }),
  createdAt: epoch("created_at"),
  createdBy: nullableText("created_by"),
});

export const partialUnique = (name: string, tableName: string, columns: string, where: string): Options => ({
  name,
  expression: (_columns: unknown, table: { readonly schema?: string }): string =>
    `create unique index "${name}" on ${table.schema === undefined || table.schema === "" ? "" : `"${table.schema}".`}"${tableName}" (${columns}) where ${where}`,
});

export const orderedIndex = (name: string, tableName: string, columns: string): Options => ({
  name,
  expression: (_columns: unknown, table: { readonly schema?: string }): string =>
    `create index "${name}" on ${table.schema === undefined || table.schema === "" ? "" : `"${table.schema}".`}"${tableName}" (${columns})`,
});

export const uniqueIndex = (name: string, properties: readonly string[]): Options => ({ name, properties: [...properties] });
