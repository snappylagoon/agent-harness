import type { PluginCollectionManifest, PluginDataFilter, PluginDataOrder, PluginMigrationStep } from "@agent-harness/core";
import type { PluginCollectionRecord, PluginEventRecord, PluginFileRecord, PluginMigrationRecord, PluginRecord } from "../records";

/** A collection without a scope: the budgets of `usage` count all its scopes. */
export type PluginDataCollectionKey = Pick<PluginDataKey, "tenant" | "plugin" | "collection">;

/** A read over several scopes. `after` is the opaque cursor a previous page returned (`encodePluginCursor`). */
export type PluginDataQuery = {
  readonly filter?: PluginDataFilter;
  readonly order?: readonly PluginDataOrder[];
  readonly limit: number;
  readonly after?: string;
};

export type PluginDataPage = { readonly rows: readonly PluginRecord[]; readonly nextCursor: string | null };

/** Where a document lives. Get, list and the writes take it whole; only `query` and `count` read across the scopes of one collection. */
export type PluginDataKey = {
  readonly tenant: string;
  readonly plugin: string;
  readonly collection: string;
  readonly scopeKind: string;
  readonly scopeId: string;
};

/** What a write says about itself, for its change event. Every field is optional: a direct write has depth 0, no cause and no secret field. */
export type PluginWriteMeta = {
  readonly causedBy?: Record<string, unknown> | null;
  readonly correlationId?: string | null;
  /** How many reactions deep the write is; 0 for a direct write. */
  readonly depth?: number;
  readonly schemaVersion?: number;
  /** Top-level fields the event carries as a redaction marker, never as a value. */
  readonly secretFields?: readonly string[];
  /** A `before` plus `after` over this many bytes of JSON is stored as null (ids and `changed` stay). Default 64 KiB. */
  readonly maxPayloadBytes?: number;
};

/** `IPluginDataRepository`: the ledger of plugin collections and the document tier (`records/PluginData.ts`). */
export interface IPluginDataRepository {
  getCollection(tenant: string, plugin: string, name: string): Promise<PluginCollectionRecord | null>;

  /** Insert the collection row, or replace the one with the same key (the creation time is kept). */
  putCollection(record: PluginCollectionRecord): Promise<PluginCollectionRecord>;

  /** The applied versions of a collection, oldest first. */
  listMigrations(tenant: string, plugin: string, collection: string): Promise<readonly PluginMigrationRecord[]>;

  /** Insert the migration. The same version with the same checksum is a no-op; with another checksum it raises `AiErrorCode.ChecksumMismatch`. */
  recordMigration(record: PluginMigrationRecord): Promise<PluginMigrationRecord>;

  /** Version 1. A live row with the id: null (a conflict). A soft-deleted row with the id is revived with its version plus 1. */
  create(key: PluginDataKey, id: string, data: Record<string, unknown>, meta?: PluginWriteMeta): Promise<PluginRecord | null>;

  /** Null when absent or soft-deleted. */
  get(key: PluginDataKey, id: string): Promise<PluginRecord | null>;

  /** Live rows by id; `afterId` is the cursor. */
  list(key: PluginDataKey, options: { readonly limit: number; readonly afterId?: string }): Promise<readonly PluginRecord[]>;

  /** Compare-and-set on the version: the new record, or null when the row is gone or its version is not `expectedVersion`. */
  update(key: PluginDataKey, id: string, data: Record<string, unknown>, expectedVersion: number, meta?: PluginWriteMeta): Promise<PluginRecord | null>;

  /** Soft delete (the version goes up by 1); whether a live row was there. */
  delete(key: PluginDataKey, id: string, meta?: PluginWriteMeta): Promise<boolean>;

  /**
   * Live rows of all the given scopes that match the filter, ordered by the order fields and then the id. The keys share one
   * tenant, plugin and collection; a read may span scopes (callers pass `[user, project]`): when an id is live in several
   * scopes the LATER key wins and the earlier rows of that id are hidden. `nextCursor` is null on the last page.
   * An unreadable `after` raises `AiErrorCode.InvalidInput`.
   */
  query(keys: readonly PluginDataKey[], options: PluginDataQuery): Promise<PluginDataPage>;

  /** How many rows `query` would return in all (the same scopes, shadowing and filter). */
  count(keys: readonly PluginDataKey[], filter?: PluginDataFilter): Promise<number>;

  /** The live rows of every scope of the collection, and the sum of the length of their JSON text: what the budgets check. */
  usage(key: PluginDataCollectionKey): Promise<{ readonly rows: number; readonly bytes: number }>;

  /** Create the row, or replace the data of the live or soft-deleted one (version plus 1); null when another writer won the race. */
  upsert(key: PluginDataKey, id: string, data: Record<string, unknown>, meta?: PluginWriteMeta): Promise<PluginRecord | null>;

  /** Insert the file's metadata row. The same key (record, field, hash) is a no-op that returns the stored row. */
  putFile(record: PluginFileRecord): Promise<PluginFileRecord>;

  /** The files of a record (of one field when given), ordered by creation time and then hash. */
  listFiles(key: PluginDataKey, recordId: string, field?: string): Promise<readonly PluginFileRecord[]>;

  /** Hard-delete one metadata row (never the bytes: the sweep of the files seam does that); whether a row went. */
  deleteFile(key: PluginDataKey, recordId: string, field: string, sha256: string): Promise<boolean>;

  /** Hard-delete every metadata row of a record; how many rows went. */
  deleteFilesOfRecord(key: PluginDataKey, recordId: string): Promise<number>;

  /** The distinct hashes of the collection (all scopes) and their stored bytes, each hash counted once: what the file quota checks. */
  fileUsage(key: PluginDataCollectionKey): Promise<{ readonly files: number; readonly bytes: number }>;

  /** The distinct hashes any metadata row of the collection still references: the mark phase of the sweep. */
  referencedHashes(key: PluginDataCollectionKey): Promise<ReadonlySet<string>>;


  /**
   * The change events of the collection (all its scopes) after `afterSeq`, oldest first, at most `limit`. Raises
   * `AiErrorCode.CursorExpired` when `afterSeq` is above 0 and below the lowest retained seq minus 1: events were pruned.
   */
  events(key: PluginDataCollectionKey, afterSeq: number, limit: number): Promise<readonly PluginEventRecord[]>;

  /** The highest seq of the collection's events (0 when it has none): where a new reader starts. */
  eventHead(key: PluginDataCollectionKey): Promise<number>;

  /** Delete the events older than 7 days, and those beyond the newest 100000 of each tenant (`PLUGIN_EVENT_RETENTION`); how many went. */
  pruneEvents(now: Date): Promise<number>;

  /** Hard-delete every row, change event and file metadata row of the collection in all its scopes (the purge of a removed collection); how many rows went. */
  purge(key: PluginDataCollectionKey): Promise<number>;

  /** Moves the live document rows of the collection (all scopes) out: returns them and hard-deletes the document rows. The change events stay. For the move to the table tier. */
  takeRecords(key: PluginDataCollectionKey): Promise<readonly PluginRecord[]>;
}

/** The table tier of one collection: what its table looks like (`planTable` makes the statements) and how its rows are read and written. */
export type PluginTableSpec = {
  readonly plugin: string;
  /** The manifest of the collection: its `fields` map to columns. */
  readonly manifest: PluginCollectionManifest;
};

/**
 * The table tier: the same row operations as the document tier (`IPluginDataRepository`), over the real table
 * `plg_<plugin>__<collection>`. A record and its change event are written by the ONE writer of `IPluginDataRepository`
 * (`writeRecord`): the table repository only changes its own row inside it. A data key that is no declared field raises `invalid_input`.
 */
export interface IPluginTableRepository extends Pick<IPluginDataRepository, "create" | "get" | "list" | "update" | "delete" | "query" | "count" | "usage" | "upsert"> {
  /**
   * Creates the table or makes it match the manifest, in the unit's transaction (PostgreSQL: an advisory lock on the table name
   * first). Add-only; a removed field needs a `drop_field` op in `migrations`, else `invalid_input`. The caller skips it when the
   * ledger already holds the version (the guard on SQLite).
   */
  migrate(migrations: readonly PluginMigrationStep[]): Promise<void>;
  /** Inserts the records as they are (ids, versions and times kept), no change event: the move of a collection from the document tier. */
  adopt(records: readonly PluginRecord[]): Promise<number>;
  /** Hard-deletes every row; how many went. */
  purge(key: PluginDataCollectionKey): Promise<number>;
  /** Drops the table. Only the explicit purge of a collection calls it. */
  dropTable(): Promise<void>;
}
