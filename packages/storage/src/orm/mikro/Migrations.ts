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

const TURN_SUMMARIES = "session_turn_summaries";
export const TURN_SUMMARY_UNIQUE = "uq_session_turn_summaries_turn";
const OLD_TURN_SUMMARY_UNIQUE = "uq_session_turn_summaries_turn_timeline";
const OLD_TURN_SUMMARY_INDEXES = ["ix_session_turn_summaries_turn_id", "session_turn_summaries_turn_id_index"];

/** The ids of the rows that are not the newest of their turn. */
const olderRows = (table: string): string =>
  `select a.id from ${table} a where exists (select 1 from ${table} b where b.turn_id = a.turn_id and (coalesce(b.created_at, 0) > coalesce(a.created_at, 0) or (coalesce(b.created_at, 0) = coalesce(a.created_at, 0) and b.id > a.id)))`;

async function keepNewestPerTurn(connection: SqlConnection, tableOf: (name: string) => string, present: ReadonlySet<string>): Promise<void> {
  const older = olderRows(tableOf(TURN_SUMMARIES));
  for (const owned of ["embedding_jobs", "session_vectors"]) {
    if (present.has(owned)) {
      await connection.execute(`delete from ${tableOf(owned)} where owner_kind = 'turn_summary' and owner_id in (${older})`);
    }
  }
  await connection.execute(`delete from ${tableOf(TURN_SUMMARIES)} where id in (${older})`);
}

/**
 * Schema version 3 (SQLite, libSQL): one turn summary row per turn. Runs before the tables are updated, because the new unique
 * index cannot be made over two rows of one turn. Idempotent. The new columns come from the add-missing-columns step.
 */
export async function migrateTurnSummaries(connection: SqlConnection): Promise<void> {
  const rows = (await connection.execute("select name from sqlite_master where type in ('table', 'index')")) as { name: string }[];
  const present = new Set(rows.map((row) => row.name));
  if (!present.has(TURN_SUMMARIES) || present.has(TURN_SUMMARY_UNIQUE)) {
    return;
  }
  await keepNewestPerTurn(connection, (name) => name, present);
  for (const name of [OLD_TURN_SUMMARY_UNIQUE, ...OLD_TURN_SUMMARY_INDEXES]) {
    await connection.execute(`drop index if exists ${name}`);
  }
  await connection.execute(`create unique index ${TURN_SUMMARY_UNIQUE} on ${TURN_SUMMARIES} (turn_id)`);
}

/**
 * Schema version 3 (PostgreSQL, which adds no columns on start by itself). The caller holds the schema lock and a transaction.
 */
export async function migrateTurnSummariesPostgres(connection: SqlConnection, schema: string | null): Promise<void> {
  const quoted = schema === null || schema === "" ? "" : `"${schema.replaceAll('"', '""')}".`;
  const where = schema === null || schema === "" ? "current_schema()" : `'${schema.replaceAll("'", "''")}'`;
  const rows = (await connection.execute(
    `select table_name as name from information_schema.tables where table_schema = ${where} union select indexname as name from pg_indexes where schemaname = ${where}`,
  )) as { name: string }[];
  const present = new Set(rows.map((row) => row.name));
  if (present.has("session_summaries")) {
    await connection.execute(`alter table ${quoted}session_summaries add column if not exists through_message_id text`);
  }
  if (!present.has(TURN_SUMMARIES) || present.has(TURN_SUMMARY_UNIQUE)) {
    return;
  }
  const table = `${quoted}${TURN_SUMMARIES}`;
  for (const column of ["through_message_id", "extracted", "memory_ids"]) {
    await connection.execute(`alter table ${table} add column if not exists ${column} text`);
  }
  await keepNewestPerTurn(connection, (name) => `${quoted}${name}`, present);
  await connection.execute(`alter table ${table} drop constraint if exists ${OLD_TURN_SUMMARY_UNIQUE}`);
  for (const name of [OLD_TURN_SUMMARY_UNIQUE, ...OLD_TURN_SUMMARY_INDEXES]) {
    await connection.execute(`drop index if exists ${quoted}${name}`);
  }
  await connection.execute(`alter table ${table} add constraint ${TURN_SUMMARY_UNIQUE} unique (turn_id)`);
}
