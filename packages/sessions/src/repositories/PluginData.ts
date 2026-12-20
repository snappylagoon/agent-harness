import type { PluginCollectionManifest, PluginDataFilter, PluginDataOrder, PluginMigrationStep } from "@agent-harness/core";
import type { PluginCollectionRecord, PluginEventRecord, PluginFileRecord, PluginMigrationRecord, PluginRecord } from "../records";

export type PluginDataCollectionKey = Pick<PluginDataKey, "tenant" | "plugin" | "collection">;

export type PluginDataQuery = {
  readonly filter?: PluginDataFilter;
  readonly order?: readonly PluginDataOrder[];
  readonly limit: number;
  readonly after?: string;
};

export type PluginDataPage = { readonly rows: readonly PluginRecord[]; readonly nextCursor: string | null };

export type PluginDataKey = {
  readonly tenant: string;
  readonly plugin: string;
  readonly collection: string;
  readonly scopeKind: string;
  readonly scopeId: string;
};

export type PluginWriteMeta = {
  readonly causedBy?: Record<string, unknown> | null;
  readonly correlationId?: string | null;
  readonly depth?: number;
  readonly schemaVersion?: number;
  readonly secretFields?: readonly string[];
  readonly maxPayloadBytes?: number;
};

export interface IPluginDataRepository {
  getCollection(tenant: string, plugin: string, name: string): Promise<PluginCollectionRecord | null>;

  putCollection(record: PluginCollectionRecord): Promise<PluginCollectionRecord>;

  listMigrations(tenant: string, plugin: string, collection: string): Promise<readonly PluginMigrationRecord[]>;

  recordMigration(record: PluginMigrationRecord): Promise<PluginMigrationRecord>;

  create(key: PluginDataKey, id: string, data: Record<string, unknown>, meta?: PluginWriteMeta): Promise<PluginRecord | null>;

  get(key: PluginDataKey, id: string): Promise<PluginRecord | null>;

  list(key: PluginDataKey, options: { readonly limit: number; readonly afterId?: string }): Promise<readonly PluginRecord[]>;

  update(key: PluginDataKey, id: string, data: Record<string, unknown>, expectedVersion: number, meta?: PluginWriteMeta): Promise<PluginRecord | null>;

  delete(key: PluginDataKey, id: string, meta?: PluginWriteMeta): Promise<boolean>;

  query(keys: readonly PluginDataKey[], options: PluginDataQuery): Promise<PluginDataPage>;

  count(keys: readonly PluginDataKey[], filter?: PluginDataFilter): Promise<number>;

  usage(key: PluginDataCollectionKey): Promise<{ readonly rows: number; readonly bytes: number }>;

  upsert(key: PluginDataKey, id: string, data: Record<string, unknown>, meta?: PluginWriteMeta): Promise<PluginRecord | null>;

  putFile(record: PluginFileRecord): Promise<PluginFileRecord>;

  listFiles(key: PluginDataKey, recordId: string, field?: string): Promise<readonly PluginFileRecord[]>;

  deleteFile(key: PluginDataKey, recordId: string, field: string, sha256: string): Promise<boolean>;

  deleteFilesOfRecord(key: PluginDataKey, recordId: string): Promise<number>;

  fileUsage(key: PluginDataCollectionKey): Promise<{ readonly files: number; readonly bytes: number }>;

  referencedHashes(key: PluginDataCollectionKey): Promise<ReadonlySet<string>>;


  events(key: PluginDataCollectionKey, afterSeq: number, limit: number): Promise<readonly PluginEventRecord[]>;

  eventHead(key: PluginDataCollectionKey): Promise<number>;

  pruneEvents(now: Date): Promise<number>;

  purge(key: PluginDataCollectionKey): Promise<number>;

  takeRecords(key: PluginDataCollectionKey): Promise<readonly PluginRecord[]>;
}

export type PluginTableSpec = {
  readonly plugin: string;
  readonly manifest: PluginCollectionManifest;
};

export interface IPluginTableRepository extends Pick<IPluginDataRepository, "create" | "get" | "list" | "update" | "delete" | "query" | "count" | "usage" | "upsert"> {
  migrate(migrations: readonly PluginMigrationStep[]): Promise<void>;
  adopt(records: readonly PluginRecord[]): Promise<number>;
  purge(key: PluginDataCollectionKey): Promise<number>;
  dropTable(): Promise<void>;
}
