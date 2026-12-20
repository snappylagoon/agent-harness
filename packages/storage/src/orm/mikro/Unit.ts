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
import { HostLogKind, HostLogLevel, HostLogThresholdMs, hostLog } from "@agent-harness/core/HostLog";
import { CONSTRAINT_PREFIX } from "./Columns";

export type MikroEntity = EntitySchema<any>;

/** A where clause in MikroORM's filter language (`{ state: "pending" }`, `{ depth: { $lte: 3 } }`): untyped here, the entities are runtime values. */
export type Where = Record<string, unknown>;

/** The SQL dialect under the entity manager: what the few raw statements and the row locks depend on. */
export type Dialect = "sqlite" | "postgres";

/** How a read holds its rows (PostgreSQL only; SQLite has one writer): `update` is `FOR UPDATE`, `skip` adds `SKIP LOCKED`. */
export type RowLock = "update" | "skip";

/** What a read may be asked: its order, its limit and offset, and the lock it holds. */
export type UnitMode = "transaction" | "autocommit";

export type ReadOptions = { readonly fields?: readonly string[]; readonly orderBy?: object; readonly limit?: number; readonly offset?: number; readonly lock?: RowLock };

type SettledEventLogStep<T> = { kind: "waiting"; settled: Promise<void> } | { kind: "complete"; value: T };

/** How long a unit waits for the connection lease (and a settlement) before it fails with `LeaseTimeoutError`. */
export const DEFAULT_LEASE_TIMEOUT_MS = 15_000;

/** What holds the connection lease: the label of the unit that took it and since when (a `performance.now()` value). */
export type LeaseHolder = { readonly label: string; readonly since: number };

/** A wait for the connection lease (or for a settlement) that ran out: names the unit that holds it and for how long. */
export class LeaseTimeoutError extends Error {
  readonly code = "lease_timeout";
  constructor(
    readonly waiter: string,
    readonly waitedMs: number,
    readonly holder: string | null,
    readonly heldMs: number | null,
  ) {
    super(
      `${waiter} waited ${Math.round(waitedMs)} ms for the database connection; ` +
        (holder === null ? "no unit holds it" : `held by "${holder}" for ${Math.round(heldMs ?? 0)} ms`),
    );
    this.name = "LeaseTimeoutError";
  }
}

/** A unit asked for the lease while a unit of the same flow holds it: the nested work would wait for itself. */
export class NestedLeaseError extends Error {
  readonly code = "nested_lease";
  constructor(readonly holder: string, readonly waiter: string) {
    super(`unit "${waiter}" asked for the connection lease while "${holder}" holds it in the same flow: nested work would wait for itself`);
    this.name = "NestedLeaseError";
  }
}

export type ConnectionTransactionsOptions = {
  /** How long `acquire` waits; default `DEFAULT_LEASE_TIMEOUT_MS`. 0 or less: no limit. */
  readonly timeoutMs?: number;
  /** After this long a held lease is logged by the watchdog; default `HostLogThresholdMs.LeaseHeld`. */
  readonly heldWarnMs?: number;
};

export const UNLABELLED_UNIT = "unlabelled";

/** A physical connection has one transaction owner, even when it serves many logical units. */
export class ConnectionTransactions {
  private readonly lock = new AsyncLock();
  private state: { readonly kind: "ready" } | { readonly kind: "failed"; readonly error: unknown } = { kind: "ready" };
  private holder: LeaseHolder | null = null;
  private waiting = 0;
  readonly timeoutMs: number;
  private readonly heldWarnMs: number;

  constructor(options: ConnectionTransactionsOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_LEASE_TIMEOUT_MS;
    this.heldWarnMs = options.heldWarnMs ?? HostLogThresholdMs.LeaseHeld;
  }

  fail(error: unknown): void { this.state = { kind: "failed", error }; }

  /** The unit that holds the lease now, or null. */
  get current(): LeaseHolder | null { return this.holder; }

  /** Fail fast when a unit holds the lease now. Call it from code that runs inside the flow of the holder. */
  assertNotHeld(waiter: string): void {
    const held = this.holder;
    if (held !== null) throw new NestedLeaseError(held.label, waiter);
  }

  /** The error for a wait that ran out now, naming the holder. */
  timeout(waiter: string, waitedMs: number): LeaseTimeoutError {
    const held = this.holder;
    return new LeaseTimeoutError(waiter, waitedMs, held?.label ?? null, held === null ? null : performance.now() - held.since);
  }

  /**
   * Take the lease. Waits at most `timeoutMs` (then `LeaseTimeoutError`, naming the holder) and leaves the queue when it gives up, so a
   * waiter that failed never takes the lease later. A lease held longer than `heldWarnMs` is logged by a watchdog while it is held
   * (it is only logged: the holder may be mid-statement, so a rollback from here is not provably safe).
   */
  async acquire(signal?: AbortSignal, label: string = UNLABELLED_UNIT): Promise<() => void> {
    signal?.throwIfAborted();
    const ended = deferred();
    const requested = performance.now();
    const blockedBy = this.holder?.label ?? null;
    this.waiting += 1;
    let gaveUp = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<() => void>((resolve, reject) => {
        const cancel = (): void => { gaveUp = true; reject(signal?.reason); };
        signal?.addEventListener("abort", cancel, { once: true });
        if (this.timeoutMs > 0) {
          timer = setTimeout(() => {
            gaveUp = true;
            const error = this.timeout(label, performance.now() - requested);
            hostLog(HostLogLevel.Error, HostLogKind.LeaseWait, { label, outcome: "timeout", waitedMs: Math.round(error.waitedMs), holder: error.holder, heldMs: error.heldMs === null ? null : Math.round(error.heldMs) });
            reject(error);
          }, this.timeoutMs);
        }
        void this.lock.run(async () => {
          if (gaveUp) return;
          signal?.throwIfAborted();
          if (this.state.kind === "failed") throw this.state.error;
          signal?.removeEventListener("abort", cancel);
          const granted = performance.now();
          const waitedMs = granted - requested;
          if (waitedMs >= HostLogThresholdMs.LeaseWait) {
            hostLog(HostLogLevel.Warn, HostLogKind.LeaseWait, { label, outcome: "granted", waitedMs: Math.round(waitedMs), holder: blockedBy });
          }
          const held: LeaseHolder = { label, since: granted };
          this.holder = held;
          const watchdog = setTimeout(() => {
            hostLog(HostLogLevel.Warn, HostLogKind.LeaseHeld, { label, phase: "still_held", heldMs: Math.round(performance.now() - granted), waiters: this.waiting });
          }, this.heldWarnMs);
          (watchdog as { unref?: () => void }).unref?.();
          ended.promise.then(() => {
            clearTimeout(watchdog);
            const heldMs = performance.now() - granted;
            if (heldMs >= this.heldWarnMs) {
              hostLog(HostLogLevel.Warn,HostLogKind.LeaseHeld, { label, phase: "released", heldMs: Math.round(heldMs) });
            }
          });
          if (timer !== undefined) clearTimeout(timer);
          resolve(() => ended.resolve());
          await ended.promise;
          if (this.holder === held) this.holder = null;
        }).catch(reject).finally(() => signal?.removeEventListener("abort", cancel));
      });
    } finally {
      this.waiting -= 1;
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}

type Transaction = { readonly kind: "idle" } | { readonly kind: "active"; readonly release: () => void; readonly startedAt: number };

export class MikroUnit {
  private transaction: Transaction = { kind: "idle" };

  /** Names this unit in the host log (lease waits, holds, slow transactions). Set it where the unit is opened. */
  label: string = UNLABELLED_UNIT;
  private statements = 0;

  /** The unit that holds this unit's connection lease now (this one or another), or null. It never takes the lease. */
  leaseHolder(): LeaseHolder | null { return this.connectionTransactions?.current ?? null; }

  /** True while THIS unit holds the connection lease (its transaction is begun). Always false on a store with a connection per unit. */
  holdsLease(): boolean { return this.connectionTransactions !== null && this.transaction.kind === "active"; }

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
    readonly schema: string | null = null,
    /** A new entity manager, for when the connection of the transaction is gone and the old one cannot be rolled back. */
    private readonly replacement: (() => SqlEntityManager) | null = null,
    private readonly connectionTransactions: ConnectionTransactions | null = null,
    private readonly mode: UnitMode = "transaction",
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
      const release = await this.connectionTransactions?.acquire(undefined, this.label) ?? (() => undefined);
      try {
        await this.manager.begin();
      } catch (error) {
        release();
        throw error;
      }
      this.statements = 0;
      this.transaction = { kind: "active", release, startedAt: performance.now() };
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
      const release = this.mode === "autocommit" ? await this.connectionTransactions?.acquire(undefined, this.label) : undefined;
      try {
        const em = this.mode === "autocommit" ? this.manager : await this.begun();
        this.statements += 1;
        return await work(em);
      } catch (error) {
        if (isBusy(error)) {
          hostLog(HostLogLevel.Warn, HostLogKind.SqlBusy, { phase: "statement", label: this.label, outcome: "abandoned" });
          await this.abandon();
        }
        throw error;
      } finally {
        release?.();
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
    await this.rollbackNow();
  }

  /** Whether statements have run since the last commit or rollback. */
  get open(): boolean {
    return this.transaction.kind === "active";
  }

  private settled(): void {
    const transaction = this.transaction;
    this.transaction = { kind: "idle" };
    if (transaction.kind === "active") {
      const ms = performance.now() - transaction.startedAt;
      if (ms >= HostLogThresholdMs.SlowTransaction) {
        hostLog(HostLogLevel.Warn, HostLogKind.SlowTransaction, { label: this.label, ms: Math.round(ms), statements: this.statements });
      }
      transaction.release();
    }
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
            const waitedFrom = performance.now();
            const limit = this.connectionTransactions?.timeoutMs ?? 0;
            const timer = limit > 0 ? setTimeout(() => {
              cleanup();
              const error = this.connectionTransactions?.timeout(`${this.label} (event log)`, performance.now() - waitedFrom)
                ?? new LeaseTimeoutError(`${this.label} (event log)`, limit, this.label, null);
              hostLog(HostLogLevel.Error, HostLogKind.LeaseWait, { label: this.label, outcome: "settle_timeout", waitedMs: Math.round(error.waitedMs), holder: error.holder });
              reject(error);
            }, limit) : undefined;
            const cleanup = (): void => {
              if (timer !== undefined) clearTimeout(timer);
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
        const lease = this.mode === "transaction" ? this.connectionTransactions : null;
        const operation = new MikroUnit(this.manager, this.clock, this.dialect, this.schema, this.replacement, lease, this.mode);
        operation.label = `${this.label} (event log)`;
        // Autocommit also waits for any reader snapshot on the same connection. Cancellation removes it from the lease queue.
        const releaseRead = this.mode === "autocommit" ? await this.connectionTransactions?.acquire(signal, operation.label) : undefined;
        try {
          signal?.throwIfAborted();
          // A canceled reader must leave the connection queue without beginning a transaction later.
          if (this.mode === "transaction" && this.connectionTransactions !== null) {
            const release = await this.connectionTransactions.acquire(signal, operation.label);
            try {
              signal?.throwIfAborted();
              await operation.manager.begin();
              operation.transaction = { kind: "active", release, startedAt: performance.now() };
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
          releaseRead?.();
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
    await this.exclusive(async () => await this.rollbackNow());
  }

  /** Called with the unit queue held, including busy-error recovery: one owner for every rollback boundary. */
  private async rollbackNow(): Promise<void> {
    try {
      if (this.open) {
        try {
          await this.manager.rollback();
        } catch (error) {
          // the connection that held the transaction is gone (the server ended it): the transaction died with it, and the
          // entity manager still thinks it has one, so the unit goes on with a new one
          if (this.replacement === null) {
            // A failed rollback leaves the physical connection uncertain. Refuse later owners instead of reusing it.
            this.connectionTransactions?.fail(error);
            throw error;
          }
          this.manager = this.replacement();
        }
      }
    } finally {
      this.settled();
      this.afterCommitQueue = [];
      this.manager.clear();
      this.remembered.clear();
      this.releaseSettlementWaiters();
    }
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

  /** Hydrate raw SQL rows with the same column types as an ORM find, in a short-lived identity map. */
  async selectRows<T>(
    entity: MikroEntity, sql: string, params: readonly unknown[], extraColumn?: string,
  ): Promise<T[]> {
    return await this.use(async (em) => {
      const rows = await em.execute<Record<string, unknown>[]>(sql, [...params]);
      const mapper = em.fork();
      try {
        return rows.map((row) => {
          if (extraColumn === undefined) return plain<T>(mapper.map(entity, row));
          const { [extraColumn]: value, ...columns } = row;
          return { ...plain<object>(mapper.map(entity, columns)), [extraColumn]: value } as T;
        });
      } finally {
        mapper.clear();
      }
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
