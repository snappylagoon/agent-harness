/**
 * What the mikro repositories share: a record without some fields, and the few places where a query is easier to say in SQL
 * than in MikroORM's filter language (a join, a JSON key, a tuple comparison, `coalesce`). Those run through the entity manager
 * (`em.execute`, inside the unit's transaction), select only ids or plain columns, and the rows themselves are read back with
 * `unit.rows`, so the column types still do their work.
 */

import { AgentRole } from "@agent-harness/core";
import { OPEN_TURN_STATES } from "@agent-harness/sessions";
import type { Visibility } from "@agent-harness/sessions/Access";
import type { Dialect, MikroUnit } from "../Unit";

/** A record without some of its fields: an update never writes the key it selects by. */
export function without<T extends object>(record: T, ...keys: readonly string[]): Record<string, unknown> {
  const copy = { ...record } as Record<string, unknown>;
  for (const key of keys) {
    delete copy[key];
  }
  return copy;
}

/** The turn states that are not terminal: a turn in one of them is still using its session (`records/Turn.ts` owns the set). */
export { OPEN_TURN_STATES };

/** A piece of SQL and its parameters. */
export type Sql = { readonly text: string; readonly params: readonly unknown[] };

export const ALWAYS: Sql = { text: "true", params: [] };

/** `a AND b AND ...`, none given being true. */
export function allOf(parts: readonly (Sql | undefined)[]): Sql {
  const given = parts.filter((part): part is Sql => part !== undefined);
  if (given.length === 0) {
    return ALWAYS;
  }
  return { text: given.map((part) => `(${part.text})`).join(" and "), params: given.flatMap((part) => [...part.params]) };
}

/** `a OR b OR ...`, none given being false. */
export function anyOf(parts: readonly Sql[]): Sql {
  if (parts.length === 0) {
    return { text: "false", params: [] };
  }
  return { text: parts.map((part) => `(${part.text})`).join(" or "), params: parts.flatMap((part) => [...part.params]) };
}

/** `column IN (?, ?, ...)`; an empty list is false. */
export function inList(column: string, values: readonly (string | number)[]): Sql {
  if (values.length === 0) {
    return { text: "false", params: [] };
  }
  return { text: `${column} in (${values.map(() => "?").join(", ")})`, params: values };
}

/**
 * One key of a JSON object column (a text column holding JSON), as the text it holds: SQLite's `json_extract(column, '$."key"')`,
 * PostgreSQL's `(column::json ->> 'key')`.
 */
export function jsonKey(dialect: Dialect, column: string, key: string): string {
  if (dialect === "postgres") {
    return `(${column}::json ->> '${key.replaceAll("'", "''")}')`;
  }
  return `json_extract(${column}, '$."${key.replaceAll('"', '\\"').replaceAll("'", "''")}"')`;
}

/**
 * The agent a session is known by, as SQL over `sessions` (or an alias): the agent id of its active primary binding
 * (`session_agents`), else the legacy `agent_ref`. The same rule as `effectiveAgentRef` (sessions package).
 */
export function effectiveAgent(table = "sessions"): string {
  return `coalesce((select sa.agent_id from session_agents sa where sa.session_id = ${table}.id and sa.role = '${AgentRole.Primary}' and sa.ended_at is null), ${table}.agent_ref)`;
}

/** What a `Visibility` allows, as a `WHERE` on `sessions` (the table or an alias, named by `table`). */
export function visibilityClause(dialect: Dialect, visible: Visibility | null | undefined, table = "sessions"): Sql {
  if (visible === null || visible === undefined) {
    return ALWAYS;
  }
  let allowed: Sql;
  if (visible.everything) {
    allowed = ALWAYS;
  } else {
    const given: Sql[] = [];
    if (visible.ownerIds.size > 0) {
      given.push(inList(`${table}.owner_id`, [...visible.ownerIds]));
    }
    if (visible.projects.size > 0) {
      const ids = inList("sp.project_id", [...visible.projects.keys()]);
      given.push({ text: `${table}.id in (select sp.session_id from session_projects sp where ${ids.text})`, params: ids.params });
    }
    for (const [key, values] of Object.entries(visible.labels)) {
      if (values.size > 0) {
        given.push(inList(jsonKey(dialect, `${table}.labels`, key), [...values]));
      }
    }
    allowed = anyOf(given);
  }
  return visible.tenant === null ? allowed : allOf([{ text: `${table}.tenant = ?`, params: [visible.tenant] }, allowed]);
}

/** Run a select and return its rows as the database gives them (column names as in the table). */
export async function select<T = Record<string, unknown>>(unit: MikroUnit, text: string, params: readonly unknown[] = []): Promise<T[]> {
  return await unit.use(async (em) => (await em.execute(text, [...params] as never)) as T[]);
}

/** Run a statement that returns no rows. */
export async function run(unit: MikroUnit, text: string, params: readonly unknown[] = []): Promise<void> {
  await unit.use(async (em) => {
    await em.execute(text, [...params] as never, "run");
  });
}

let savepoints = 0;

/** Run `work` in a savepoint: a failure undoes what it wrote and nothing else, and is rethrown. */
export async function savepoint<T>(unit: MikroUnit, work: () => Promise<T>): Promise<T> {
  const name = `mikro_unit_${(savepoints += 1)}`;
  await run(unit, `savepoint ${name}`);
  try {
    const result = await work();
    await run(unit, `release ${name}`);
    return result;
  } catch (error) {
    await run(unit, `rollback to ${name}`);
    await run(unit, `release ${name}`);
    throw error;
  }
}

/** The rows of `entity` with these ids, in the order of `ids`. */
export async function byIds<T extends { readonly id: string }>(
  unit: MikroUnit,
  entity: Parameters<MikroUnit["rows"]>[0],
  ids: readonly string[],
): Promise<T[]> {
  if (ids.length === 0) {
    return [];
  }
  const found = await unit.rows<T>(entity, { id: { $in: [...ids] } });
  const byId = new Map(found.map((row) => [row.id, row] as const));
  return ids.flatMap((id) => {
    const row = byId.get(id);
    return row === undefined ? [] : [row];
  });
}
