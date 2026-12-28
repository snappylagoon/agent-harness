
import { MikroORM } from "@mikro-orm/postgresql";
import type { MikroORM as SqlMikroORM } from "@mikro-orm/sql";

import type { IStorage, StorageCapabilities, StorageOptions } from "@agent-harness/storage";
import { ENTITY_SCHEMAS, MikroStorage, installPgvector, installPluginVectorsPgvector, migrateTurnSummariesPostgres, missingHotIndexes } from "@agent-harness/storage/Adapter";
import { listenForEvents } from "./Listen";

const CAPABILITIES: StorageCapabilities = {
  rowLocks: true,
  skipLocked: true,
  concurrentUnits: true,
  multiProcess: true,
};

async function createSchema(mikro: SqlMikroORM, options: StorageOptions): Promise<void> {
  const schema = options.schema ?? null;
  const tables = "select table_name as name from information_schema.tables where table_schema = coalesce(?::text, current_schema())";
  const wanted = ENTITY_SCHEMAS.map((entity) => entity.meta.tableName);
  const have = new Set((await mikro.em.getConnection().execute<{ name: string }[]>(tables, [schema])).map((row) => row.name));
  const indexes = "select indexname as name from pg_indexes where schemaname = coalesce(?::text, current_schema())";
  const missingIndexes = (rows: { name: string }[]) => missingHotIndexes(new Set(rows.map(({ name }) => name)), schema);
  // The turn summary index stands for the whole version 3 change: PostgreSQL stores no schema version.
  const current = (rows: { name: string }[]) => rows.some(({ name }) => name === "uq_session_turn_summaries_turn");
  const stored = await mikro.em.getConnection().execute<{ name: string }[]>(indexes, [schema]);
  if (wanted.every((name) => have.has(name)) && current(stored) &&
      missingIndexes(await mikro.em.getConnection().execute<{ name: string }[]>(indexes, [schema])).length === 0) {
    return;
  }
  await mikro.em.fork().transactional(async (em) => {
    await em.execute("select pg_advisory_xact_lock(hashtextextended(?::text, 7))", [`storage-schema:${schema ?? ""}`]);
    await migrateTurnSummariesPostgres({ execute: async (statement) => await em.execute(statement) }, schema);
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
        const table = given.schema === undefined ? "" : `"${given.schema}".`;
        await installPgvector(async (statement) => await made.em.getConnection().execute(statement.replace("table session_vectors", `table ${table}session_vectors`).replace("on session_vectors", `on ${table}session_vectors`)), given.pgvectorDimensions);
        await installPluginVectorsPgvector(async (statement) => await made.em.getConnection().execute(statement.replaceAll("plugin_vectors", `${table}plugin_vectors`)), given.pgvectorDimensions);
      }
    },
  });
}
