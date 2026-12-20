/**
 * How a SQLite-family connection begins a transaction: the one place `immediate` and `busyMs` take effect (docs/SQLITE.md).
 *
 * MikroORM begins its own transactions (`begin`) and offers no way to say how, so the raw connection is told: `wrapBegin`
 * rewrites that one statement to `begin immediate` (the write lock when the transaction starts, so a transaction that read first
 * never finds its snapshot stale at its first write: `SQLITE_BUSY_SNAPSHOT`), and **waits for another connection's lock with
 * async sleeps, not with SQLite's `busy_timeout`**. The drivers are synchronous: `busy_timeout` blocks the thread, and a connection
 * of the same process that holds the lock cannot finish while the thread waits. An async wait gives the thread back, so the holder
 * (another unit, another connection of this process, or another process) can commit, and the wait ends. Every connection keeps
 * `PRAGMA busy_timeout = 0`.
 */

import { HostLogKind, HostLogLevel, hostLog } from "@agent-harness/core/HostLog";

type Query = { readonly sql: string };

/** The raw connection MikroORM's Kysely driver hands out, as far as this file touches it. */
export type RawConnection = { executeQuery(query: Query): Promise<unknown>; broken?: boolean };

/** Whether `error` is SQLite saying another connection holds the database or changed it under this transaction. */
export function busy(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && code.startsWith("SQLITE_BUSY")) {
      return true;
    }
  }
  return false;
}

/**
 * The durability and file-size settings of a file store in WAL mode, run on every new connection (docs/SQLITE.md, "WAL settings").
 * `synchronous = NORMAL` is safe in WAL (a power loss may lose the last commits, never corrupt the file) and skips the fsync of each
 * commit (the slow part on Windows). `journal_size_limit` shrinks the `-wal` file back after a checkpoint, `wal_autocheckpoint` is the
 * page count that triggers one.
 */
export const WAL_JOURNAL_SIZE_LIMIT_BYTES = 64 * 1024 * 1024;
export const WAL_AUTOCHECKPOINT_PAGES = 1000;
export const SQLITE_READ_PRAGMAS: readonly string[] = [
  "PRAGMA cache_size = -64000",
  "PRAGMA temp_store = MEMORY",
];

export const WAL_PRAGMAS: readonly string[] = [
  ...SQLITE_READ_PRAGMAS,
  "PRAGMA synchronous = NORMAL",
  `PRAGMA journal_size_limit = ${WAL_JOURNAL_SIZE_LIMIT_BYTES}`,
  `PRAGMA wal_autocheckpoint = ${WAL_AUTOCHECKPOINT_PAGES}`,
];

/** What a file store does when it begins a transaction. */
export type BeginPolicy = {
  /** Begin holding the write lock (`begin immediate`). */
  readonly immediate: boolean;
  /** Milliseconds a `begin` that finds the lock taken keeps retrying (asynchronously) before it fails with `SQLITE_BUSY`. */
  readonly busyMs: number;
};

/** How long a `begin` waits for the write lock when the options do not say. */
export const DEFAULT_BUSY_MS = 5000;

/** The policy of a store: immediate, waiting up to `DEFAULT_BUSY_MS` asynchronously, unless the options say otherwise. */
export function beginPolicy(options: { readonly immediate?: boolean; readonly busyMs?: number }): BeginPolicy {
  return { immediate: options.immediate ?? true, busyMs: options.busyMs ?? DEFAULT_BUSY_MS };
}

const isBegin = (query: Query): boolean => query.sql.trim().toLowerCase() === "begin";

/** What a driver adds around a statement. */
export type BeginHooks = {
  /** Sees every error a statement ends with, except a `begin` that `recover` handled. */
  readonly onFailure?: (error: unknown) => void;
  /**
   * Makes the connection usable again after a `begin immediate` that found the lock taken, and returns the function that now
   * executes statements (libSQL leaves the failed statement in progress and the connection wedged: it is replaced).
   */
  readonly recover?: () => Promise<(query: Query) => Promise<unknown>>;
};

/**
 * Replace `connection.executeQuery` so a `begin` follows `policy`; returns the original, for setup statements.
 */
export function wrapBegin(connection: RawConnection, policy: BeginPolicy, hooks: BeginHooks = {}): (query: Query) => Promise<unknown> {
  const original = connection.executeQuery.bind(connection);
  let execute = original;
  connection.executeQuery = async (query: Query): Promise<unknown> => {
    const begin = isBegin(query);
    const statement = begin && policy.immediate ? { ...query, sql: "begin immediate" } : query;
    const startedAt = performance.now();
    const deadline = startedAt + policy.busyMs;
    for (let attempt = 0; ; attempt += 1) {
      try {
        const result = await execute(statement);
        if (attempt > 0 && begin) {
          hostLog(HostLogLevel.Warn, HostLogKind.SqlBusy, { phase: "begin", retries: attempt, waitedMs: Math.round(performance.now() - startedAt), outcome: "begun" });
        }
        return result;
      } catch (error) {
        if (begin && attempt > 0 && busy(error) && performance.now() >= deadline) {
          hostLog(HostLogLevel.Error, HostLogKind.SqlBusy, { phase: "begin", retries: attempt, waitedMs: Math.round(performance.now() - startedAt), outcome: "gave_up" });
        }
        if (begin && policy.immediate && busy(error) && hooks.recover !== undefined) {
          execute = await hooks.recover();
          // a `begin immediate` that found the lock taken holds nothing: waiting and trying again is safe
          if (performance.now() < deadline) {
            await Bun.sleep(Math.min(1 + attempt * 2, 25) + Math.random() * 3);
            continue;
          }
          throw error;
        }
        if (begin && policy.immediate && busy(error) && performance.now() < deadline) {
          await Bun.sleep(Math.min(1 + attempt * 2, 25) + Math.random() * 3);
          continue;
        }
        hooks.onFailure?.(error);
        throw error;
      }
    }
  };
  return original;
}

// the other thing a libSQL connection is wrapped for (the count of a write): one import path for the driver
export { wrapWriteCount } from "./WriteCount";
