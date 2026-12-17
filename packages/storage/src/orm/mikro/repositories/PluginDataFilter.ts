/**
 * The SQL of a plugin data filter and order (`core/src/plugin-data/Filter.ts`), per dialect. SQLite and libSQL read a field with
 * `json_extract(data, ?)`, PostgreSQL with `data::json ->> ?` (cast to the field's type); the field name is always a bound
 * parameter, never part of the text. The repository ANDs the result with the key, the scopes and `deleted_at is null`.
 */

import {
  PLUGIN_DATA_BUILTIN_FIELDS,
  PluginDataFieldType,
  PluginDataFilterOp,
  PluginDataOrderDirection,
} from "@agent-harness/core";
import type { PluginDataFilter, PluginDataFilterLeaf, PluginDataOrder, PluginDataScalar } from "@agent-harness/core";
import type { Dialect } from "../Unit";
import type { Sql } from "./Support";

const BUILTIN_COLUMN: Readonly<Record<string, string>> = { id: "r.id", version: "r.version", created_at: "r.created_at", updated_at: "r.updated_at" };

const isBuiltin = (field: string): boolean => Object.hasOwn(PLUGIN_DATA_BUILTIN_FIELDS, field);

/** The value of a field as a typed SQL expression, with the parameters it needs (the JSON path). */
/** Where a field lives when it is a real column (the table tier): the column expression, or undefined to read it from the JSON `data`. */
export type ColumnResolver = (field: string) => string | undefined;

export function fieldSql(dialect: Dialect, field: string, type: PluginDataFieldType, column?: ColumnResolver): Sql {
  if (isBuiltin(field)) {
    return { text: BUILTIN_COLUMN[field]!, params: [] };
  }
  const own = column?.(field);
  if (own !== undefined) {
    return { text: own, params: [] };
  }
  if (dialect !== "postgres") {
    return { text: "json_extract(r.data, ?)", params: [`$."${field.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`] };
  }
  const text = "(r.data::json ->> ?::text)";
  switch (type) {
    case PluginDataFieldType.Int:
      return { text: `${text}::bigint`, params: [field] };
    case PluginDataFieldType.Real:
      return { text: `${text}::double precision`, params: [field] };
    case PluginDataFieldType.Bool:
      return { text: `${text}::boolean`, params: [field] };
    default:
      return { text, params: [field] };
  }
}

/** A value as the database compares it (SQLite has no boolean). */
export function bound(dialect: Dialect, value: PluginDataScalar | null): unknown {
  return typeof value === "boolean" && dialect !== "postgres" ? (value ? 1 : 0) : value;
}

const COMPARE: Readonly<Record<string, string>> = {
  [PluginDataFilterOp.Eq]: "=",
  [PluginDataFilterOp.Lt]: "<",
  [PluginDataFilterOp.Lte]: "<=",
  [PluginDataFilterOp.Gt]: ">",
  [PluginDataFilterOp.Gte]: ">=",
};

function leaf(dialect: Dialect, node: PluginDataFilterLeaf, column?: ColumnResolver): Sql {
  const field = fieldSql(dialect, node.field, node.type, column);
  const value = node.value;
  switch (node.op) {
    case PluginDataFilterOp.Exists:
      return { text: `${field.text} is not null`, params: field.params };
    case PluginDataFilterOp.Ne:
      return { text: `(${field.text} is null or ${field.text} <> ?)`, params: [...field.params, ...field.params, bound(dialect, value as PluginDataScalar)] };
    case PluginDataFilterOp.In: {
      const list = value as readonly PluginDataScalar[];
      return { text: `${field.text} in (${list.map(() => "?").join(", ")})`, params: [...field.params, ...list.map((v) => bound(dialect, v))] };
    }
    case PluginDataFilterOp.Prefix: {
      // substr, not LIKE: SQLite's LIKE ignores case and a wildcard in the prefix would need escaping
      const prefix = value as string;
      return { text: `substr(${field.text}, 1, ${[...prefix].length}) = ?`, params: [...field.params, prefix] };
    }
    default:
      return { text: `${field.text} ${COMPARE[node.op]} ?`, params: [...field.params, bound(dialect, value as PluginDataScalar)] };
  }
}

/** The `where` fragment of a parsed filter (over the table alias `r`). */
export function compileFilter(dialect: Dialect, filter: PluginDataFilter, column?: ColumnResolver): Sql {
  if ("not" in filter) {
    const inner = compileFilter(dialect, filter.not, column);
    return { text: `not (${inner.text})`, params: inner.params };
  }
  for (const key of ["and", "or"] as const) {
    if (key in filter) {
      const parts = (filter as { readonly and?: readonly PluginDataFilter[]; readonly or?: readonly PluginDataFilter[] })[key]!.map((p) => compileFilter(dialect, p, column));
      return { text: parts.map((p) => `(${p.text})`).join(` ${key} `), params: parts.flatMap((p) => [...p.params]) };
    }
  }
  return leaf(dialect, filter as PluginDataFilterLeaf, column);
}

/** The order by: the order fields (a row without the field last), then the id. */
export function compileOrder(dialect: Dialect, order: readonly PluginDataOrder[], column?: ColumnResolver): Sql {
  const parts: Sql[] = [];
  for (const entry of order) {
    const field = fieldSql(dialect, entry.field, entry.type, column);
    parts.push({ text: `(${field.text} is null), ${field.text} ${entry.dir === PluginDataOrderDirection.Desc ? "desc" : "asc"}`, params: [...field.params, ...field.params] });
  }
  parts.push({ text: "r.id asc", params: [] });
  return { text: parts.map((p) => p.text).join(", "), params: parts.flatMap((p) => [...p.params]) };
}

/** The rows after a cursor in the order above: the keyset condition on the order fields' values, then the id. */
export function compileAfter(dialect: Dialect, order: readonly PluginDataOrder[], values: readonly (PluginDataScalar | null)[], id: string, resolve?: ColumnResolver): Sql {
  const columns = order.map((entry, i) => ({ entry, field: fieldSql(dialect, entry.field, entry.type, resolve), value: values[i] ?? null }));
  const alternatives: Sql[] = [];
  const equal = (c: (typeof columns)[number]): Sql =>
    c.value === null ? { text: `${c.field.text} is null`, params: c.field.params } : { text: `${c.field.text} = ?`, params: [...c.field.params, bound(dialect, c.value)] };
  for (let i = 0; i <= columns.length; i += 1) {
    const before = columns.slice(0, i).map(equal);
    let step: Sql | null;
    if (i === columns.length) {
      step = { text: "r.id > ?", params: [id] };
    } else {
      const c = columns[i]!;
      const op = c.entry.dir === PluginDataOrderDirection.Desc ? "<" : ">";
      step =
        c.value === null
          ? null
          : { text: `(${c.field.text} ${op} ? or ${c.field.text} is null)`, params: [...c.field.params, bound(dialect, c.value), ...c.field.params] };
    }
    if (step !== null) {
      const all = [...before, step];
      alternatives.push({ text: all.map((p) => `(${p.text})`).join(" and "), params: all.flatMap((p) => [...p.params]) });
    }
  }
  return { text: alternatives.map((p) => `(${p.text})`).join(" or "), params: alternatives.flatMap((p) => [...p.params]) };
}
