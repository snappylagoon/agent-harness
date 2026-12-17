/**
 * MikroORM over SQLite: `@mikro-orm/sqlite` (better-sqlite3's prebuilt binary, which loads under Bun on Windows). The
 * repositories are storage's (`packages/storage/src/orm/mikro`); this package is only the driver.
 *
 *     sqlite:./agent.sqlite    sqlite::memory:    file:./agent.sqlite
 *
 * The driver is synchronous: one connection per process, units shared, so `concurrentUnits` is
 * false. Several processes on one file work (WAL, `busyMs`, and `immediate` through `immediateBegin`).
 */

import { MikroORM } from "@mikro-orm/sqlite";

import type { IStorage, StorageCapabilities, StorageOptions } from "@agent-harness/storage/Storage";
import { type RawConnection, WAL_PRAGMAS, beginPolicy, wrapBegin } from "@agent-harness/storage/orm/mikro/Begin";
import { ENTITY_SCHEMAS, MikroStorage } from "@agent-harness/storage/orm/mikro/Storage";

/** `BEGIN IMMEDIATE` and the asynchronous wait for the write lock (`storage/orm/mikro/Begin.ts`), as a MikroORM `onCreateConnection` hook. */
const beginHook = (options: StorageOptions) => async (connection: unknown): Promise<void> => {
  wrapBegin(connection as RawConnection, beginPolicy(options));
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
  const mikro = await MikroORM.init({
    dbName: path,
    entities: ENTITY_SCHEMAS,
    allowGlobalContext: false,
    discovery: { warnWhenNoEntities: false },
    onCreateConnection: beginHook(options),
  } as never);
  const connection = mikro.em.getConnection();
  await connection.execute("PRAGMA foreign_keys = ON");
  if (path !== ":memory:") {
    await connection.execute("PRAGMA journal_mode = WAL");
    for (const pragma of WAL_PRAGMAS) {
      await connection.execute(pragma);
    }
  }
  // better-sqlite3 waits 5 s for a lock by default, blocking the thread: 0, and `begin` waits asynchronously (Begin.ts)
  await connection.execute("PRAGMA busy_timeout = 0");
  return new MikroStorage("sqlite", CAPABILITIES, mikro as never, options);
}
