/**
 * Storage: MikroORM over a database, behind the repository ports.
 *
 * The session layer talks to storage only through the repository ports (`ISessionUnitOfWork` and the repositories on it,
 * `sessions/repositories/`). They know nothing of how rows are stored. **MikroORM implements them** (`orm/mikro`: one set of
 * repositories, dialect-free); the one choice is the database, and the URL's scheme makes it:
 *
 *     const storage = await openStorage();                                  // libSQL file, ./data/agent.db (the default)
 *     const storage = await openStorage("libsql:./other.db");               // the same, another file
 *     const storage = await openStorage("sqlite:./agent.sqlite");           // SQLite (package storage-mikro-sqlite)
 *     const storage = await openStorage("postgres://user:pw@host/db");      // PostgreSQL (package storage-mikro-postgres)
 *     await storage.createSchema();
 *     const uow = await storage.unitOfWork();
 *
 * **The default** is libSQL (`DEFAULT_URL`). Every database, libSQL included, is its own workspace package under `packages/`
 * (`storage-mikro-libsql`, `-sqlite`, `-postgres`), loaded by name the first time that database is chosen (`PACKAGES`), so a
 * deployment that never uses PostgreSQL does not install it and `storage` itself imports no driver. A package that is not there
 * is an error that says what to install.
 *
 * **A driver** exports `adapter: IStorageAdapter` from its entry point: it opens the MikroORM instance over its database, says
 * what the combination can do (`StorageCapabilities`) and hands both to `MikroStorage`, which is the rest.
 *
 * **To add a database** MikroORM supports: write the package (like `packages/storage-mikro-postgres`), register it in `PACKAGES`,
 * and make the conformance scenarios (`tests/bdd/features/fake/storage_backends.feature`) pass for it: a row per database.
 * Nothing above `db/` changes. docs/STORAGE.md has the rules.
 *
 * What a database promises is in `StorageCapabilities`: the repositories behave the same everywhere (the scenarios prove it);
 * the capabilities say what only some databases can do (a row lock, several connections in one process), so code that depends
 * on one asks and does not assume.
 */

import type { IClock } from "@agent-harness/core";
import type { ISessionUnitOfWork } from "@agent-harness/sessions";

/** What differs between combinations, as facts a caller may rely on. */
export type StorageCapabilities = {
  /** `get(id, { lock: true })` holds the row until the unit commits. SQLite has one writer instead, so it does not. */
  readonly rowLocks: boolean;
  /** A claim can skip rows another transaction holds (`FOR UPDATE SKIP LOCKED`). */
  readonly skipLocked: boolean;
  /**
   * Several units may be open at once in one process, each on its own connection, and none blocks the thread another needs.
   * False for a synchronous driver (bun:sqlite, libSQL in file mode): logical units lease one shared connection per store
   * (docs/SQLITE.md).
   */
  readonly concurrentUnits: boolean;
  /** Another process can open the same store: a file, or a server. */
  readonly multiProcess: boolean;
};

export type StorageOptions = {
  readonly clock?: IClock;
  /** Open a store whose schema version is newer than this build's (`SchemaTooNewError` otherwise). It never lowers the stored version. */
  readonly allowDowngrade?: boolean;
  /**
   * File databases: milliseconds a transaction waits, asynchronously, for another connection's write lock before it fails with
   * `SQLITE_BUSY`. Default `DEFAULT_BUSY_MS` (5000). It never blocks the thread (`orm/mikro/Begin.ts`), so it is safe with two
   * connections in one process. 0 fails at once.
   */
  readonly busyMs?: number;
  /**
   * File databases: begin every transaction holding the write lock (`BEGIN IMMEDIATE`), so a transaction that read first never finds
   * its snapshot stale. Default true. False is the deferred `BEGIN` (`DEFERRED`).
   */
  readonly immediate?: boolean;
  /**
   * Driver modules the program already holds, by package name (`PACKAGES`: `storage-mikro-libsql`), tried before `import(packageName)`.
   * A bundled program passes them because a bundler cannot see an import by computed name (docs/COMPILED_BUILD.md).
   */
  readonly modules?: Readonly<Record<string, object>>;
  /** The most connections a pool opens (servers). */
  readonly poolSize?: number;
  /** Told of a store the schema step could not fully set up (an index skipped because rows break it); default `console.warn`. */
  readonly warn?: (message: string) => void;
  /** A schema or namespace to keep the tables in (PostgreSQL). */
  readonly schema?: string;
  /**
   * How vectors are ranked (`IVectorIndex`): `brute_force` (the default: an exact cosine in code over the newest rows of the candidate set,
   * on every database) or `pgvector` (PostgreSQL with the pgvector extension only; docs/MEMORY.md, "Vector index"). Visibility and the
   * tenant bound are a database join either way.
   */
  readonly vectorIndex?: "brute_force" | "pgvector";
  /** `pgvector`: the vector sizes to make an HNSW index for (approximate); none: an exact scan of the candidates in the database. */
  readonly pgvectorDimensions?: readonly number[];
};

export type ReadUnitMode = "snapshot" | "autocommit";

/** An open store. */
export interface IStorage extends AsyncDisposable {
  /** The ORM in use: always `mikro`. */
  readonly orm: string;
  /** The database: `sqlite`, `libsql`, `postgres`. */
  readonly database: string;
  readonly capabilities: StorageCapabilities;
  /** Create the tables that are not there yet. Safe to repeat. */
  createSchema(): Promise<void>;
  /**
   * A unit of work: the repositories, and the one transaction they share (begun at the first statement, ended by `commit` or
   * `rollback`). Each call returns a distinct owner. Where `concurrentUnits` is false units lease one shared connection until settlement.
   * `label` names the unit in the host log (lease waits and holds, slow transactions, lease timeouts): the caller, such as `"host.feed"`.
   */
  unitOfWork(label?: string): Promise<ISessionUnitOfWork>;
  /** A query-only file connection. Use a deferred snapshot by default and autocommit for a single statement. */
  readOnlyUnit?(label?: string, mode?: ReadUnitMode): Promise<ISessionUnitOfWork>;
  /**
   * Optional: tell `onWake` when another connection appended events (PostgreSQL LISTEN/NOTIFY). Resolves once listening, rejects
   * when the database cannot listen (the caller polls instead); `onState(false)` says the listener is down and being replaced,
   * `onState(true)` that it is up again (after a wake that catches up). The result stops listening.
   */
  eventWake?(onWake: () => void, onState?: (listening: boolean) => void): Promise<() => void>;
  close(): Promise<void>;
}

/** What a driver package exports as `adapter`: MikroORM over one database. */
export interface IStorageAdapter {
  /** The databases it runs on, by `DATABASES` name. */
  readonly databases: readonly string[];
  open(url: string, options: StorageOptions): Promise<IStorage>;
}

/** URL scheme to database. */
export const DATABASES: Readonly<Record<string, string>> = {
  sqlite: "sqlite",
  file: "sqlite",
  libsql: "libsql",
  postgres: "postgres",
  postgresql: "postgres",
};

/** What a file store does without options: `BEGIN IMMEDIATE`, and an asynchronous wait of up to 5 s for another connection's write lock. */
export const MULTI_PROCESS = { busyMs: 5000, immediate: true } as const;

/**
 * The old behaviour, as an explicit choice: deferred transactions, no wait (a write that finds the file locked or changed fails at
 * once with `SQLITE_BUSY`). Only for a test that wants to see the failures; wrong for any host (docs/SQLITE.md).
 */
export const DEFERRED = { busyMs: 0, immediate: false } as const;

/** The store `openStorage` opens when no URL is given: a libSQL file under `./data` (the directory is made if missing). */
export const DEFAULT_URL = "libsql:./data/agent.db";

/**
 * Where each database's driver lives: a workspace package that exports `adapter: IStorageAdapter`, imported by name when the
 * database is first chosen. `storage` depends on none of them (a consumer installs the ones it uses; the default, libSQL, is
 * `storage-mikro-libsql`).
 */
export const PACKAGES: Readonly<Record<string, string>> = {
  libsql: "storage-mikro-libsql",
  sqlite: "storage-mikro-sqlite",
  postgres: "storage-mikro-postgres",
};

/** Schemes that name a libSQL *server*: recognised only to say why they are refused. */
const LIBSQL_SERVER_SCHEMES = ["http", "https", "ws", "wss"];

/** The database a URL names, from its scheme. */
export function databaseOf(url: string): string {
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1]?.toLowerCase();
  const name = scheme === undefined ? undefined : DATABASES[scheme];
  if (name === undefined) {
    if (scheme !== undefined && LIBSQL_SERVER_SCHEMES.includes(scheme)) {
      throw new Error(
        `a libSQL server ('${url}') is not supported: the storage layer drives libSQL as a file ('libsql:./a.db') because the libsql ` +
          `package it uses is synchronous, which is right for a file and wrong for a server. Use PostgreSQL for a server (docs/STORAGE.md).`,
      );
    }
    throw new Error(`no database for '${url}': the URL starts with one of ${Object.keys(DATABASES).join(", ")}`);
  }
  return name;
}

/** The driver for `database`, loaded now and not before. */
export async function loadAdapter(database: string, modules?: StorageOptions["modules"]): Promise<IStorageAdapter> {
  const packageName = PACKAGES[database];
  if (packageName === undefined) {
    throw new Error(`no storage driver for ${database}: the databases are ${Object.keys(PACKAGES).join(", ")}`);
  }
  let loaded: { readonly adapter?: IStorageAdapter };
  try {
    loaded = (modules?.[packageName] ?? (await import(packageName))) as { readonly adapter?: IStorageAdapter };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `the storage driver for ${database} could not be loaded: ${reason}. It is the package '${packageName}' (packages/${packageName}): ` +
        `run 'bun install' at the repository root, or add it to your project with 'bun add ${packageName}'.`,
      { cause: error },
    );
  }
  if (loaded.adapter === undefined) {
    throw new Error(`the storage driver for ${database} does not export adapter`);
  }
  return loaded.adapter;
}

/** Open the store a URL names (the default store without one). */
export async function openStorage(url?: string, options: StorageOptions = {}): Promise<IStorage> {
  const target = url ?? process.env["AGENT_HARNESS_STORAGE_URL"] ?? DEFAULT_URL;
  const database = databaseOf(target);
  const adapter = await loadAdapter(database, options.modules);
  if (!adapter.databases.includes(database)) {
    throw new Error(`the storage driver does not support ${database} (it supports ${adapter.databases.join(", ")})`);
  }
  return await adapter.open(target, options);
}
