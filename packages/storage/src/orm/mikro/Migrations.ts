import type { SqlConnection } from "./SchemaVersion";

/** The indexes MikroORM made for foreign keys that another index already covers (the database speed report, section 5). */
export const REDUNDANT_INDEXES = [
  "session_messages_turn_id_index",
  "session_tool_calls_turn_id_index",
  "session_requests_session_id_index",
  "session_jobs_session_id_index",
] as const;

const LEGACY_APPLIED_TABLE = "session_applied_events";

/**
 * Schema version 2 (SQLite). Idempotent: it does nothing on a database that is already current.
 * 1. Moves the per-turn maximum of the old session_applied_events table into session_turns.last_applied_seq, then drops the table.
 * 2. Drops the foreign-key indexes that a composite index or the primary key already covers.
 * The column last_applied_seq must exist (the add-missing-columns step runs first).
 */
export async function migrateAppliedSeq(connection: SqlConnection): Promise<void> {
  const tables = (await connection.execute(`select name from sqlite_master where type = 'table' and name = '${LEGACY_APPLIED_TABLE}'`)) as { name: string }[];
  if (tables.length > 0) {
    const newest = `coalesce((select max(a.seq) from ${LEGACY_APPLIED_TABLE} a where a.turn_id = session_turns.id), 0)`;
    await connection.execute(`update session_turns set last_applied_seq = ${newest} where last_applied_seq < ${newest}`);
    await connection.execute(`drop table ${LEGACY_APPLIED_TABLE}`);
  }
  for (const name of REDUNDANT_INDEXES) {
    await connection.execute(`drop index if exists ${name}`);
  }
}
