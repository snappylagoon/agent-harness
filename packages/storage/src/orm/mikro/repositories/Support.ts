
import { AgentRole } from "@agent-harness/core";
import { OPEN_TURN_STATES } from "@agent-harness/sessions";
import type { Visibility } from "@agent-harness/sessions/Authoring";
import type { Dialect, MikroUnit } from "../Unit";

export function without<T extends object>(record: T, ...keys: readonly string[]): Record<string, unknown> {
  const copy = { ...record } as Record<string, unknown>;
  for (const key of keys) {
    delete copy[key];
  }
  return copy;
}

export { OPEN_TURN_STATES };

export type Sql = { readonly text: string; readonly params: readonly unknown[] };

export const ALWAYS: Sql = { text: "true", params: [] };

export function allOf(parts: readonly (Sql | undefined)[]): Sql {
  const given = parts.filter((part): part is Sql => part !== undefined);
  if (given.length === 0) {
    return ALWAYS;
  }
  return { text: given.map((part) => `(${part.text})`).join(" and "), params: given.flatMap((part) => [...part.params]) };
}

export function anyOf(parts: readonly Sql[]): Sql {
  if (parts.length === 0) {
    return { text: "false", params: [] };
  }
  return { text: parts.map((part) => `(${part.text})`).join(" or "), params: parts.flatMap((part) => [...part.params]) };
}

export function inList(column: string, values: readonly (string | number)[]): Sql {
  if (values.length === 0) {
    return { text: "false", params: [] };
  }
  return { text: `${column} in (${values.map(() => "?").join(", ")})`, params: values };
}

export function jsonKey(dialect: Dialect, column: string, key: string): string {
  if (dialect === "postgres") {
    return `(${column}::json ->> '${key.replaceAll("'", "''")}')`;
  }
  return `json_extract(${column}, '$."${key.replaceAll('"', '\\"').replaceAll("'", "''")}"')`;
}

export function effectiveAgent(table = "sessions"): string {
  return `coalesce((select sa.agent_id from session_agents sa where sa.session_id = ${table}.id and sa.role = '${AgentRole.Lead}' and sa.ended_at is null), ${table}.agent_ref)`;
}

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

export async function select<T = Record<string, unknown>>(unit: MikroUnit, text: string, params: readonly unknown[] = []): Promise<T[]> {
  return await unit.use(async (em) => (await em.execute(text, [...params] as never)) as T[]);
}

export async function run(unit: MikroUnit, text: string, params: readonly unknown[] = []): Promise<void> {
  await unit.use(async (em) => {
    await em.execute(text, [...params] as never, "run");
  });
}

let savepoints = 0;

export async function savepoint<T>(unit: MikroUnit, work: () => Promise<T>): Promise<T> {
  const name = `mikro_unit_${(savepoints += 1)}`;
  await run(unit, `savepoint ${name}`);
  try {
    const result = await work();
    await run(unit, `release ${name}`);
    return result;
  } catch (error) {
    // Busy handling may already have abandoned the whole transaction. Opening a
    // new one to roll back a vanished savepoint both masks the error and retakes a lease.
    if (unit.open) {
      try {
        await run(unit, `rollback to ${name}`);
        await run(unit, `release ${name}`);
      } catch {
        // If savepoint cleanup fails, abandon the transaction, preserving the primary error.
        try { await unit.rollback(); } catch {}
      }
    }
    throw error;
  }
}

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
