/**
 * MikroORM over PostgreSQL: `@mikro-orm/postgresql` (the `pg` client, a pool of connections). The repositories are storage's
 * (`packages/storage/src/orm/mikro`); this package is the driver and what only a server gives.
 *
 *     postgres://user:pw@host:5432/db          postgresql://...
 *     { schema: "tenant_a" }                    the tables live in that PostgreSQL schema (created if missing)
 *     { poolSize: 10 }                          the most connections the pool opens (default 10)
 *
 * Every capability is true here: a unit is a fork of the entity manager that leases a connection of its own for its transaction
 * (begun at its first statement, returned at `commit` or `rollback`), so several run at once in one process; `get(id, { lock: true })`
 * is `FOR UPDATE`; `claimNext` and the scans that several workers share are `FOR UPDATE SKIP LOCKED`; another process can open the
 * store.
 */

import { MikroORM } from "@mikro-orm/postgresql";
import type { MikroORM as SqlMikroORM } from "@mikro-orm/sql";

import type { IStorage, StorageCapabilities, StorageOptions } from "@agent-harness/storage";
import { ENTITY_SCHEMAS, MikroStorage, missingHotIndexes } from "@agent-harness/storage/orm/mikro/Storage";
import { installPgvector } from "@agent-harness/storage/orm/mikro/repositories/PgvectorIndex";
import { installPluginVectorsPgvector } from "@agent-harness/storage/orm/mikro/repositories/PluginVectorsPgvector";
import { listenForEvents } from "./Listen";

const CAPABILITIES: StorageCapabilities = {
  rowLocks: true,
  skipLocked: true,
  concurrentUnits: true,
  multiProcess: true,
};

/**
 * DDL is transactional in PostgreSQL, so the whole job is one transaction under an advisory lock (the database's, per schema): a
 * process that starts at the same time waits for the lock, then finds the tables there. `schema.create()` alone is a statement
 * at a time and another process sees the half-made schema.
 */
async function createSchema(mikro: SqlMikroORM, options: StorageOptions): Promise<void> {
  const schema = options.schema ?? null;
  const tables = "select table_name as name from information_schema.tables where table_schema = coalesce(?::text, current_schema())";
  const wanted = ENTITY_SCHEMAS.map((entity) => entity.meta.tableName);
  const have = new Set((await mikro.em.getConnection().execute<{ name: string }[]>(tables, [schema])).map((row) => row.name));
  const indexes = "select indexname as name from pg_indexes where schemaname = coalesce(?::text, current_schema())";
  const missingIndexes = (rows: { name: string }[]) => missingHotIndexes(new Set(rows.map(({ name }) => name)), schema);
  if (wanted.every((name) => have.has(name)) &&
      missingIndexes(await mikro.em.getConnection().execute<{ name: string }[]>(indexes, [schema])).length === 0) {
    // nothing to make: no lock taken
    return;
  }
  await mikro.em.fork().transactional(async (em) => {
    await em.execute("select pg_advisory_xact_lock(hashtextextended(?::text, 7))", [`storage-schema:${schema ?? ""}`]);
    const rows = await em.execute<{ name: string }[]>(tables, [schema]);
    const present = new Set(rows.map((row) => row.name));
    const missing = wanted.filter((name) => !present.has(name));
    if (missing.length > 0) {
      const statements = missing.length === wanted.length
        ? await mikro.schema.getCreateSchemaSQL({ wrap: false })
        : await mikro.schema.getUpdateSchemaSQL({ wrap: false, safe: true });
      if (statements.trim() !== "") await em.execute(statements);
    }
    for (const statement of missingIndexes(await em.execute<{ name: string }[]>(indexes, [schema]))) {
      await em.execute(statement);
    }
  });
}

const DEFAULT_POOL = 10;

/** A connection idle this long is closed: a pool that was busy does not keep a server connection for ever. */
const IDLE_MS = 30_000;

export async function open(url: string, options: StorageOptions): Promise<IStorage> {
  const mikro = await MikroORM.init({
    clientUrl: url.replace(/^postgresql:/i, "postgres:"),
    entities: ENTITY_SCHEMAS,
    allowGlobalContext: false,
    discovery: { warnWhenNoEntities: false },
    pool: { min: 0, max: options.poolSize ?? DEFAULT_POOL, idleTimeoutMillis: IDLE_MS },
    ...(options.schema === undefined ? {} : { schema: options.schema }),
  } as never);
  return new MikroStorage("postgres", CAPABILITIES, mikro as never, options, {
    eventWake: async (onWake, onState) => await listenForEvents(url, options.schema ?? null, onWake, onState),
    createSchema: async (made, given) => {
      await createSchema(made, given);
      if (given.vectorIndex === "pgvector") {
        // the extension, the `embedding` column and the HNSW indexes asked for (idempotent): the opt-in index's own DDL
        const table = given.schema === undefined ? "" : `"${given.schema}".`;
        await installPgvector(async (statement) => await made.em.getConnection().execute(statement.replace("table session_vectors", `table ${table}session_vectors`).replace("on session_vectors", `on ${table}session_vectors`)), given.pgvectorDimensions);
        await installPluginVectorsPgvector(async (statement) => await made.em.getConnection().execute(statement.replaceAll("plugin_vectors", `${table}plugin_vectors`)), given.pgvectorDimensions);
      }
    },
  });
}
