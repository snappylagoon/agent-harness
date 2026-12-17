import { randomUUID } from "node:crypto";

import { AiErrorCode, PluginDataTier, parsePluginFilter, parsePluginOrder } from "@agent-harness/core";
import type { PluginChangeEvent, PluginCollectionManifest, PluginDataFilterError, SchemaValidator } from "@agent-harness/core";
import type { PluginEventRecord, PluginRecord } from "@agent-harness/sessions";
import { SessionConflict } from "@agent-harness/sessions/Errors";
import type { IPluginDataRepository, PluginDataKey, PluginWriteMeta } from "@agent-harness/sessions/repositories/PluginData";
import type { ISessionUnitOfWork } from "@agent-harness/sessions/repositories/UnitOfWork";

import { checkSize, quotaError, recordBytes } from "./Budget";
import type { BudgetLimits, BudgetRefusal, WriteRate } from "./Budget";
import { PluginFiles } from "./PluginFiles";
import type { FileRuntime } from "./PluginFiles";
import type { VectorDrain, VectorDrainOutcome } from "./VectorDrain";
import type { PluginVectorPort, VectorQueryMode, VectorResult } from "./VectorPort";

/** Where a document lives: the kind is one of the manifest's `scopes`, the id says which one (a user id, a project id). */
export type PluginScope = { readonly kind: string; readonly id: string };

export const PLUGIN_DATA_LIST_MAX = 200;
export const PLUGIN_DATA_BATCH_MAX = 100;

export type PluginListOptions = {
  /** The scopes to read, in order of rising priority: on the same id the LATER scope wins (`[user, project]`: the project one). */
  readonly scopes: readonly PluginScope[];
  readonly filter?: unknown;
  readonly order?: unknown;
  readonly limit?: number;
  readonly after?: string;
};
export type PluginListPage = { readonly rows: readonly PluginRecord[]; readonly nextCursor: string | null };

/** Why a write happened, for its change event: who caused it, the chain it belongs to, and how many reactions deep it is. Left out: caused by the plugin itself, depth 0. */
export type PluginCause = {
  readonly causedBy?: Record<string, unknown>;
  readonly correlationId?: string;
  readonly depth?: number;
};

export type PluginWriteOptions = { readonly scope: PluginScope; readonly cause?: PluginCause };

export const PLUGIN_EVENTS_PAGE_MAX = 500;
export type PluginEventsOptions = { readonly scope?: PluginScope; readonly afterSeq: number; readonly limit?: number };
/** A page of change events, oldest first, and the highest seq of the collection (where a new reader starts). */
export type PluginEventsPage = { readonly events: readonly PluginChangeEvent[]; readonly head: number };

/** The wire shape (snake_case) of a stored change event. */
export function toChangeEvent(row: PluginEventRecord): PluginChangeEvent {
  return {
    id: row.id,
    seq: row.seq,
    plugin: row.plugin,
    collection: row.collection,
    record_id: row.recordId,
    op: row.op,
    before: row.before,
    after: row.after,
    changed: row.changed,
    version: row.version,
    schema_version: row.schemaVersion,
    scope_kind: row.scopeKind,
    scope_id: row.scopeId,
    occurred_at: row.occurredAt.toISOString(),
    caused_by: row.causedBy,
    correlation_id: row.correlationId,
    depth: row.depth,
  };
}
export type PluginUpdateOptions = PluginWriteOptions & {
  /** The version the caller read. Left out: the version read now (last writer wins). A stale one raises `version_conflict`. */
  readonly expectedVersion?: number;
  /** Merge the top-level keys of `data` into the stored data, instead of replacing it. */
  readonly merge?: boolean;
};

export type PluginBatchOp =
  | { readonly op: "create"; readonly scope: PluginScope; readonly data: Record<string, unknown>; readonly id?: string }
  | { readonly op: "update"; readonly scope: PluginScope; readonly id: string; readonly data: Record<string, unknown>; readonly expectedVersion?: number; readonly merge?: boolean }
  | { readonly op: "upsert"; readonly scope: PluginScope; readonly id: string; readonly data: Record<string, unknown> }
  | { readonly op: "delete"; readonly scope: PluginScope; readonly id: string };

/** What a handle needs from its service. */
export interface CollectionDeps {
  readonly open: () => Promise<ISessionUnitOfWork>;
  readonly tenant: () => string;
  readonly validator: SchemaValidator;
  readonly limits: BudgetLimits;
  readonly rate: WriteRate;
  readonly files: FileRuntime;
  /** Present when the manifest declares a `vector` field. */
  readonly vectors?: { readonly port: PluginVectorPort; readonly drain: VectorDrain };
}

export type PluginSearchOptions = {
  readonly scopes: readonly PluginScope[];
  readonly mode: VectorQueryMode;
  readonly text?: string;
  readonly vector?: readonly number[];
  readonly k?: number;
};

const invalid = (message: string, detail: Readonly<Record<string, unknown>> = {}): SessionConflict =>
  new SessionConflict(AiErrorCode.InvalidInput, message, detail);

const paths = (errors: readonly PluginDataFilterError[]): string => errors.map((e) => `${e.path === "" ? "(root)" : e.path}: ${e.message}`).join("; ");

/**
 * One collection of one plugin (document tier). The plugin and collection come from the handle and the tenant from the host:
 * the caller never names them, so a plugin cannot reach the data of another. Each call is one unit of work, committed or rolled
 * back; `transaction` gives a handle bound to one unit for several calls.
 */
export class PluginCollection {
  /** The file scope: put, get, list, delete (metadata only) and presign. The bytes live in the `files` seam. */
  readonly files: PluginFiles;

  constructor(
    readonly plugin: string,
    readonly manifest: PluginCollectionManifest,
    private readonly deps: CollectionDeps,
    private readonly bound: ISessionUnitOfWork | null = null,
  ) {
    this.files = new PluginFiles({
      plugin,
      manifest,
      runtime: deps.files,
      tenant: () => deps.tenant(),
      key: (scope) => this.key(scope),
      run: (work) => this.run(work),
      records: (uow) => this.repo(uow),
    });
  }

  /** The repository of the collection's tier: the document rows in `plugin_records`, or the real table. Events and file metadata are always the ledger's. */
  private repo(uow: ISessionUnitOfWork): Pick<IPluginDataRepository, "get" | "query" | "count" | "usage" | "create" | "update" | "upsert" | "delete"> {
    return this.manifest.tier === PluginDataTier.Table ? uow.pluginTable({ plugin: this.plugin, manifest: this.manifest }) : uow.pluginData;
  }

  get name(): string {
    return this.manifest.name;
  }

  async get(id: string, scopes: readonly PluginScope[]): Promise<PluginRecord | null> {
    const keys = this.keys(scopes);
    return await this.run(async (uow) => {
      for (const key of [...keys].reverse()) {
        const row = await this.repo(uow).get(key, id);
        if (row !== null) {
          return row;
        }
      }
      return null;
    });
  }

  async list(options: PluginListOptions): Promise<PluginListPage> {
    const keys = this.keys(options.scopes);
    const filter = options.filter === undefined ? undefined : this.parsed(parsePluginFilter(options.filter, this.manifest));
    const order = options.order === undefined ? undefined : this.parsed(parsePluginOrder(options.order, this.manifest));
    const limit = Math.min(Math.max(1, Math.floor(options.limit ?? 50)), PLUGIN_DATA_LIST_MAX);
    return await this.run(
      async (uow) =>
        await this.repo(uow).query(keys, {
          limit,
          ...(filter === undefined ? {} : { filter }),
          ...(order === undefined ? {} : { order }),
          ...(options.after === undefined ? {} : { after: options.after }),
        }),
    );
  }

  /** Search the `vector` field: by vector, by words, or both fused (rank fusion). Scopes follow the same rule as `list`. Raises `invalid_input` when the manifest has no vector. */
  async search(options: PluginSearchOptions): Promise<VectorResult & { readonly rows: readonly PluginRecord[] }> {
    const port = this.deps.vectors?.port;
    if (port === undefined) {
      throw invalid("the collection declares no vector field");
    }
    this.keys(options.scopes);
    const result = await port.query({
      mode: options.mode,
      scopes: options.scopes,
      k: Math.min(Math.max(1, Math.floor(options.k ?? 10)), PLUGIN_DATA_LIST_MAX),
      ...(options.text === undefined ? {} : { text: options.text }),
      ...(options.vector === undefined ? {} : { vector: options.vector }),
    });
    const rows = await this.run(async (uow) => {
      const found: PluginRecord[] = [];
      for (const hit of result.hits) {
        const row = await this.repo(uow).get(this.key(hit.scope), hit.id);
        if (row !== null) {
          found.push(row);
        }
      }
      return found;
    });
    return { ...result, rows };
  }

  /** One embed pass over the queue of this collection (the host schedules it). Null: no vector field. */
  async backfill(batchSize?: number): Promise<VectorDrainOutcome | null> {
    return (await this.deps.vectors?.drain.run(batchSize)) ?? null;
  }

  async count(scopes: readonly PluginScope[], filter?: unknown): Promise<number> {
    const keys = this.keys(scopes);
    const parsed = filter === undefined ? undefined : this.parsed(parsePluginFilter(filter, this.manifest));
    return await this.run(async (uow) => await this.repo(uow).count(keys, parsed));
  }

  async create(data: Record<string, unknown>, options: PluginWriteOptions & { readonly id?: string }): Promise<PluginRecord> {
    const op: PluginBatchOp = { op: "create", scope: options.scope, data, ...(options.id === undefined ? {} : { id: options.id }) };
    return (await this.writes([op], options.cause))[0] as PluginRecord;
  }

  async update(id: string, data: Record<string, unknown>, options: PluginUpdateOptions): Promise<PluginRecord> {
    const op: PluginBatchOp = {
      op: "update",
      scope: options.scope,
      id,
      data,
      ...(options.expectedVersion === undefined ? {} : { expectedVersion: options.expectedVersion }),
      ...(options.merge === undefined ? {} : { merge: options.merge }),
    };
    return (await this.writes([op], options.cause))[0] as PluginRecord;
  }

  async upsert(id: string, data: Record<string, unknown>, options: PluginWriteOptions): Promise<PluginRecord> {
    return (await this.writes([{ op: "upsert", scope: options.scope, id, data }], options.cause))[0] as PluginRecord;
  }

  /** A soft delete; whether a live row was there. */
  async delete(id: string, options: PluginWriteOptions): Promise<boolean> {
    return (await this.writes([{ op: "delete", scope: options.scope, id }], options.cause))[0] === true;
  }

  /** Up to 100 writes in one unit of work: all of them or none. One result per op, in order (a record, or a boolean for a delete). */
  async batch(ops: readonly PluginBatchOp[], cause?: PluginCause): Promise<readonly (PluginRecord | boolean)[]> {
    if (ops.length === 0 || ops.length > PLUGIN_DATA_BATCH_MAX) {
      throw invalid(`a batch holds 1 to ${PLUGIN_DATA_BATCH_MAX} operations`, { count: ops.length });
    }
    return await this.writes(ops, cause);
  }

  /**
   * Pull replay: the change events of the collection after `afterSeq` (one scope, or all of them), oldest first, and the head seq.
   * `cursor_expired` propagates when `afterSeq` is older than the retained events. The scope filter applies after the read, so a
   * page can hold fewer than `limit` events: continue from the last `seq` you saw.
   */
  async events(options: PluginEventsOptions): Promise<PluginEventsPage> {
    if (options.scope !== undefined) {
      this.key(options.scope);
    }
    const limit = Math.min(Math.max(1, Math.floor(options.limit ?? 100)), PLUGIN_EVENTS_PAGE_MAX);
    const key = { tenant: this.deps.tenant(), plugin: this.plugin, collection: this.manifest.name };
    return await this.run(async (uow) => {
      const rows = await uow.pluginData.events(key, Math.max(0, Math.floor(options.afterSeq)), limit);
      const scope = options.scope;
      const kept = scope === undefined ? rows : rows.filter((row) => row.scopeKind === scope.kind && row.scopeId === scope.id);
      return { events: kept.map(toChangeEvent), head: await uow.pluginData.eventHead(key) };
    });
  }

  /** Runs `work` with a handle bound to one unit of work: committed when it returns, rolled back when it throws. */
  async transaction<T>(work: (handle: PluginCollection) => Promise<T>): Promise<T> {
    if (this.bound !== null) {
      return await work(this);
    }
    const uow = await this.deps.open();
    try {
      const result = await work(new PluginCollection(this.plugin, this.manifest, this.deps, uow));
      await uow.commit();
      return result;
    } catch (error) {
      await uow.rollback();
      throw error;
    } finally {
      await uow[Symbol.asyncDispose]();
    }
  }

  private async run<T>(work: (uow: ISessionUnitOfWork) => Promise<T>): Promise<T> {
    if (this.bound !== null) {
      return await work(this.bound);
    }
    return await this.transaction(async (handle) => await work(handle.bound as ISessionUnitOfWork));
  }

  private parsed<T>(result: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly errors: readonly PluginDataFilterError[] }): T {
    if (!result.ok) {
      throw invalid(`invalid query: ${paths(result.errors)}`, { errors: result.errors });
    }
    return result.value;
  }

  private key(scope: PluginScope): PluginDataKey {
    if (!this.manifest.scopes.includes(scope.kind)) {
      throw invalid(`the scope ${JSON.stringify(scope.kind)} is not one of ${JSON.stringify(this.manifest.scopes)}`, { scope: scope.kind });
    }
    if (typeof scope.id !== "string" || scope.id === "") {
      throw invalid("a scope needs an id");
    }
    return { tenant: this.deps.tenant(), plugin: this.plugin, collection: this.manifest.name, scopeKind: scope.kind, scopeId: scope.id };
  }

  private keys(scopes: readonly PluginScope[]): readonly PluginDataKey[] {
    if (scopes.length === 0) {
      throw invalid("name at least one scope");
    }
    return scopes.map((scope) => this.key(scope));
  }

  private check(data: Record<string, unknown>): void {
    const result = this.deps.validator.validateRecord(this.plugin, this.manifest, data);
    if (!result.ok) {
      throw invalid(`the record does not match the schema: ${paths(result.errors)}`, { errors: result.errors });
    }
  }

  private refuse(refusal: BudgetRefusal | null): void {
    if (refusal !== null) {
      throw quotaError(this.plugin, this.manifest.name, refusal);
    }
  }

  /** The meta every write carries: the secret fields and schema version of the manifest, and the cause. */
  private metaOf(cause: PluginCause | undefined): PluginWriteMeta {
    const secretFields = Object.entries(this.manifest.fields ?? {})
      .filter(([, field]) => (field as { secret?: boolean }).secret === true)
      .map(([name]) => name);
    return {
      causedBy: cause?.causedBy ?? { kind: "plugin", id: this.plugin },
      correlationId: cause?.correlationId ?? null,
      depth: cause?.depth ?? 0,
      schemaVersion: this.manifest.schema_version,
      secretFields,
    };
  }

  private async writes(ops: readonly PluginBatchOp[], cause?: PluginCause): Promise<readonly (PluginRecord | boolean)[]> {
    // everything that needs no database is checked before the unit opens
    let addRows = 0;
    let addBytes = 0;
    for (const op of ops) {
      this.key(op.scope);
      if (op.op !== "delete") {
        if (op.op !== "update" || op.merge !== true) {
          this.check(op.data);
        }
        addBytes += recordBytes(op.data);
      }
      if (op.op === "create" || op.op === "upsert") {
        addRows += 1;
      }
    }
    return await this.run(async (uow) => {
      if (addRows > 0) {
        const usage = await this.repo(uow).usage({ tenant: this.deps.tenant(), plugin: this.plugin, collection: this.manifest.name });
        this.refuse(checkSize(this.deps.limits, usage, addRows, addBytes));
      }
      this.refuse(this.deps.rate.take(this.plugin, ops.length));
      const meta = this.metaOf(cause);
      const out: (PluginRecord | boolean)[] = [];
      for (const op of ops) {
        out.push(await this.apply(uow, op, meta));
      }
      return out;
    });
  }

  private async apply(uow: ISessionUnitOfWork, op: PluginBatchOp, meta: PluginWriteMeta): Promise<PluginRecord | boolean> {
    const key = this.key(op.scope);
    switch (op.op) {
      case "create": {
        const row = await this.repo(uow).create(key, op.id ?? randomUUID(), op.data, meta);
        if (row === null) {
          throw new SessionConflict(AiErrorCode.VersionConflict, `the id ${JSON.stringify(op.id)} already exists`, { id: op.id });
        }
        return row;
      }
      case "update": {
        const stored = await this.repo(uow).get(key, op.id);
        if (stored === null) {
          throw new SessionConflict(AiErrorCode.VersionConflict, `no live record ${JSON.stringify(op.id)}`, { id: op.id });
        }
        const data = op.merge === true ? { ...stored.data, ...op.data } : op.data;
        if (op.merge === true) {
          this.check(data);
        }
        const expected = op.expectedVersion ?? stored.version;
        const row = await this.repo(uow).update(key, op.id, data, expected, meta);
        if (row === null) {
          throw new SessionConflict(AiErrorCode.VersionConflict, `the record ${JSON.stringify(op.id)} changed: its version is not ${expected}`, {
            id: op.id,
            expectedVersion: expected,
            version: stored.version,
          });
        }
        return row;
      }
      case "upsert": {
        const row = await this.repo(uow).upsert(key, op.id, op.data, meta);
        if (row === null) {
          throw new SessionConflict(AiErrorCode.VersionConflict, `another writer won the record ${JSON.stringify(op.id)}`, { id: op.id });
        }
        return row;
      }
      case "delete": {
        // the vectors go in the same unit as the soft delete
        await this.deps.vectors?.port.delete(op.id, op.scope, uow);
        const gone = await this.repo(uow).delete(key, op.id, meta);
        if (gone) {
          // metadata only: the blobs stay for the sweep
          await this.files.dropRecord(uow, key, op.id);
        }
        return gone;
      }
      default: {
        const never: never = op;
        return never;
      }
    }
  }
}
