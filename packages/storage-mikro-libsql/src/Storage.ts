/**
 * MikroORM over libSQL: `@mikro-orm/libsql` (the `libsql` package, libSQL's embedded engine). The default store of the harness.
 *
 *     libsql:./data/agent.db    file:./agent.db    libsql::memory:
 *
 * A file store opens one writer and one query-only reader. WAL lets them work concurrently, and the writer leases
 * its connection to one transaction at a time. Driver.ts configures both handles when they open or are replaced.
 */

import { MikroORM } from "@mikro-orm/libsql";
import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

import type { IStorage, StorageCapabilities, StorageOptions } from "@agent-harness/storage/Storage";
import { SQLITE_READ_PRAGMAS, WAL_PRAGMAS, beginPolicy } from "@agent-harness/storage/orm/mikro/Begin";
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
  const connect = (readOnly: boolean) => MikroORM.init({
    dbName: path,
    driver: RecyclingLibSqlDriver,
    entities: ENTITY_SCHEMAS,
    allowGlobalContext: false,
    discovery: { warnWhenNoEntities: false },
    schemaGenerator: { skipTables: [/^sqlite_stat\d+$/] },
    onCreateConnection: onCreateConnection({
      policy: beginPolicy(readOnly ? { ...options, immediate: false } : options),
      statements: readOnly
        ? ["PRAGMA busy_timeout = 0", "PRAGMA query_only = ON", ...SQLITE_READ_PRAGMAS]
        : [
            "PRAGMA busy_timeout = 0",
            "PRAGMA foreign_keys = ON",
            ...(path === ":memory:" ? [] : ["PRAGMA journal_mode = WAL", ...WAL_PRAGMAS]),
          ],
    }),
  } as never);
  const mikro = await connect(false);
  let reader: Awaited<ReturnType<typeof connect>> | undefined;
  try {
    reader = path === ":memory:" ? undefined : await connect(true);
    return new MikroStorage("libsql", CAPABILITIES, mikro as never, options, reader === undefined ? {} : { reader: reader as never });
  } catch (error) {
    try {
      await reader?.close(true);
    } finally {
      await mikro.close(true);
    }
    throw error;
  }
}
