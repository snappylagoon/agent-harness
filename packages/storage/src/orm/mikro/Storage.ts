
import type { EntitySchema } from "@mikro-orm/core";
import type { MikroORM, SqlEntityManager } from "@mikro-orm/sql";

import { SystemClock } from "@agent-harness/core";
import { CounterName, registerCounter } from "@agent-harness/core/Counters";
import type { ISessionUnitOfWork } from "@agent-harness/sessions";
import type { IEventLog } from "../../EventLog";
import type { INotificationRepository } from "../../Notifications";
import type { IWebhookStore } from "../../Webhooks";
import type { IStorage, StorageCapabilities, StorageOptions } from "../../Storage";
import { busy } from "./Begin";
import { ENTITIES } from "./Entities";
import { ensureOpenTurnIndex, missingHotIndexes } from "./Indexes";
import { migrateAppliedSeq, migrateTurnSummaries, migrateTurnSummariesPostgres } from "./Migrations";
import { SCHEMA_VERSION, SchemaTooNewError, addColumnStatements, parseSchemaPlan, readSchemaVersion, writeSchemaVersion } from "./SchemaVersion";
import type { SchemaChangePlan } from "./SchemaVersion";
import { ConnectionTransactions, MikroUnit } from "./Unit";
import type { BusyContext } from "./Begin";
import { UpkeepAction, UpkeepPhase, UpkeepScheduler } from "./Upkeep";
import type { Dialect, UnitMode } from "./Unit";
import { migrateIssueLabels } from "./repositories/Labels";
import { MikroSessionUnitOfWork } from "./UnitOfWork";

export const ENTITY_SCHEMAS = ENTITIES as EntitySchema<any>[];
export { missingHotIndexes, migrateTurnSummariesPostgres };

export type MikroHooks = {
  readonly reader?: MikroORM;
  /** The `sql_busy` context the drivers gave the writer connection; the storage fills in what it knows. */
  readonly busy?: BusyContext;
  readonly createSchema?: (mikro: MikroORM, options: StorageOptions) => Promise<void>;
  readonly eventWake?: (onWake: () => void, onState?: (listening: boolean) => void) => Promise<() => void>;
};

export class MikroStorage implements IStorage {
  readonly orm = "mikro";

  private readonly connectionTransactions = new ConnectionTransactions();
  private readonly readTransactions = new ConnectionTransactions();
  private closing: Promise<void> | undefined;
  private readonly stopLeaseCounter: () => void;
  private upkeep: UpkeepScheduler | undefined;
  readonly readOnlyUnit?: IStorage["readOnlyUnit"];

  private readonly dialect: Dialect;

  readonly eventWake?: (onWake: () => void, onState?: (listening: boolean) => void) => Promise<() => void>;

  constructor(
    readonly database: string,
    readonly capabilities: StorageCapabilities,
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
    this.stopLeaseCounter = registerCounter(CounterName.LeaseAcquisitions, () => this.connectionTransactions.acquisitions + this.readTransactions.acquisitions);
    this.dialect = database === "postgres" ? "postgres" : "sqlite";
    if (hooks.busy !== undefined) {
      hooks.busy.holder = () => {
        const held = this.connectionTransactions.current;
        if (held === null) return null;
        const heldMs = performance.now() - held.since;
        const sqlMs = Math.min(held.sqlMs, heldMs);
        return { label: held.label, heldMs, sqlMs, awaitMs: heldMs - sqlMs };
      };
      hooks.busy.upkeepRunning = () => this.upkeep?.phase === UpkeepPhase.Running;
    }
    if (hooks.eventWake !== undefined) {
      this.eventWake = hooks.eventWake;
    }
    if (options.vectorIndex === "pgvector" && this.dialect !== "postgres") {
      throw new Error(`the pgvector index needs PostgreSQL; this store is ${database}`);
    }
  }

  async createSchema(): Promise<void> {
    const versioned = this.dialect === "sqlite" && this.hooks.createSchema === undefined;
    const connection = this.mikro.em.getConnection();
    const stored = versioned ? await readSchemaVersion(connection) : null;
    if (stored !== null && stored > SCHEMA_VERSION && this.options.allowDowngrade !== true) {
      throw new SchemaTooNewError(stored, SCHEMA_VERSION);
    }
    if (versioned) {
      await migrateTurnSummaries(connection);
    }
    await this.makeTables();
    if (versioned) {
      await migrateAppliedSeq(connection);
    }
    const labelsUnit = new MikroUnit(this.mikro.em.fork() as SqlEntityManager, this.options.clock ?? new SystemClock(), this.dialect, this.options.schema ?? null, null, this.connectionTransactions);
    try {
      await migrateIssueLabels(labelsUnit);
      await labelsUnit.commit();
    } finally {
      await labelsUnit.rollback();
    }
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
    await ensureOpenTurnIndex(this.mikro, {
      schema: this.options.schema ?? null,
      dialect: this.dialect,
      warn: this.options.warn ?? ((message) => console.warn(message)),
    });
    this.startUpkeep();
  }

  private startUpkeep(): void {
    if (this.hooks.reader === undefined || this.dialect !== "sqlite" || this.upkeep !== undefined || this.closing !== undefined) return;
    this.upkeep = new UpkeepScheduler({
      writer: this.connectionTransactions,
      reader: this.readTransactions,
      run: (action) => this.runUpkeep(action),
    });
    this.upkeep.start();
  }

  private async runUpkeep(action: Exclude<UpkeepAction, "none">): Promise<Record<string, unknown>> {
    const connection = this.mikro.em.getConnection();
    if (action === UpkeepAction.Optimize) {
      await connection.execute("PRAGMA optimize");
      return {};
    }
    const mode = action === UpkeepAction.CheckpointTruncate ? "TRUNCATE" : "PASSIVE";
    const row = (await connection.execute<Record<string, unknown>[]>(`PRAGMA wal_checkpoint(${mode})`))[0] ?? {};
    return { busy: row.busy, log: row.log, checkpointed: row.checkpointed };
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

  async eventLog(): Promise<IEventLog> {
    return ((await this.unitOfWork()) as MikroSessionUnitOfWork).eventLog;
  }

  async notifications(): Promise<INotificationRepository> {
    return ((await this.unitOfWork()) as MikroSessionUnitOfWork).notifications;
  }

  async webhooks(): Promise<IWebhookStore> {
    return ((await this.unitOfWork()) as MikroSessionUnitOfWork).webhooks;
  }

  close(): Promise<void> {
    return this.closing ??= this.closeConnections();
  }

  private async closeConnections(): Promise<void> {
    this.stopLeaseCounter();
    try {
      await this.upkeep?.stop();
      if (this.hooks.reader !== undefined) {
        await this.hooks.reader.close(true);
      }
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
