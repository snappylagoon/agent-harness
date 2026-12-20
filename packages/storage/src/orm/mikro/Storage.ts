/**
 * `MikroStorage`: `IStorage` over one MikroORM instance, whatever SQL driver is under it. A driver package
 * (`storage-mikro-libsql`, `storage-mikro-sqlite`, `storage-mikro-postgres`) opens the instance and says what the database can
 * do; this class is the rest: `createSchema`, distinct logical units (leasing one shared connection for synchronous drivers,
 * pooled connections for asynchronous drivers), `close`.
 */

import type { EntitySchema } from "@mikro-orm/core";
import type { MikroORM, SqlEntityManager } from "@mikro-orm/sql";

import { SystemClock } from "@agent-harness/core";
import type { ISessionUnitOfWork } from "@agent-harness/sessions";
import type { IEventLog } from "../../EventLog";
import type { INotificationRepository } from "../../Notifications";
import type { IWebhookStore } from "../../Webhooks";
import type { IStorage, StorageCapabilities, StorageOptions } from "../../Storage";
import { busy } from "./Begin";
import { ENTITIES } from "./Entities";
import { ensureOpenTurnIndex, missingHotIndexes } from "./Indexes";
import { SCHEMA_VERSION, SchemaTooNewError, addColumnStatements, parseSchemaPlan, readSchemaVersion, writeSchemaVersion } from "./SchemaVersion";
import type { SchemaChangePlan } from "./SchemaVersion";
import { ConnectionTransactions, MikroUnit } from "./Unit";
import type { Dialect, UnitMode } from "./Unit";
import { MikroSessionUnitOfWork } from "./UnitOfWork";

/** The entities every dialect hands to `MikroORM.init`, as the untyped schemas they are. */
export const ENTITY_SCHEMAS = ENTITIES as EntitySchema<any>[];
export { missingHotIndexes };

/** What a driver can replace in `MikroStorage`: the parts that only apply to its database. */
export type MikroHooks = {
  /** A file store's query-only ORM, on a separate connection with deferred transactions. */
  readonly reader?: MikroORM;
  /** Make the missing tables (the default is the SQLite family's catalogue read plus `schema.create`/`update`). */
  readonly createSchema?: (mikro: MikroORM, options: StorageOptions) => Promise<void>;
  /** The driver's event wake-up listener (`IStorage.eventWake`). */
  readonly eventWake?: (onWake: () => void, onState?: (listening: boolean) => void) => Promise<() => void>;
};

export class MikroStorage implements IStorage {
  readonly orm = "mikro";

  private readonly connectionTransactions = new ConnectionTransactions();
  private readonly readTransactions = new ConnectionTransactions();
  private closing: Promise<void> | undefined;
  readonly readOnlyUnit?: IStorage["readOnlyUnit"];

  private readonly dialect: Dialect;

  /** Set when the driver can listen for appended events. */
  readonly eventWake?: (onWake: () => void, onState?: (listening: boolean) => void) => Promise<() => void>;

  constructor(
    readonly database: string,
    readonly capabilities: StorageCapabilities,
    /** The MikroORM instance, for a test or a tool that wants to look under the adapter. */
    readonly mikro: MikroORM,
    private readonly options: StorageOptions,
    private readonly hooks: MikroHooks = {},
  ) {
    const reader = hooks.reader;
    if (reader !== undefined) {
      this.readOnlyUnit = async (label, mode = "snapshot") => this.makeUnit(
        reader, label, this.readTransactions, mode === "snapshot" ? "transaction" : "autocommit",
      );
    }
    this.dialect = database === "postgres" ? "postgres" : "sqlite";
    if (hooks.eventWake !== undefined) {
      this.eventWake = hooks.eventWake;
    }
    if (options.vectorIndex === "pgvector" && this.dialect !== "postgres") {
      throw new Error(`the pgvector index needs PostgreSQL; this store is ${database}`);
    }
  }

  /**
   * Create the tables that are not there yet. A driver may take it over (`hooks.createSchema`: PostgreSQL does it under an
   * advisory lock). By default it reads the catalogue first and writes nothing when every table is there (no lock taken:
   * several processes start on one file), makes them all in one go on an empty store, and otherwise adds the missing ones
   * (`schema.update` with `safe`: it never drops or narrows anything). Two processes that make the tables at once are fine: the
   * one that loses finds them there.
   */
  async createSchema(): Promise<void> {
    const versioned = this.dialect === "sqlite" && this.hooks.createSchema === undefined;
    const connection = this.mikro.em.getConnection();
    const stored = versioned ? await readSchemaVersion(connection) : null;
    if (stored !== null && stored > SCHEMA_VERSION && this.options.allowDowngrade !== true) {
      throw new SchemaTooNewError(stored, SCHEMA_VERSION);
    }
    await this.makeTables();
    if (versioned) {
      const indexes = await connection.execute<{ name: string }[]>("select name from sqlite_master where type = 'index'");
      const missing = missingHotIndexes(new Set(indexes.map(({ name }) => name)));
      if (missing.length > 0) {
        const unit = new MikroUnit(this.mikro.em.fork() as SqlEntityManager, this.options.clock, this.dialect, null, null, this.connectionTransactions);
        try {
          await unit.use(async (em) => {
            for (const statement of missing) await em.execute(statement);
          });
          await unit.commit();
        } finally {
          await unit.rollback();
        }
      }
    }
    if (versioned && (stored === null || stored < SCHEMA_VERSION)) {
      await writeSchemaVersion(connection, SCHEMA_VERSION, null, (this.options.clock ?? new SystemClock()).now().toISOString());
    }
    // the indexes after the tables, on a new store and on an old one (`Indexes.ts`); a store they do not fit is told, never refused
    await ensureOpenTurnIndex(this.mikro, {
      schema: this.options.schema ?? null,
      dialect: this.dialect,
      warn: this.options.warn ?? ((message) => console.warn(message)),
    });
  }

  private async makeTables(): Promise<void> {
    if (this.hooks.createSchema !== undefined) {
      await this.hooks.createSchema(this.mikro, this.options);
      return;
    }
    const wanted = ENTITY_SCHEMAS.map((entity) => entity.meta.tableName);
    const present = async (): Promise<Set<string>> => {
      const rows = await this.mikro.em.getConnection().execute<{ name: string }[]>("select name from sqlite_master where type = 'table'");
      return new Set(rows.map((row) => row.name));
    };
    const have = await present();
    const missing = wanted.filter((name) => !have.has(name));
    if (missing.length === 0) {
      await this.addMissingColumns();
      return;
    }
    try {
      await (missing.length === wanted.length ? this.mikro.schema.create() : this.mikro.schema.update({ safe: true }));
    } catch (error) {
      const now = await present();
      if (wanted.some((name) => !now.has(name))) {
        throw error;
      }
    }
  }

  /**
   * A store made by an older build has every table but not the columns a newer build added: reading or writing the entity then fails
   * with "no such column" (an "internal error" on the first turn). Add each missing column (the `add column` statements of the
   * safe update only: it never drops, narrows, renames or rebuilds a table). A column that is there already is not an error.
   */
  private async addMissingColumns(): Promise<void> {
    const connection = this.mikro.em.getConnection();
    const sql = await this.mikro.schema.getUpdateSchemaSQL({ safe: true, dropTables: false });
    for (const statement of addColumnStatements(sql)) {
      try {
        await connection.execute(statement);
      } catch (error) {
        if (!/duplicate column/i.test(String(error))) {
          throw error;
        }
      }
    }
  }

  /** What `createSchema` would change in this store, applying nothing (the SQLite family; empty on another database). */
  async planSchemaChanges(): Promise<SchemaChangePlan> {
    if (this.dialect !== "sqlite" || this.hooks.createSchema !== undefined) {
      return parseSchemaPlan(null, "", "");
    }
    const stored = await readSchemaVersion(this.mikro.em.getConnection());
    const safe = await this.mikro.schema.getUpdateSchemaSQL({ safe: true, dropTables: false });
    const full = await this.mikro.schema.getUpdateSchemaSQL({ safe: false, dropTables: false });
    return parseSchemaPlan(stored, safe, full);
  }

  async unitOfWork(label?: string): Promise<ISessionUnitOfWork> {
    return this.makeUnit(this.mikro, label, this.capabilities.concurrentUnits ? null : this.connectionTransactions);
  }

  private makeUnit(
    mikro: MikroORM, label: string | undefined, transactions: ConnectionTransactions | null, mode: UnitMode = "transaction",
  ): MikroSessionUnitOfWork {
    const fork = (): SqlEntityManager => mikro.em.fork() as SqlEntityManager;
    const unit = new MikroUnit(fork(), this.options.clock ?? new SystemClock(), this.dialect, this.options.schema ?? null,
      this.dialect === "postgres" ? fork : null, transactions, mode);
    if (label !== undefined) unit.label = label;
    return new MikroSessionUnitOfWork(
      unit,
      this.options.clock,
      this.options.vectorIndex === "pgvector" ? { pgvector: { approximate: (this.options.pgvectorDimensions ?? []).length > 0 } } : {},
    );
  }

  /** The event log on a unit of its own; its appends are committed by that unit's `commit()`. */
  async eventLog(): Promise<IEventLog> {
    return ((await this.unitOfWork()) as MikroSessionUnitOfWork).eventLog;
  }

  /** The notification inbox on a unit of its own. */
  async notifications(): Promise<INotificationRepository> {
    return ((await this.unitOfWork()) as MikroSessionUnitOfWork).notifications;
  }

  /** The webhook subscriptions and deliveries on a unit of their own. */
  async webhooks(): Promise<IWebhookStore> {
    return ((await this.unitOfWork()) as MikroSessionUnitOfWork).webhooks;
  }

  close(): Promise<void> {
    return this.closing ??= this.closeConnections();
  }

  private async closeConnections(): Promise<void> {
    try {
      if (this.hooks.reader !== undefined) {
        await this.hooks.reader.close(true);
      }
      // A caller can close a store with an unsettled write. Do not query through its held connection.
      if (this.hooks.reader !== undefined && this.connectionTransactions.current === null) {
        try {
          await this.mikro.em.getConnection().execute("PRAGMA optimize");
        } catch (error) {
          if (!busy(error)) throw error;
        }
      }
    } finally {
      await this.mikro.close(true);
    }
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.close();
  }
}
