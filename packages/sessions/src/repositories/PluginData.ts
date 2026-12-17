import type { PluginCollectionRecord, PluginMigrationRecord, PluginRecord } from "../records";

/** Where a document lives. Every record query takes it whole: no query reads across scopes, plugins or tenants. */
export type PluginDataKey = {
  readonly tenant: string;
  readonly plugin: string;
  readonly collection: string;
  readonly scopeKind: string;
  readonly scopeId: string;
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
  create(key: PluginDataKey, id: string, data: Record<string, unknown>): Promise<PluginRecord | null>;

  /** Null when absent or soft-deleted. */
  get(key: PluginDataKey, id: string): Promise<PluginRecord | null>;

  /** Live rows by id; `afterId` is the cursor. */
  list(key: PluginDataKey, options: { readonly limit: number; readonly afterId?: string }): Promise<readonly PluginRecord[]>;

  /** Compare-and-set on the version: the new record, or null when the row is gone or its version is not `expectedVersion`. */
  update(key: PluginDataKey, id: string, data: Record<string, unknown>, expectedVersion: number): Promise<PluginRecord | null>;

  /** Soft delete (the version goes up by 1); whether a live row was there. */
  delete(key: PluginDataKey, id: string): Promise<boolean>;
}
