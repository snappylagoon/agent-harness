import type { EntityMetadata, EntityProperty } from "@mikro-orm/core";
import type { SqlEntityManager } from "@mikro-orm/sql";

import { CONSTRAINT_PREFIX } from "./Columns";
import type { MikroEntity } from "./Unit";

/** Most ids in one `in (...)` list: stays under the sqlite variable limit. */
export const RAW_ID_CHUNK = 500;

export type RawColumn = { readonly property: string; readonly column: string; readonly decode: (value: unknown) => unknown };

export type RawRowMapper<T> = {
  readonly table: string;
  readonly columns: readonly RawColumn[];
  readonly select: string;
  readonly map: (row: Record<string, unknown>) => T;
};

const decoderOf = (property: EntityProperty): ((value: unknown) => unknown) => {
  const custom = property.customType;
  if (custom !== undefined) {
    return (value) => custom.convertToJSValue(value as never, undefined as never);
  }
  return (value) => (value === undefined ? null : value);
};

const quote = (name: string): string => `"${name.replaceAll('"', '""')}"`;

const metaOf = (em: SqlEntityManager, entity: MikroEntity): EntityMetadata => em.getMetadata().get((entity as { meta: { className: string } }).meta.className as never);

/** Builds the mapper from the entity metadata, so a new column cannot silently diverge from what `plain()` returns. */
export function rawRowMapper<T>(em: SqlEntityManager, entity: MikroEntity): RawRowMapper<T> {
  const meta = metaOf(em, entity);
  const columns: RawColumn[] = [];
  for (const property of Object.values(meta.properties) as EntityProperty[]) {
    if (property.name.startsWith(CONSTRAINT_PREFIX) || property.persist === false || property.fieldNames === undefined || property.fieldNames.length !== 1) {
      continue;
    }
    columns.push({ property: property.name, column: property.fieldNames[0]!, decode: decoderOf(property) });
  }
  return {
    table: meta.tableName,
    columns,
    select: columns.map((one) => quote(one.column)).join(", "),
    map: (row) => {
      const record: Record<string, unknown> = {};
      for (const one of columns) record[one.property] = one.decode(row[one.column]);
      return record as T;
    },
  };
}

const chunksOf = <V>(values: readonly V[], size: number): V[][] => {
  const chunks: V[][] = [];
  for (let at = 0; at < values.length; at += size) chunks.push(values.slice(at, at + size));
  return chunks;
}

/** Reads the rows of `table` whose `turn_id` is in `turnIds`, chunked; the caller orders the merged result. */
export async function rawRowsOfTurns<T>(
  em: SqlEntityManager, mapper: RawRowMapper<T>, turnIds: readonly string[], order: string,
): Promise<T[]> {
  const out: T[] = [];
  for (const chunk of chunksOf([...new Set(turnIds)], RAW_ID_CHUNK)) {
    const marks = chunk.map(() => "?").join(", ");
    const sql = `select ${mapper.select} from ${quote(mapper.table)} where "turn_id" in (${marks}) order by ${order}`;
    const rows = await em.execute<Record<string, unknown>[]>(sql, chunk);
    for (const row of rows) out.push(mapper.map(row));
  }
  return out;
}

/** Reads the rows each clause selects, `size` clauses a statement; a clause is what follows `where`. */
export async function rawRowsOfClauses<T>(
  em: SqlEntityManager, mapper: RawRowMapper<T>, clauses: readonly { readonly where: string; readonly params: readonly unknown[] }[], size: number,
): Promise<T[]> {
  const out: T[] = [];
  for (const chunk of chunksOf(clauses, size)) {
    const sql = chunk.map((one, at) => `select * from (select ${mapper.select} from ${quote(mapper.table)} where ${one.where}) as ${quote(`part_${at}`)}`).join(" union all ");
    const rows = await em.execute<Record<string, unknown>[]>(sql, chunk.flatMap((one) => [...one.params]));
    for (const row of rows) out.push(mapper.map(row));
  }
  return out;
}

/** The clauses of one turn: `column` in the values, `RAW_ID_CHUNK` at a time; none for no values. */
export function inClauses(turnId: string, column: string, values: readonly unknown[]): { where: string; params: unknown[] }[] {
  return chunksOf(values, RAW_ID_CHUNK).map((chunk) => ({ where: `"turn_id" = ? and ${quote(column)} in (${chunk.map(() => "?").join(", ")})`, params: [turnId, ...chunk] }));
}

export async function rawRowsOfTurn<T>(em: SqlEntityManager, mapper: RawRowMapper<T>, turnId: string, order: string): Promise<T[]> {
  const rows = await em.execute<Record<string, unknown>[]>(`select ${mapper.select} from ${quote(mapper.table)} where "turn_id" = ? order by ${order}`, [turnId]);
  return rows.map((row) => mapper.map(row));
}
