/**
 * Indexes checked after the tables exist, including upgrades with no missing tables. The one-open-turn constraint lives
 * outside entity metadata because a legacy store can contain duplicate open turns.
 *
 * **One open turn per session** (`ux_session_turns_one_open`): a partial unique index on `session_turns (session_id)` where the state
 * is not terminal (`OPEN_TURN_STATES`). The engine already keeps the rule (`inFlight`, the session lock), but on SQLite only the single
 * writer protects it and on PostgreSQL only the row lock; the index makes the database refuse a second open turn. A store that already
 * holds two open turns of one session would fail the build: such a store is reported (a warning naming the sessions), the index is
 * **skipped**, and the store opens as before. Nothing is changed or deleted.
 *
 * **No `CHECK` on the `state` columns.** SQLite cannot add a `CHECK` to an existing table, MikroORM builds one metadata for a new and an
 * old database, and PostgreSQL would refuse to add one over rows with a state of an older vocabulary: a wrong constraint breaks a real
 * database. The vocabulary is held in the type system (`as const` enums, the `*Step` tables) and by the conditional updates instead.
 */

import type { MikroORM } from "@mikro-orm/core";

import { OPEN_TURN_STATES } from "@agent-harness/sessions";

export const ONE_OPEN_TURN_INDEX = "ux_session_turns_one_open";

export type IndexOutcome = "present" | "created" | "skipped" | "failed";

const quote = (name: string): string => `"${name.replaceAll('"', '""')}"`;

const literal = (text: string): string => `'${text.replaceAll("'", "''")}'`;

const HOT_INDEXES = [
  { name: "ix_sessions_tenant_owner_updated", table: "sessions", columns: "tenant, owner_id, updated_at desc, id desc" },
  { name: "ix_sessions_tenant_updated", table: "sessions", columns: "tenant, updated_at desc, id desc" },
  { name: "ix_sessions_forked_from", table: "sessions", columns: "forked_from_session_id", where: "forked_from_session_id is not null" },
  { name: "ix_session_messages_id", table: "session_messages", columns: "id" },
  { name: "ix_events_time", table: "events", columns: "time, seq" },
  { name: "ix_session_turn_edges_tenant", table: "session_turn_edges", columns: "tenant, turn_id, edge" },
  { name: "ix_session_turns_session_state", table: "session_turns", columns: "session_id, state" },
  { name: "ix_session_turns_origin", table: "session_turns", columns: "origin_turn_id", where: "origin_turn_id is not null" },
] as const;

type HotIndex = (typeof HOT_INDEXES)[number];

function indexSql(index: HotIndex, schema?: string | null, idempotent = false): string {
  const table = schema ? `${quote(schema)}.${quote(index.table)}` : quote(index.table);
  const where = "where" in index ? ` where ${index.where}` : "";
  return `create index ${idempotent ? "if not exists " : ""}${quote(index.name)} on ${table} (${index.columns})${where}`;
}

export function hotIndexesFor(table: HotIndex["table"]) {
  return HOT_INDEXES.filter((index) => index.table === table).map((index) => ({
    name: index.name,
    expression: (_columns: unknown, owner: { readonly schema?: string }) => indexSql(index, owner.schema),
  }));
}

export function missingHotIndexes(present: ReadonlySet<string>, schema?: string | null): string[] {
  return HOT_INDEXES.filter((index) => !present.has(index.name)).map((index) => indexSql(index, schema, true));
}

/**
 * Make sure the one-open-turn index exists. Never throws: a store it cannot index is told (`warn`) and left as it was.
 * `schema` is the PostgreSQL schema the tables are in; `dialect` is the database's.
 */
export async function ensureOpenTurnIndex(
  mikro: MikroORM,
  options: { readonly schema: string | null; readonly dialect: "sqlite" | "postgres"; readonly warn: (message: string) => void },
): Promise<IndexOutcome> {
  const connection = (mikro.em as { getConnection(): { execute<T>(sql: string, params?: unknown[]): Promise<T> } }).getConnection();
  const table = `${options.schema === null || options.schema === "" ? "" : `${quote(options.schema)}.`}${quote("session_turns")}`;
  const open = OPEN_TURN_STATES.map(literal).join(", ");
  try {
    const exists =
      options.dialect === "postgres"
        ? await connection.execute<unknown[]>("select 1 from pg_indexes where indexname = ? and schemaname = coalesce(?::text, current_schema())", [
            ONE_OPEN_TURN_INDEX,
            options.schema,
          ])
        : await connection.execute<unknown[]>("select 1 from sqlite_master where type = 'index' and name = ?", [ONE_OPEN_TURN_INDEX]);
    if (exists.length > 0) {
      return "present";
    }
    const doubled = await connection.execute<{ session_id: string; n: number | string }[]>(
      `select session_id, count(*) as n from ${table} where state in (${open}) group by session_id having count(*) > 1 limit 20`,
    );
    if (doubled.length > 0) {
      options.warn(
        `storage: ${ONE_OPEN_TURN_INDEX} was not created: ${doubled.length} session(s) hold more than one open turn ` +
          `(${doubled.map((row) => `${row.session_id}: ${row.n}`).join(", ")}). Close the extra turns and restart; nothing was changed.`,
      );
      return "skipped";
    }
    await connection.execute(`create unique index if not exists ${quote(ONE_OPEN_TURN_INDEX)} on ${table} (${quote("session_id")}) where state in (${open})`);
    return "created";
  } catch (error) {
    options.warn(`storage: ${ONE_OPEN_TURN_INDEX} could not be ensured, the store opens without it: ${error instanceof Error ? error.message : String(error)}`);
    return "failed";
  }
}
