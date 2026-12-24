
import { MikroORM } from "@mikro-orm/sqlite";

import type { IStorage, StorageCapabilities, StorageOptions } from "@agent-harness/storage/Storage";
import { type BusyContext, type RawConnection, SQLITE_READ_PRAGMAS, WAL_PRAGMAS, beginPolicy, wrapBegin } from "@agent-harness/storage/orm/mikro/Begin";
import { ENTITY_SCHEMAS, MikroStorage } from "@agent-harness/storage/orm/mikro/Storage";

const beginHook = (options: StorageOptions, context?: BusyContext) => async (connection: unknown): Promise<void> => {
  wrapBegin(connection as RawConnection, beginPolicy(options, context));
};

const CAPABILITIES: StorageCapabilities = {
  rowLocks: false,
  skipLocked: false,
  concurrentUnits: false,
  multiProcess: true,
};

function pathOf(url: string): string {
  const rest = url.replace(/^(sqlite|file):/i, "");
  return rest === "" ? ":memory:" : rest.replace(/^\/\//, "");
}

export async function open(url: string, options: StorageOptions): Promise<IStorage> {
  const path = pathOf(url);
  const busyContext: BusyContext = { path };
  const connect = (readOnly: boolean) => MikroORM.init({
    dbName: path,
    entities: ENTITY_SCHEMAS,
    allowGlobalContext: false,
    discovery: { warnWhenNoEntities: false },
    schemaGenerator: { skipTables: [/^sqlite_stat\d+$/] },
    onCreateConnection: beginHook(readOnly ? { ...options, immediate: false } : options, readOnly ? undefined : busyContext),
  } as never);
  const mikro = await connect(false);
  let reader: Awaited<ReturnType<typeof connect>> | undefined;
  try {
    const connection = mikro.em.getConnection();
    await connection.execute("PRAGMA busy_timeout = 0");
    await connection.execute("PRAGMA foreign_keys = ON");
    if (path !== ":memory:") {
      await connection.execute("PRAGMA journal_mode = WAL");
      for (const pragma of WAL_PRAGMAS) await connection.execute(pragma);
      reader = await connect(true);
      const readConnection = reader.em.getConnection();
      for (const pragma of ["PRAGMA busy_timeout = 0", "PRAGMA query_only = ON", ...SQLITE_READ_PRAGMAS]) {
        await readConnection.execute(pragma);
      }
    }
    return new MikroStorage("sqlite", CAPABILITIES, mikro as never, options, reader === undefined ? {} : { reader: reader as never, busy: busyContext });
  } catch (error) {
    try {
      await reader?.close(true);
    } finally {
      await mikro.close(true);
    }
    throw error;
  }
}
