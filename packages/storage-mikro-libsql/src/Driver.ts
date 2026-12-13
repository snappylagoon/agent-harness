/**
 * The libSQL driver of the mikro adapter: `@mikro-orm/libsql`'s own, with two repairs that a file shared by several connections
 * needs (docs/SQLITE.md, "libSQL").
 *
 * **A connection that got SQLITE_BUSY is replaced.** The `libsql` package prepares a statement per call and never finalizes it.
 * When a write fails with `SQLITE_BUSY` or `SQLITE_BUSY_SNAPSHOT` (another connection committed under this transaction's read
 * snapshot, or holds the write lock), the failed statement stays in progress: the connection then answers reads from the old
 * snapshot, refuses every `COMMIT` ("cannot commit transaction - SQL statements in progress") and, under contention, can
 * block for good. `@libsql/client` avoids this by closing its connection at the end of every transaction. This driver does it
 * only after a busy failure: the next statement finds a new connection, set up again by `setup`. Nothing but a busy failure
 * pays for it.
 *
 * **The count of a write.** `@mikro-orm/libsql` takes any statement whose SQL text contains " returning " (a value, not only a clause)
 * for one that returns rows and counts it as 0 rows although it ran: `WriteCount.ts` puts the engine's count back.
 *
 * **`BEGIN IMMEDIATE`.** MikroORM begins its own transactions and offers no way to say how, so the raw connection is told: with
 * `immediate`, the one statement `begin` is rewritten to `begin immediate` (the write lock at the start of the transaction, for
 * several processes on one file: `MULTI_PROCESS`).
 */

import { type BeginPolicy, type RawConnection, busy, wrapBegin, wrapWriteCount } from "@agent-harness/storage/orm/mikro/Begin";
import { AbstractSqlDriver, LibSqlConnection, MikroORM, SqlitePlatform } from "@mikro-orm/libsql";

type Query = { readonly sql: string };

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
    // a write that stores the text " returning " is counted as 0 rows by `@mikro-orm/libsql`: the engine's count is put back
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
  override createKyselyDialect(options: never): ReturnType<LibSqlConnection["createKyselyDialect"]> {
    const hook = (this.options.onCreateConnection ?? this.config.get("onCreateConnection")) as ((connection: Raw) => Promise<void>) | undefined;
    let driver: KyselyDriver | undefined;
    let latest: Linked | undefined;
    // a connection that got SQLITE_BUSY at `begin` is replaced at once, under the transaction's own handle: the handle then runs on the new one
    this.options.onCreateConnection = async (connection: unknown): Promise<void> => {
      const linked = connection as Linked;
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
      const acquire = made.acquireConnection.bind(made);
      driver.acquireConnection = async (): Promise<Raw> => {
        const connection = await acquire();
        if (connection.broken !== true) {
          return connection;
        }
        await made.releaseConnection(connection);
        await made.destroy();
        await made.init();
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
