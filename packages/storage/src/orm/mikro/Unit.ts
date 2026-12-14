/**
 * `MikroUnit`: the one transaction every repository of a `MikroSessionUnitOfWork` shares, over one MikroORM entity manager.
 *
 * The contract: a transaction begins lazily at the first statement, ends at `commit` or `rollback`, and a statement after it
 * begins the next. SQLite and libSQL units lease their shared connection until settlement; PostgreSQL units lease a pooled
 * connection. Each logical unit owns its transaction, remembered records and commit hooks.
 *
 * What differs is what MikroORM brings, and what this class takes away on purpose:
 *
 * - **No identity map is used.** `em.find` normally returns the one managed instance of a row and keeps it; a second read in
 *   the same unit would show a stale copy, and an atomic `UPDATE` would not show on it. Every read here passes
 *   `disableIdentityMap`, so it makes fresh instances nobody tracks, which `plain` copies to plain objects. Nothing is
 *   managed, so `flush` has nothing to write and a changed record is stored only by `save`.
 * - **No change tracking and no `flush`.** Writes are `em.insert` (one `INSERT`) and `em.nativeUpdate` (one `UPDATE ... WHERE`,
 *   whose count says whether the statement won). The ORM is the column mapper (custom types), the schema and the query
 *   builder; the unit of work, the part that makes an ORM an ORM, is ours.
 * - The entity manager is cleared at the end of every transaction, as a last guard.
 */

import { LockMode, type EntitySchema } from "@mikro-orm/core";
import type { SqlEntityManager } from "@mikro-orm/sql";

import { AsyncLock, deferred, type IClock, SystemClock } from "@agent-harness/core";
import { CONSTRAINT_PREFIX } from "./Columns";

export type MikroEntity = EntitySchema<any>;

/** A where clause in MikroORM's filter language (`{ state: "pending" }`, `{ depth: { $lte: 3 } }`): untyped here, the entities are runtime values. */
export type Where = Record<string, unknown>;

/** The SQL dialect under the entity manager: what the few raw statements and the row locks depend on. */
export type Dialect = "sqlite" | "postgres";

/** How a read holds its rows (PostgreSQL only; SQLite has one writer): `update` is `FOR UPDATE`, `skip` adds `SKIP LOCKED`. */
export type RowLock = "update" | "skip";

/** What a read may be asked: its order, its limit and offset, and the lock it holds. */
export type ReadOptions = { readonly orderBy?: object; readonly limit?: number; readonly offset?: number; readonly lock?: RowLock };

type SettledEventLogStep<T> = { kind: "waiting"; settled: Promise<void> } | { kind: "complete"; value: T };

/** A physical connection has one transaction owner, even when it serves many logical units. */
export class ConnectionTransactions {
  private readonly lock = new AsyncLock();
  private state: { readonly kind: "ready" } | { readonly kind: "failed"; readonly error: unknown } = { kind: "ready" };

  fail(error: unknown): void { this.state = { kind: "failed", error }; }

  async acquire(signal?: AbortSignal): Promise<() => void> {
    signal?.throwIfAborted();
    const ended = deferred();
    return await new Promise<() => void>((resolve, reject) => {
      const cancel = (): void => reject(signal?.reason);
      signal?.addEventListener("abort", cancel, { once: true });
      void this.lock.run(async () => {
        signal?.throwIfAborted();
        if (this.state.kind === "failed") throw this.state.error;
        signal?.removeEventListener("abort", cancel);
        resolve(() => ended.resolve());
        await ended.promise;
      }).catch(reject).finally(() => signal?.removeEventListener("abort", cancel));
    });
  }
}

type Transaction = { readonly kind: "idle" } | { readonly kind: "active"; readonly release: () => void };

export class MikroUnit {
  private transaction: Transaction = { kind: "idle" };

  /** Weakly held across commits (a rollback drops them): an atomic write refreshes records loaded by this unit. */
  private readonly remembered = new Map<string, WeakRef<object>[]>();

  private sweepAt = 1000;

  /** Callbacks to run once after the next successful commit; a rollback (and so a dispose) drops them. */
  private afterCommitQueue: (() => void)[] = [];
  private readonly settlementWaiters = new Set<() => void>();

  constructor(
    private manager: SqlEntityManager,
    readonly clock: IClock = new SystemClock(),
    readonly dialect: Dialect = "sqlite",
    /** The PostgreSQL schema the tables are in: MikroORM qualifies its own statements, the raw ones find it by `search_path`. */
    private readonly schema: string | null = null,
    /** A new entity manager, for when the connection of the transaction is gone and the old one cannot be rolled back. */
    private readonly replacement: (() => SqlEntityManager) | null = null,
    private readonly connectionTransactions: ConnectionTransactions | null = null,
  ) {}

  /** Whether row locks mean anything here: PostgreSQL has many writers, SQLite one. */
  get locking(): boolean {
    return this.dialect === "postgres";
  }

  /** The locking clause to end a raw select with (`of` names the table of a join whose rows are locked), or nothing. */
  lockClause(lock: RowLock | "key-share", of?: string): string {
    if (!this.locking) {
      return "";
    }
    const target = of === undefined ? "" : ` of ${of}`;
    return lock === "update" ? ` for update${target}` : lock === "skip" ? ` for update${target} skip locked` : ` for key share${target} skip locked`;
  }

  /** Statements and settlement of this logical unit run one at a time. */
  private tail: Promise<unknown> = Promise.resolve();

  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.tail.then(work, work);
    this.tail = run.catch(() => undefined);
    return run;
  }

  /** The entity manager, inside the unit's transaction (begun now if it is not yet). Call only with the turn held. */
  private async begun(): Promise<SqlEntityManager> {
    if (!this.open) {
      const release = await this.connectionTransactions?.acquire() ?? (() => undefined);
      try {
        await this.manager.begin();
      } catch (error) {
        release();
        throw error;
      }
      this.transaction = { kind: "active", release };
      if (this.schema !== null) {
        // for this transaction only, so it cannot leak into the pool
        await this.manager.execute(`set local search_path to "${this.schema.replaceAll('"', '""')}"`, [], "run");
      }
    }
    return this.manager;
  }

  /**
   * `work` on the entity manager, inside the unit's transaction, alone: no commit or other statement of this unit runs between
   * its start and its end (a synchronous driver cannot be interleaved like that, so neither may this).
   */
  async use<T>(work: (em: SqlEntityManager) => Promise<T>): Promise<T> {
    return await this.exclusive(async () => {
      try {
        return await work(await this.begun());
      } catch (error) {
        if (isBusy(error)) {
          await this.abandon();
        }
        throw error;
      }
    });
  }

  /**
   * End the transaction after SQLite said it is busy. A statement that got SQLITE_BUSY could not take the write lock, so this
   * transaction has written nothing (one that had written already holds the lock): rolling it back loses nothing. It has to be
   * done, because libSQL's driver leaves the failed statement in progress and the unit's next COMMIT would be refused
   * ("cannot commit transaction - SQL statements in progress"). The next statement begins a transaction on a fresh snapshot.
   */
  private async abandon(): Promise<void> {
    if (this.open) {
      try {
        await this.manager.rollback();
      } catch {
        // the engine may have ended it already
      } finally {
        this.settled();
      }
    }
    this.manager.clear();
    this.afterCommitQueue = [];
    this.releaseSettlementWaiters();
  }

  /** Whether statements have run since the last commit or rollback. */
  get open(): boolean {
    return this.transaction.kind === "active";
  }

  private settled(): void {
    const transaction = this.transaction;
    this.transaction = { kind: "idle" };
    if (transaction.kind === "active") transaction.release();
  }

  /** Mikro's identity map: always empty here, which a scenario checks. */
  get managed(): number {
    return this.manager.getUnitOfWork().getIdentityMap().keys().length;
  }

  now(): Date {
    return this.clock.now();
  }

  /** Runs `fn` after the unit's next successful commit; never after a rollback. */
  afterCommit(fn: () => void): void {
    this.afterCommitQueue.push(fn);
  }

  /** One short event-log transaction, never joined to or interleaved with caller-owned work. */
  async withSettledEventLog<T>(work: (unit: MikroUnit) => Promise<T>, signal?: AbortSignal): Promise<T> {
    while (true) {
      const step = await this.exclusive(async (): Promise<SettledEventLogStep<T>> => {
        signal?.throwIfAborted();
        if (this.open) {
          const settled = new Promise<void>((resolve, reject) => {
            const cleanup = (): void => {
              this.settlementWaiters.delete(done);
              signal?.removeEventListener("abort", cancel);
            };
            const done = (): void => { cleanup(); resolve(); };
            const cancel = (): void => { cleanup(); reject(signal?.reason); };
            this.settlementWaiters.add(done);
            signal?.addEventListener("abort", cancel, { once: true });
          });
          return { kind: "waiting", settled };
        }
        // The parent's queue stays held, but the operation's own statements use its own queue. No nested acquisition.
        const operation = new MikroUnit(this.manager, this.clock, this.dialect, this.schema, this.replacement, this.connectionTransactions);
        try {
          // A canceled reader must leave the connection queue without beginning a transaction later.
          if (this.connectionTransactions !== null) {
            const release = await this.connectionTransactions.acquire(signal);
            try {
              signal?.throwIfAborted();
              await operation.manager.begin();
              operation.transaction = { kind: "active", release };
            } catch (error) {
              release();
              throw error;
            }
          }
          const value = await work(operation);
          signal?.throwIfAborted();
          await operation.commit();
          return { kind: "complete", value };
        } catch (error) {
          await operation.rollback();
          throw error;
        } finally {
          // A lost PostgreSQL connection may have replaced the operation's manager.
          this.manager = operation.manager;
        }
      });
      if (step.kind === "complete") return step.value;
      await step.settled; // The writer's commit/rollback must be able to acquire the parent queue.
    }
  }

  private releaseSettlementWaiters(): void {
    for (const done of [...this.settlementWaiters]) done();
  }

  async commit(): Promise<void> {
    let hooks: (() => void)[] = [];
    await this.exclusive(async () => {
      if (this.open) {
        await this.manager.commit();
        this.settled();
      }
      this.manager.clear();
      hooks = this.afterCommitQueue;
      this.afterCommitQueue = [];
      this.releaseSettlementWaiters();
    });
    for (const hook of hooks) {
      try {
        hook();
      } catch {
        // a hook must not fail a commit that already happened
      }
    }
  }

  async rollback(): Promise<void> {
    await this.exclusive(async () => {
      if (this.open) {
        try {
          await this.manager.rollback();
        } catch (error) {
          // the connection that held the transaction is gone (the server ended it): the transaction died with it, and the
          // entity manager still thinks it has one, so the unit goes on with a new one
          if (this.replacement === null) {
            // A failed rollback leaves the physical connection uncertain. Refuse later owners instead of reusing it.
            this.connectionTransactions?.fail(error);
            this.settled();
            this.afterCommitQueue = [];
            this.remembered.clear();
            this.releaseSettlementWaiters();
            throw error;
          }
          this.manager = this.replacement();
        }
        this.settled();
      }
      this.afterCommitQueue = [];
      this.manager.clear();
      this.remembered.clear();
      this.releaseSettlementWaiters();
    });
  }

  /**
   * Keep `record` as what this unit last handed out for `(kind, id)`, so an atomic statement's write can show on it: the
   * ports promise "the loaded turn, if there is one, shows the claim" (what a SQLAlchemy identity map does). The unit's own
   * small identity map of plain objects, the one thing of the ORM's that the ports need and the ORM's own cannot give.
   */
  remember<T extends object>(kind: string, id: string, record: T): T {
    // every instance handed out is kept, not only the last: two flows that load one row (a turn running, and a request that reads it)
    // each hold a copy, and an atomic statement's write must show on both, or the stale one overwrites it at its next `save`
    const key = `${kind}:${id}`;
    const live = (this.remembered.get(key) ?? []).filter((ref) => ref.deref() !== undefined);
    if (!live.some((ref) => ref.deref() === record)) {
      live.push(new WeakRef(record));
    }
    this.remembered.set(key, live);
    if (this.remembered.size > this.sweepAt) {
      for (const [other, refs] of this.remembered) {
        if (!refs.some((ref) => ref.deref() !== undefined)) {
          this.remembered.delete(other);
        }
      }
      this.sweepAt = Math.max(1000, this.remembered.size * 2);
    }
    return record;
  }

  /** Make the remembered record for `(kind, id)`, if any, show `fresh`: the row as the database holds it now. */
  refresh(kind: string, id: string, fresh: object | null): void {
    if (fresh === null) {
      return;
    }
    for (const ref of this.remembered.get(`${kind}:${id}`) ?? []) {
      const held = ref.deref();
      if (held !== undefined) {
        Object.assign(held, fresh);
      }
    }
  }

  // ── statements: records in, records out, no entity in between ─────────────────────────────────────────────────────────

  async rows<T>(entity: MikroEntity, where: Where, options: ReadOptions = {}): Promise<T[]> {
    const { lock, ...query } = options;
    const held = lock === undefined || !this.locking ? {} : { lockMode: lock === "update" ? LockMode.PESSIMISTIC_WRITE : LockMode.PESSIMISTIC_PARTIAL_WRITE };
    return await this.use(async (em) => {
      const found = await em.find(entity, where as never, { ...query, ...held, disableIdentityMap: true } as never);
      return found.map((one) => plain<T>(one));
    });
  }

  async one<T>(entity: MikroEntity, where: Where, lock?: RowLock): Promise<T | null> {
    const found = await this.rows<T>(entity, where, { limit: 1, ...(lock === undefined ? {} : { lock }) });
    return found[0] ?? null;
  }

  async count(entity: MikroEntity, where: Where): Promise<number> {
    return await this.use(async (em) => await em.count(entity, where as never));
  }

  /** One `INSERT` of the record as it is. */
  async insert(entity: MikroEntity, record: object): Promise<void> {
    await this.use(async (em) => {
      await em.insert(entity, record as never);
    });
  }

  /** One `UPDATE ... WHERE`: how many rows it changed. */
  async update(entity: MikroEntity, where: Where, data: object): Promise<number> {
    return await this.use(async (em) => await em.nativeUpdate(entity, where as never, data as never));
  }

  /**
   * A conditional `UPDATE ... WHERE` that decides a race (`claim`, `finish`, `close` ...): how many rows it changed, and 0 for the
   * loser. On SQLite a unit whose read snapshot went stale because another connection committed first does not get a count of
   * 0 but a write error (`SQLITE_BUSY_SNAPSHOT`, or `SQLITE_BUSY` where the lock is held): that is the same loss, and the ports
   * promise the loser `false`, so it is a 0 here (docs/specs/STORAGE_PORT_CONTRACT.md, item 1). Every other error is raised.
   */
  async race(entity: MikroEntity, where: Where, data: object): Promise<number> {
    try {
      return await this.update(entity, where, data);
    } catch (error) {
      if (isBusy(error)) {
        return 0;
      }
      throw error;
    }
  }

  async delete(entity: MikroEntity, where: Where): Promise<number> {
    return await this.use(async (em) => await em.nativeDelete(entity, where as never));
  }
}

/** An entity instance as the plain object the port returns: its own data properties, nothing of the ORM's. */
export function plain<T>(entity: object): T {
  const record: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(entity)) {
    if (!key.startsWith(CONSTRAINT_PREFIX)) {
      record[key] = value;
    }
  }
  return record as T;
}

/** Whether `error` is SQLite saying another connection holds the database or changed it under this transaction. */
export function isBusy(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && /^SQLITE_BUSY/.test(code)) {
      return true;
    }
  }
  return false;
}
