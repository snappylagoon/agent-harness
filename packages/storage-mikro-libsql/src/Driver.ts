/**
 * The local libSQL driver binds scalar parameters and caches prepared statements per physical handle.
 * Its transaction hooks coordinate writers across connections (docs/SQLITE.md).
 *
 * **A connection that got SQLITE_BUSY is replaced.** The `libsql` package has no explicit statement finalizer.
 * When a write fails with `SQLITE_BUSY` or `SQLITE_BUSY_SNAPSHOT` (another connection committed under this transaction's read
 * snapshot, or holds the write lock), the failed statement stays in progress: the connection then answers reads from the old
 * snapshot, refuses every `COMMIT` ("cannot commit transaction - SQL statements in progress") and, under contention, can
 * block for good. `@libsql/client` avoids this by closing its connection at the end of every transaction. This driver does it
 * only after a busy failure: the next statement finds a new connection, set up again by `setup`. Nothing but a busy failure
 * pays for it.
 *
 * **`BEGIN IMMEDIATE`.** MikroORM begins its own transactions and offers no way to say how, so the raw connection is told: with
 * `immediate`, the one statement `begin` is rewritten to `begin immediate` (the write lock at the start of the transaction, for
 * several processes on one file: `MULTI_PROCESS`).
 */

import { type BeginPolicy, type RawConnection, busy, wrapBegin, wrapWriteCount } from "@agent-harness/storage/orm/mikro/Begin";
import { AbstractSqlDriver, LibSqlConnection, MikroORM, NativeQueryBuilder, SqlitePlatform, isRaw, raw } from "@mikro-orm/libsql";
import { CompiledQuery } from "kysely";

type Query = { readonly sql: string; readonly parameters?: readonly unknown[] };
type ExecuteArgs = Parameters<LibSqlConnection["execute"]>;
type ExecuteResult = Awaited<ReturnType<LibSqlConnection["execute"]>>;
type NativeDatabase = Awaited<ReturnType<LibSqlConnection["getNativeClient"]>>;

const STATEMENT_CACHE_SIZE = 256;
const MAX_BIND_VALUES = 32_766;

// Match quoted SQL tokens and comments before placeholders, where a ? can have a different meaning to MikroORM.
const SQL_MARKERS = /'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|--[^\r\n]*|\/\*[\s\S]*?\*\/|\?\??\d*/g;

function simplePlaceholders(sql: string, count: number): boolean {
  if (sql.includes("\\?")) return false;
  let found = 0;
  for (const [token] of sql.matchAll(SQL_MARKERS)) {
    if (token === "?") found += 1;
    else if (token.includes("?")) return false;
  }
  return found === count;
}

/** The native reader flag also covers CTEs, PRAGMAs and RETURNING on any write. */
function cacheQueries(connection: RawConnection, database: NativeDatabase): () => void {
  const cache = new Map<string, ReturnType<NativeDatabase["prepare"]>>();
  connection.executeQuery = async ({ sql, parameters = [] }: Query) => {
    let statement = cache.get(sql);
    if (statement === undefined) {
      statement = database.prepare(sql);
      if (cache.size === STATEMENT_CACHE_SIZE) {
        const oldest = cache.keys().next();
        if (!oldest.done) cache.delete(oldest.value);
      }
    } else {
      cache.delete(sql);
    }
    cache.set(sql, statement);
    try {
      if (statement.reader) return { rows: statement.all(parameters) };
      const { changes, lastInsertRowid } = statement.run(parameters);
      return { rows: [], numAffectedRows: changes, insertId: lastInsertRowid };
    } catch (error) {
      cache.delete(sql);
      throw error;
    }
  };
  return () => cache.clear();
}

function scalar(value: unknown): boolean {
  return value == null || typeof value === "string" || typeof value === "boolean" ||
    typeof value === "bigint" || (typeof value === "number" && Number.isFinite(value)) ||
    Buffer.isBuffer(value) || (value instanceof Date && Number.isFinite(+value));
}

function bind(value: unknown): unknown {
  if (value == null) return null;
  if (value instanceof Date) return +value;
  if (typeof value === "boolean") return Number(value);
  return value;
}

/** The raw connection MikroORM's Kysely driver hands out, as far as this file touches it. */
type Raw = RawConnection;

/** What Kysely's SQLite driver does that matters here. */
type KyselyDriver = {
  init(): Promise<void>;
  destroy(): Promise<void>;
  acquireConnection(): Promise<Raw>;
  releaseConnection(connection: Raw): Promise<void>;
};

export { busy };

/** What a new connection needs before it is used: the file's settings (they belong to the connection, not to the file), and the hooks above. */
export type ConnectionSetup = {
  /** Statements run on every new connection, the first and each replacement. */
  readonly statements: readonly string[];
  readonly policy: BeginPolicy;
};

/** What the driver adds to a raw connection for the hook: how to replace it, and its unwrapped statement function. */
type Linked = Raw & { recover?: () => Promise<(query: Query) => Promise<unknown>>; base?: (query: Query) => Promise<unknown> };

/** The `onCreateConnection` hook of one store: wrap the connection, then run the setup statements on it. */
export function onCreateConnection(setup: ConnectionSetup): (connection: Raw) => Promise<void> {
  return async (connection: Raw): Promise<void> => {
    const linked = connection as Linked;
    const execute = wrapBegin(connection, setup.policy, {
      onFailure: (error) => {
        if (busy(error)) {
          connection.broken = true;
        }
      },
      ...(linked.recover === undefined ? {} : { recover: linked.recover }),
    });
    linked.base = execute;
    wrapWriteCount(connection);
    // the first statements of a connection read the file's header: while another process opens it and recovers the WAL they find
    // SQLITE_BUSY_RECOVERY, which is not a failure, only a wait (a `begin` waits the same way, Begin.ts)
    const deadline = performance.now() + setup.policy.busyMs;
    for (const sql of setup.statements) {
      for (let attempt = 0; ; attempt += 1) {
        try {
          await execute({ sql, parameters: [] } as Query);
          break;
        } catch (error) {
          if (!busy(error) || performance.now() >= deadline) {
            throw error;
          }
          await Bun.sleep(Math.min(1 + attempt * 2, 25) + Math.random() * 3);
        }
      }
    }
  };
}

class RecyclingLibSqlConnection extends LibSqlConnection {
  override async execute<T extends ExecuteResult = Extract<ExecuteResult, unknown[]>>(
    query: ExecuteArgs[0],
    params: NonNullable<ExecuteArgs[1]> = [],
    method: ExecuteArgs[2] = "all",
    ctx?: ExecuteArgs[3],
    loggerContext?: ExecuteArgs[4],
  ): Promise<T> {
    await this.ensureConnection();
    const verbatim = typeof query === "string" && Array.isArray(params) && params.length === 0;
    if (query instanceof NativeQueryBuilder) query = query.toRaw();
    if (typeof query === "string" && !Array.isArray(params)) query = raw(query, params);
    if (isRaw(query)) {
      params = query.params;
      query = query.sql;
    }
    const values = params as readonly unknown[];
    const template = this.config.get("onQuery")(query as string, values);
    // Identifier placeholders, escaped question marks, and compound values use MikroORM's formatter.
    const bindable = values.length > 0 && values.length <= MAX_BIND_VALUES &&
      simplePlaceholders(template, values.length) && values.every(scalar);
    const formatted = () => verbatim ? template : this.platform.formatQuery(template, values);
    const sql = bindable || verbatim ? template : formatted();
    const logger = this.config.getLogger();
    const logSql = logger.isEnabled("query", loggerContext) && logger.isEnabled("query-params", loggerContext) ? formatted() : template;
    const { signal, inflightQueryAbortStrategy, ...logContext } = (loggerContext ?? {}) as
      NonNullable<ExecuteArgs[4]> & NonNullable<Parameters<ReturnType<LibSqlConnection["getClient"]>["executeQuery"]>[1]>;
    return this.executeQuery(logSql, async () => {
      const result = await (ctx ?? this.getClient()).executeQuery(
        CompiledQuery.raw(sql, bindable ? values.map(bind) : []),
        { signal, inflightQueryAbortStrategy },
      );
      return this.transformRawResult<T>(result, method);
    }, { params: values, ...logContext });
  }

  override createKyselyDialect(options: never): ReturnType<LibSqlConnection["createKyselyDialect"]> {
    const hook = (this.options.onCreateConnection ?? this.config.get("onCreateConnection")) as ((connection: Raw) => Promise<void>) | undefined;
    let driver: KyselyDriver | undefined;
    let latest: Linked | undefined;
    let clearCache: (() => void) | undefined;
    // a connection that got SQLITE_BUSY at `begin` is replaced at once, under the transaction's own handle: the handle then runs on the new one
    this.options.onCreateConnection = async (connection: unknown): Promise<void> => {
      const linked = connection as Linked;
      // LibSqlConnection creates this handle before invoking the hook. getNativeClient() would await the connection being initialized.
      const native = (this as unknown as { database?: NativeDatabase }).database;
      clearCache = cacheQueries(linked, this.requireNativeClient(native));
      linked.recover = async () => {
        await driver?.destroy();
        await driver?.init();
        const fresh = latest as Linked;
        Object.defineProperty(linked, "broken", { configurable: true, get: () => fresh.broken, set: (value: boolean) => { fresh.broken = value; } });
        return fresh.base as (query: Query) => Promise<unknown>;
      };
      await hook?.(linked);
      latest = linked;
    };
    const dialect = super.createKyselyDialect(options) as { createDriver(): KyselyDriver };
    const create = dialect.createDriver.bind(dialect);
    dialect.createDriver = (): KyselyDriver => {
      const made = create();
      driver = made;
      const destroy = made.destroy.bind(made);
      made.destroy = async () => {
        clearCache?.();
        clearCache = undefined;
        await destroy();
      };
      const acquire = made.acquireConnection.bind(made);
      driver.acquireConnection = async (): Promise<Raw> => {
        const connection = await acquire();
        if (connection.broken !== true) {
          return connection;
        }
        try {
          await made.destroy();
          await made.init();
        } finally {
          await made.releaseConnection(connection);
        }
        return await acquire();
      };
      return made;
    };
    return dialect as ReturnType<LibSqlConnection["createKyselyDialect"]>;
  }
}

/** `LibSqlDriver` with `RecyclingLibSqlConnection`. */
export class RecyclingLibSqlDriver extends AbstractSqlDriver {
  constructor(config: never) {
    super(config, new SqlitePlatform(), RecyclingLibSqlConnection, ["kysely", "libsql"]);
  }

  override getORMClass(): typeof MikroORM {
    return MikroORM as never;
  }
}
