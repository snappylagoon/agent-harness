/** `MikroPluginDataRepository`: `IPluginDataRepository` over MikroORM. Every record statement carries the whole key; no event is emitted here. */

import { AiErrorCode } from "@agent-harness/core";
import { SessionConflict } from "@agent-harness/sessions/Errors";
import type { PluginCollectionRecord, PluginMigrationRecord, PluginRecord } from "@agent-harness/sessions";
import type { IPluginDataRepository, PluginDataKey } from "@agent-harness/sessions/repositories/PluginData";
import { PluginCollectionEntity, PluginMigrationEntity, PluginRecordEntity } from "../Entities";
import type { MikroUnit } from "../Unit";
import { without } from "./Support";

export class MikroPluginDataRepository implements IPluginDataRepository {
  constructor(private readonly unit: MikroUnit) {}

  async getCollection(tenant: string, plugin: string, name: string): Promise<PluginCollectionRecord | null> {
    return await this.unit.one<PluginCollectionRecord>(PluginCollectionEntity, { tenant, plugin, name });
  }

  async putCollection(record: PluginCollectionRecord): Promise<PluginCollectionRecord> {
    const now = this.unit.now();
    const stored = await this.getCollection(record.tenant, record.plugin, record.name);
    if (stored === null) {
      const row = { ...record, createdAt: record.createdAt ?? now, updatedAt: now };
      await this.unit.insert(PluginCollectionEntity, row);
      return row;
    }
    const row = { ...record, createdAt: stored.createdAt, updatedAt: now };
    await this.unit.update(PluginCollectionEntity, { tenant: record.tenant, plugin: record.plugin, name: record.name }, without(row, "tenant", "plugin", "name"));
    return row;
  }

  async listMigrations(tenant: string, plugin: string, collection: string): Promise<readonly PluginMigrationRecord[]> {
    return await this.unit.rows<PluginMigrationRecord>(PluginMigrationEntity, { tenant, plugin, collection }, { orderBy: { version: "asc" } });
  }

  async recordMigration(record: PluginMigrationRecord): Promise<PluginMigrationRecord> {
    const where = { tenant: record.tenant, plugin: record.plugin, collection: record.collection, version: record.version };
    const stored = await this.unit.one<PluginMigrationRecord>(PluginMigrationEntity, where);
    if (stored !== null) {
      if (stored.checksum !== record.checksum) {
        throw new SessionConflict(
          AiErrorCode.ChecksumMismatch,
          `migration ${record.version} of '${record.plugin}/${record.collection}' was applied with another checksum`,
          { plugin: record.plugin, collection: record.collection, version: record.version },
        );
      }
      return stored;
    }
    const row = { ...record, appliedAt: record.appliedAt ?? this.unit.now() };
    await this.unit.insert(PluginMigrationEntity, row);
    return row;
  }

  async create(key: PluginDataKey, id: string, data: Record<string, unknown>): Promise<PluginRecord | null> {
    const now = this.unit.now();
    const stored = await this.unit.one<PluginRecord>(PluginRecordEntity, { ...key, id });
    if (stored === null) {
      const row: PluginRecord = { ...key, id, version: 1, data, createdAt: now, updatedAt: now, deletedAt: null };
      await this.unit.insert(PluginRecordEntity, row);
      return row;
    }
    if (stored.deletedAt === null) {
      return null;
    }
    const revived = { data, version: stored.version + 1, updatedAt: now, deletedAt: null };
    const changed = await this.unit.race(PluginRecordEntity, { ...key, id, version: stored.version, deletedAt: { $ne: null } }, revived);
    return changed === 0 ? null : { ...stored, ...revived };
  }

  async get(key: PluginDataKey, id: string): Promise<PluginRecord | null> {
    return await this.unit.one<PluginRecord>(PluginRecordEntity, { ...key, id, deletedAt: null });
  }

  async list(key: PluginDataKey, options: { readonly limit: number; readonly afterId?: string }): Promise<readonly PluginRecord[]> {
    const after = options.afterId === undefined ? {} : { id: { $gt: options.afterId } };
    return await this.unit.rows<PluginRecord>(PluginRecordEntity, { ...key, ...after, deletedAt: null }, { orderBy: { id: "asc" }, limit: options.limit });
  }

  async update(key: PluginDataKey, id: string, data: Record<string, unknown>, expectedVersion: number): Promise<PluginRecord | null> {
    const next = { data, version: expectedVersion + 1, updatedAt: this.unit.now() };
    const changed = await this.unit.race(PluginRecordEntity, { ...key, id, version: expectedVersion, deletedAt: null }, next);
    return changed === 0 ? null : await this.get(key, id);
  }

  async delete(key: PluginDataKey, id: string): Promise<boolean> {
    const stored = await this.get(key, id);
    if (stored === null) {
      return false;
    }
    const now = this.unit.now();
    const changed = await this.unit.race(PluginRecordEntity, { ...key, id, version: stored.version, deletedAt: null }, { version: stored.version + 1, updatedAt: now, deletedAt: now });
    return changed > 0;
  }
}
