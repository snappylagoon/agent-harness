/**
 * MikroORM over libSQL: `@mikro-orm/libsql` (the `libsql` package, libSQL's embedded engine). The default store of the harness.
 *
 *     libsql:./data/agent.db    file:./agent.db    libsql::memory:
 *
 * A local file through the in-process engine ("file mode"): the driver is synchronous, so there is one connection per process and
 * the units are shared (`concurrentUnits` false), and several processes, and several connections in one process, on one file work (WAL, and by default
 * `immediate` with an asynchronous `busyMs` wait for the write lock at the start of a transaction: `Driver.ts`, which also replaces a connection that got SQLITE_BUSY).
 */

import { MikroORM } from "@mikro-orm/libsql";
import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

import type { IStorage, StorageCapabilities, StorageOptions } from "@agent-harness/storage/Storage";
import { WAL_PRAGMAS, beginPolicy } from "@agent-harness/storage/orm/mikro/Begin";
import { ENTITY_SCHEMAS, MikroStorage } from "@agent-harness/storage/orm/mikro/Storage";
import { RecyclingLibSqlDriver, onCreateConnection } from "./Driver";

const CAPABILITIES: StorageCapabilities = {
  rowLocks: false,
  skipLocked: false,
  concurrentUnits: false,
  multiProcess: true,
};

/** `libsql:./a.db`, `file:./a.db` and `sqlite:./a.db` are a path; `libsql::memory:` is memory. */
export function pathOf(url: string): string {
  const rest = url.replace(/^(libsql|file|sqlite):/i, "");
  return rest === "" ? ":memory:" : rest.replace(/^\/\//, "");
}

export async function open(url: string, options: StorageOptions): Promise<IStorage> {
  if (/^libsql:\/\//i.test(url)) {
    throw new Error(
      `mikro over a libSQL server ('${url}') is not supported, only over a libSQL file ('libsql:./a.db'): the libsql package ` +
        `MikroORM drives is synchronous, which is right for a file and wrong for a server. Use PostgreSQL for a server (docs/STORAGE.md).`,
    );
  }
  const path = pathOf(url);
  if (path !== ":memory:") {
    const folder = dirname(path);
    // `libsql:./x.db` has the working directory as its folder: it exists, and Bun on Windows throws EEXIST for it
    if (!existsSync(folder)) {
      mkdirSync(folder, { recursive: true });
    }
  }
  const mikro = await MikroORM.init({
    dbName: path,
    driver: RecyclingLibSqlDriver,
    entities: ENTITY_SCHEMAS,
    // the adapter makes its own forks; nothing may use the global entity manager by accident
    allowGlobalContext: false,
    discovery: { warnWhenNoEntities: false },
    // the file's settings belong to a connection, and a connection can be replaced (Driver.ts): they are set on each new one
    onCreateConnection: onCreateConnection({
      policy: beginPolicy(options),
      statements: [
        "PRAGMA foreign_keys = ON",
        ...(path === ":memory:" ? [] : ["PRAGMA journal_mode = WAL", ...WAL_PRAGMAS]),
        // always 0: SQLite's own wait blocks the thread (a holder in this process could not finish); `begin` waits asynchronously
        "PRAGMA busy_timeout = 0",
      ],
    }),
  } as never);
  return new MikroStorage("libsql", CAPABILITIES, mikro as never, options);
}
