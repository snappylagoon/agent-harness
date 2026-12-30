
import { AsyncLocalStorage } from "node:async_hooks";

import { LockMode, type EntitySchema } from "@mikro-orm/core";
import type { SqlEntityManager } from "@mikro-orm/sql";

import { AsyncLock, deferred, type IClock, SystemClock } from "@agent-harness/core";
import { HostLogKind, HostLogLevel, HostLogThresholdMs, hostLog } from "@agent-harness/core/HostLog";
import { registerLeaseProbe } from "@agent-harness/core/LeaseGuard";
import { CONSTRAINT_PREFIX } from "./Columns";

export type MikroEntity = EntitySchema<any>;

export type Where = Record<string, unknown>;

export type Dialect = "sqlite" | "postgres";

export type RowLock = "update" | "skip";

export type UnitMode = "transaction" | "autocommit";

export type ReadOptions = { readonly fields?: readonly string[]; readonly orderBy?: object; readonly limit?: number; readonly offset?: number; readonly lock?: RowLock };

type SettledEventLogStep<T> = { kind: "waiting"; settled: Promise<void> } | { kind: "complete"; value: T };

export const DEFAULT_LEASE_TIMEOUT_MS = 15_000;

/** One hold of the lease. `sqlMs` is the wall time spent inside statements during the hold; the rest of the hold is time awaiting other work. */
export type LeaseHolder = { readonly label: string; readonly since: number; sqlMs: number };

const holdSplit = (held: LeaseHolder, heldMs: number): { sqlMs: number; awaitMs: number } => {
  const sqlMs = Math.min(held.sqlMs, heldMs);
  return { sqlMs: Math.round(sqlMs), awaitMs: Math.round(heldMs - sqlMs) };
};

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

export class NestedLeaseError extends Error {
  readonly code = "nested_lease";
  constructor(readonly holder: string, readonly waiter: string) {
    super(`unit "${waiter}" asked for the connection lease while "${holder}" holds it in the same flow: nested work would wait for itself`);
    this.name = "NestedLeaseError";
  }
}

/** How long a nested lease request waits in normal mode before it fails with NestedLeaseError. */
export const NESTED_LEASE_GRACE_MS = 2_000;

/** The lease of one flow: set in the async context of the code that opened a unit, live while the unit's transaction is active. */
/** `lease`: the lease the flow holds. A flow that holds the write lease may ask the separate read lease (another connection): that wait ends. */
export type FlowToken = { readonly label: string; readonly lease?: ConnectionTransactions | null; held: boolean; released: boolean };

const leaseFlow = new AsyncLocalStorage<FlowToken | undefined>();

let strictNestedLease = false;

/** Developers and tests: a nested lease request throws NestedLeaseError at once instead of logging and waiting a grace. */
export function setStrictNestedLease(strict: boolean): void { strictNestedLease = strict; }

/** Runs `fn` with the lease context cleared: work started from inside a unit that may legitimately wait for the unit to end. */
export function runDetached<T>(fn: () => T): T { return leaseFlow.run(undefined, fn); }

/** The token of the flow if it holds the lease now (a snapshot taken at the call; `released` stays live). */
const heldFlow = (): FlowToken | undefined => {
  const token = leaseFlow.getStore();
  return token !== undefined && token.held && !token.released ? token : undefined;
};

registerLeaseProbe(() => { const token = heldFlow(); return token === undefined ? null : { label: token.label }; });

export type ConnectionTransactionsOptions = {
  readonly timeoutMs?: number;
  readonly heldWarnMs?: number;
  /** Overrides the module switch (setStrictNestedLease) for this lease. */
  readonly strict?: boolean;
  readonly nestedGraceMs?: number;
};

export const UNLABELLED_UNIT = "unlabelled";
const MAX_COUNTED_LABELS = 64;

export class ConnectionTransactions {
  private readonly lock = new AsyncLock();
  private state: { readonly kind: "ready" } | { readonly kind: "failed"; readonly error: unknown } = { kind: "ready" };
  private holder: LeaseHolder | null = null;
  private lastYield = performance.now();
  private waiting = 0;
  private granted = 0;
  private readonly grantedByLabel = new Map<string, number>();
  readonly timeoutMs: number;
  private readonly heldWarnMs: number;
  private readonly strict: boolean | undefined;
  private readonly nestedGraceMs: number;

  constructor(options: ConnectionTransactionsOptions = {}) {
    this.strict = options.strict;
    this.nestedGraceMs = options.nestedGraceMs ?? NESTED_LEASE_GRACE_MS;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_LEASE_TIMEOUT_MS;
    this.heldWarnMs = options.heldWarnMs ?? HostLogThresholdMs.LeaseHeld;
  }

  /** Count of lease grants since the start (monotonic). */
  get acquisitions(): number { return this.granted; }

  /** Grants per unit label; at most MAX_COUNTED_LABELS labels, the rest count under the unlabelled name. */
  acquisitionsByLabel(): ReadonlyMap<string, number> { return new Map(this.grantedByLabel); }

  private countGrant(label: string): void {
    this.granted += 1;
    const key = this.grantedByLabel.has(label) || this.grantedByLabel.size < MAX_COUNTED_LABELS ? label : UNLABELLED_UNIT;
    this.grantedByLabel.set(key, (this.grantedByLabel.get(key) ?? 0) + 1);
  }

  fail(error: unknown): void { this.state = { kind: "failed", error }; }

  get current(): LeaseHolder | null { return this.holder; }

  /** Units waiting for the lease now. */
  get waiters(): number { return this.waiting; }

  timeout(waiter: string, waitedMs: number): LeaseTimeoutError {
    const held = this.holder;
    return new LeaseTimeoutError(waiter, waitedMs, held?.label ?? null, held === null ? null : performance.now() - held.since);
  }

  /** `outer`: the token of the flow that asks, when that flow already holds a lease (a nested request). */
  async acquire(signal?: AbortSignal, label: string = UNLABELLED_UNIT, outer?: FlowToken): Promise<() => void> {
    signal?.throwIfAborted();
    let nested: NestedLeaseError | null = null;
    if (outer !== undefined && !outer.released && (outer.lease === undefined || outer.lease === this)) {
      nested = new NestedLeaseError(outer.label, label);
      if (this.strict ?? strictNestedLease) throw nested;
      hostLog(HostLogLevel.Warn, HostLogKind.NestedLease, { holder: outer.label, waiter: label, stack: nested.stack ?? null });
    }
    const ended = deferred();
    const requested = performance.now();
    const blocker = this.holder;
    const blockedBy = blocker?.label ?? null;
    this.waiting += 1;
    let gaveUp = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await new Promise<() => void>((resolve, reject) => {
        const cancel = (): void => { gaveUp = true; reject(signal?.reason); };
        signal?.addEventListener("abort", cancel, { once: true });
        if (nested !== null) {
          timer = setTimeout(() => { gaveUp = true; reject(nested); }, this.nestedGraceMs);
        } else if (this.timeoutMs > 0) {
          timer = setTimeout(() => {
            gaveUp = true;
            const error = this.timeout(label, performance.now() - requested);
            hostLog(HostLogLevel.Error, HostLogKind.LeaseWait, { label, outcome: "timeout", waitedMs: Math.round(error.waitedMs), holder: error.holder, heldMs: error.heldMs === null ? null : Math.round(error.heldMs), holderHeldMs: error.heldMs === null ? null : Math.round(error.heldMs) });
            reject(error);
          }, this.timeoutMs);
        }
        void this.lock.run(async () => {
          if (gaveUp) return;
          // Synchronous drivers can hand off a busy connection indefinitely in
          // microtasks. Yield between transactions, never inside a lease.
          if ((blocker !== null || this.waiting > 1) && performance.now() - this.lastYield >= 12) {
            await new Promise<void>((resume) => setTimeout(resume, 0));
            this.lastYield = performance.now();
            if (gaveUp) return;
          }
          signal?.throwIfAborted();
          if (this.state.kind === "failed") throw this.state.error;
          signal?.removeEventListener("abort", cancel);
          this.countGrant(label);
          const granted = performance.now();
          const waitedMs = granted - requested;
          if (waitedMs >= HostLogThresholdMs.LeaseWait) {
            hostLog(HostLogLevel.Warn, HostLogKind.LeaseWait, { label, outcome: "granted", waitedMs: Math.round(waitedMs), holder: blockedBy, holderHeldMs: blocker === null ? null : Math.round(granted - blocker.since) });
          }
          const held: LeaseHolder = { label, since: granted, sqlMs: 0 };
          this.holder = held;
          const watchdog = setTimeout(() => {
            hostLog(HostLogLevel.Warn, HostLogKind.LeaseHeld, { label, phase: "still_held", heldMs: Math.round(performance.now() - granted), ...holdSplit(held, performance.now() - granted), waiters: this.waiting });
          }, this.heldWarnMs);
          (watchdog as { unref?: () => void }).unref?.();
          ended.promise.then(() => {
            clearTimeout(watchdog);
            const heldMs = performance.now() - granted;
            if (heldMs >= this.heldWarnMs) {
              hostLog(HostLogLevel.Warn,HostLogKind.LeaseHeld, { label, phase: "released", heldMs: Math.round(heldMs), ...holdSplit(held, heldMs) });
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
  private flow: FlowToken | null = null;

  label: string = UNLABELLED_UNIT;
  private statements = 0;

  leaseHolder(): LeaseHolder | null { return this.connectionTransactions?.current ?? null; }

  holdsLease(): boolean { return this.connectionTransactions !== null && this.transaction.kind === "active"; }

  private readonly remembered = new Map<string, WeakRef<object>[]>();

  private sweepAt = 1000;

  private afterCommitQueue: (() => void)[] = [];
  private readonly settlementWaiters = new Set<() => void>();

  constructor(
    private manager: SqlEntityManager,
    readonly clock: IClock = new SystemClock(),
    readonly dialect: Dialect = "sqlite",
    readonly schema: string | null = null,
    private readonly replacement: (() => SqlEntityManager) | null = null,
    private readonly connectionTransactions: ConnectionTransactions | null = null,
    private readonly mode: UnitMode = "transaction",
  ) {}

  get locking(): boolean {
    return this.dialect === "postgres";
  }

  lockClause(lock: RowLock | "key-share", of?: string): string {
    if (!this.locking) {
      return "";
    }
    const target = of === undefined ? "" : ` of ${of}`;
    return lock === "update" ? ` for update${target}` : lock === "skip" ? ` for update${target} skip locked` : ` for key share${target} skip locked`;
  }

  private tail: Promise<unknown> = Promise.resolve();

  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.tail.then(work, work);
    this.tail = run.catch(() => undefined);
    return run;
  }

  /**
   * Runs in the synchronous prefix of use(), in the caller's context: a flow that opened a unit keeps its token for the rest of the flow
   * (enterWith inside an awaited function would not reach the caller). Returns the token of an outer unit that this flow holds.
   */
  private enterFlow(): FlowToken | undefined {
    if (this.connectionTransactions === null || this.mode === "autocommit") return heldFlow();
    const outer = heldFlow();
    if (this.flow === null || this.flow.released) this.flow = { label: this.label, lease: this.connectionTransactions, held: false, released: false };
    leaseFlow.enterWith(this.flow);
    return outer;
  }

  private async begun(outer: FlowToken | undefined): Promise<SqlEntityManager> {
    if (!this.open) {
      const flow = this.flow;
      let release: () => void;
      try {
        release = await this.connectionTransactions?.acquire(undefined, this.label, outer) ?? (() => undefined);
      } catch (error) {
        if (flow !== null) flow.released = true;
        throw error;
      }
      try {
        await this.manager.begin();
      } catch (error) {
        release();
        if (flow !== null) flow.released = true;
        throw error;
      }
      if (flow !== null && !flow.released) flow.held = true;
      this.statements = 0;
      this.transaction = { kind: "active", release, startedAt: performance.now() };
      if (this.schema !== null) {
        await this.manager.execute(`set local search_path to "${this.schema.replaceAll('"', '""')}"`, [], "run");
      }
    }
    return this.manager;
  }

  async use<T>(work: (em: SqlEntityManager) => Promise<T>): Promise<T> {
    const outer = this.enterFlow();
    return await this.exclusive(async () => {
      const own: FlowToken | null = this.mode === "autocommit" && this.connectionTransactions !== null ? { label: this.label, lease: this.connectionTransactions, held: false, released: false } : null;
      const release = this.mode === "autocommit" ? await this.connectionTransactions?.acquire(undefined, this.label, outer) : undefined;
      if (own !== null) own.held = true;
      try {
        const em = this.mode === "autocommit" ? this.manager : await this.begun(outer);
        this.statements += 1;
        const held = this.connectionTransactions?.current ?? null;
        const started = performance.now();
        try {
          return await (own === null ? work(em) : leaseFlow.run(own, () => work(em)));
        } finally {
          if (held !== null) held.sqlMs += performance.now() - started;
        }
      } catch (error) {
        if (isBusy(error)) {
          hostLog(HostLogLevel.Warn, HostLogKind.SqlBusy, { phase: "statement", label: this.label, outcome: "abandoned" });
          // rollbackNow settles/poisons the unit even when driver rollback fails.
          // Preserve the original busy error so the owner can classify and retry it.
          try { await this.abandon(); } catch {}
        }
        throw error;
      } finally {
        if (own !== null) own.released = true;
        release?.();
      }
    });
  }

  private async abandon(): Promise<void> {
    await this.rollbackNow();
  }

  get transactional(): boolean { return this.mode === "transaction"; }

  get open(): boolean {
    return this.transaction.kind === "active";
  }

  private settled(): void {
    const transaction = this.transaction;
    this.transaction = { kind: "idle" };
    if (this.flow !== null) this.flow.released = true;
    if (transaction.kind === "active") {
      const ms = performance.now() - transaction.startedAt;
      if (ms >= HostLogThresholdMs.SlowTransaction) {
        hostLog(HostLogLevel.Warn, HostLogKind.SlowTransaction, { label: this.label, ms: Math.round(ms), statements: this.statements });
      }
      transaction.release();
    }
  }

  get managed(): number {
    return this.manager.getUnitOfWork().getIdentityMap().keys().length;
  }

  now(): Date {
    return this.clock.now();
  }

  afterCommit(fn: () => void): void {
    this.afterCommitQueue.push(fn);
  }

  async withSettledEventLog<T>(work: (unit: MikroUnit) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const outer = heldFlow();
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
        const lease = this.mode === "transaction" ? this.connectionTransactions : null;
        const operation = new MikroUnit(this.manager, this.clock, this.dialect, this.schema, this.replacement, lease, this.mode);
        operation.label = `${this.label} (event log)`;
        const flow: FlowToken = { label: operation.label, lease: this.connectionTransactions, held: false, released: false };
        operation.flow = flow;
        const releaseRead = this.mode === "autocommit" ? await this.connectionTransactions?.acquire(signal, operation.label, outer) : undefined;
        try {
          signal?.throwIfAborted();
          if (this.mode === "transaction" && this.connectionTransactions !== null) {
            const release = await this.connectionTransactions.acquire(signal, operation.label, outer);
            try {
              signal?.throwIfAborted();
              await operation.manager.begin();
              operation.transaction = { kind: "active", release, startedAt: performance.now() };
            } catch (error) {
              release();
              throw error;
            }
          }
          flow.held = true;
          const value = await leaseFlow.run(flow, () => work(operation));
          signal?.throwIfAborted();
          await operation.commit();
          return { kind: "complete", value };
        } catch (error) {
          await operation.rollback();
          throw error;
        } finally {
          flow.released = true;
          releaseRead?.();
          this.manager = operation.manager;
        }
      });
      if (step.kind === "complete") return step.value;
      await step.settled;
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
      }
    }
  }

  /**
   * Commits the unit if it is active (this frees the lease and releases the flow token), then runs `fn` with no lease context.
   * The unit begins again at its next use() with a new flow token. Legal only when the caller accepts that earlier writes are committed.
   */
  async outside<T>(fn: () => Promise<T>): Promise<T> {
    await this.commit();
    return await runDetached(fn);
  }

  async rollback(): Promise<void> {
    await this.exclusive(async () => await this.rollbackNow());
  }

  private async rollbackNow(): Promise<void> {
    try {
      if (this.open) {
        try {
          await this.manager.rollback();
        } catch (error) {
          if (this.replacement === null) {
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

  remember<T extends object>(kind: string, id: string, record: T): T {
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


  async rows<T>(entity: MikroEntity, where: Where, options: ReadOptions = {}): Promise<T[]> {
    const { lock, ...query } = options;
    const held = lock === undefined || !this.locking ? {} : { lockMode: lock === "update" ? LockMode.PESSIMISTIC_WRITE : LockMode.PESSIMISTIC_PARTIAL_WRITE };
    return await this.use(async (em) => {
      const found = await em.find(entity, where as never, { ...query, ...held, disableIdentityMap: true } as never);
      return found.map((one) => plain<T>(one));
    });
  }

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

  async insert(entity: MikroEntity, record: object): Promise<void> {
    await this.use(async (em) => {
      await em.insert(entity, record as never);
    });
  }

  async update(entity: MikroEntity, where: Where, data: object): Promise<number> {
    return await this.use(async (em) => await em.nativeUpdate(entity, where as never, data as never));
  }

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

export function plain<T>(entity: object): T {
  const record: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(entity)) {
    if (!key.startsWith(CONSTRAINT_PREFIX)) {
      record[key] = value;
    }
  }
  return record as T;
}

export function isBusy(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && /^SQLITE_BUSY/.test(code)) {
      return true;
    }
  }
  return false;
}
