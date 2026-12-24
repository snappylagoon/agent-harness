
import { HostLogKind, HostLogLevel, hostLog } from "@agent-harness/core/HostLog";

type Query = { readonly sql: string };

export type RawConnection = { executeQuery(query: Query): Promise<unknown>; broken?: boolean };

export function busy(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && code.startsWith("SQLITE_BUSY")) {
      return true;
    }
  }
  return false;
}

export const WAL_JOURNAL_SIZE_LIMIT_BYTES = 64 * 1024 * 1024;
export const WAL_AUTOCHECKPOINT_PAGES = 1000;
export const SQLITE_MMAP_SIZE_BYTES = 256 * 1024 * 1024;
export const SQLITE_READ_PRAGMAS: readonly string[] = [
  "PRAGMA cache_size = -64000",
  "PRAGMA temp_store = MEMORY",
  `PRAGMA mmap_size = ${SQLITE_MMAP_SIZE_BYTES}`,
  `PRAGMA journal_size_limit = ${WAL_JOURNAL_SIZE_LIMIT_BYTES}`,
];

export const WAL_PRAGMAS: readonly string[] = [
  ...SQLITE_READ_PRAGMAS,
  "PRAGMA synchronous = NORMAL",
  `PRAGMA wal_autocheckpoint = ${WAL_AUTOCHECKPOINT_PAGES}`,
];

export type BeginPolicy = {
  readonly immediate: boolean;
  readonly busyMs: number;
};

export const DEFAULT_BUSY_MS = 5000;

export function beginPolicy(options: { readonly immediate?: boolean; readonly busyMs?: number }): BeginPolicy {
  return { immediate: options.immediate ?? true, busyMs: options.busyMs ?? DEFAULT_BUSY_MS };
}

const isBegin = (query: Query): boolean => query.sql.trim().toLowerCase() === "begin";

export type BeginHooks = {
  readonly onFailure?: (error: unknown) => void;
  readonly recover?: () => Promise<(query: Query) => Promise<unknown>>;
};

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

export { wrapWriteCount } from "./WriteCount";
