
import type { IClock } from "@agent-harness/core";
import type { ISessionUnitOfWork } from "@agent-harness/sessions";

export type StorageCapabilities = {
  readonly rowLocks: boolean;
  readonly skipLocked: boolean;
  readonly concurrentUnits: boolean;
  readonly multiProcess: boolean;
};

export type StorageOptions = {
  readonly clock?: IClock;
  readonly allowDowngrade?: boolean;
  readonly busyMs?: number;
  readonly immediate?: boolean;
  readonly modules?: Readonly<Record<string, object>>;
  readonly poolSize?: number;
  readonly warn?: (message: string) => void;
  readonly schema?: string;
  readonly vectorIndex?: "brute_force" | "pgvector";
  readonly pgvectorDimensions?: readonly number[];
};

export type ReadUnitMode = "snapshot" | "autocommit";

export interface IStorage extends AsyncDisposable {
  readonly orm: string;
  readonly database: string;
  readonly capabilities: StorageCapabilities;
  createSchema(): Promise<void>;
  unitOfWork(label?: string): Promise<ISessionUnitOfWork>;
  readOnlyUnit?(label?: string, mode?: ReadUnitMode): Promise<ISessionUnitOfWork>;
  eventWake?(onWake: () => void, onState?: (listening: boolean) => void): Promise<() => void>;
  close(): Promise<void>;
}

export interface IStorageAdapter {
  readonly databases: readonly string[];
  open(url: string, options: StorageOptions): Promise<IStorage>;
}

export const DATABASES: Readonly<Record<string, string>> = {
  sqlite: "sqlite",
  file: "sqlite",
  libsql: "libsql",
  postgres: "postgres",
  postgresql: "postgres",
};

export const MULTI_PROCESS = { busyMs: 5000, immediate: true } as const;

export const DEFERRED = { busyMs: 0, immediate: false } as const;

export const DEFAULT_URL = "libsql:./data/agent.db";

export const PACKAGES: Readonly<Record<string, string>> = {
  libsql: "storage-mikro-libsql",
  sqlite: "storage-mikro-sqlite",
  postgres: "storage-mikro-postgres",
};

const LIBSQL_SERVER_SCHEMES = ["http", "https", "ws", "wss"];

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

export async function openStorage(url?: string, options: StorageOptions = {}): Promise<IStorage> {
  const target = url ?? process.env["AGENT_HARNESS_STORAGE_URL"] ?? DEFAULT_URL;
  const database = databaseOf(target);
  const adapter = await loadAdapter(database, options.modules);
  if (!adapter.databases.includes(database)) {
    throw new Error(`the storage driver does not support ${database} (it supports ${adapter.databases.join(", ")})`);
  }
  return await adapter.open(target, options);
}
