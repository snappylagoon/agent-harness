/** `MikroPluginReactionRepository`: `IPluginReactionRepository` over MikroORM (plain `Unit` calls, so it runs on libSQL, SQLite and PostgreSQL). It never writes `plugin_events`. */

import { PluginReactionDeliveryState } from "@agent-harness/core";
import type { PluginReactionDeliveryRecord, PluginReactionRecord } from "@agent-harness/sessions";
import type { IPluginReactionRepository } from "@agent-harness/sessions/repositories/PluginReactions";
import { PluginReactionDeliveryEntity, PluginReactionEntity } from "../Entities";
import type { MikroUnit } from "../Unit";
import { without } from "./Support";

export class MikroPluginReactionRepository implements IPluginReactionRepository {
  constructor(private readonly unit: MikroUnit) {}

  async putReaction(record: PluginReactionRecord): Promise<PluginReactionRecord> {
    const stored = await this.getReaction(record.tenant, record.id);
    if (stored === null) {
      const row = { ...record, createdAt: record.createdAt ?? this.unit.now() };
      await this.unit.insert(PluginReactionEntity, row);
      return row;
    }
    const row = { ...record, createdAt: stored.createdAt };
    await this.unit.update(PluginReactionEntity, { tenant: record.tenant, id: record.id }, without(row, "tenant", "id"));
    return row;
  }

  async getReaction(tenant: string, id: string): Promise<PluginReactionRecord | null> {
    return await this.unit.one<PluginReactionRecord>(PluginReactionEntity, { tenant, id });
  }

  async listReactions(tenant: string, filter: { readonly plugin?: string; readonly collection?: string; readonly enabled?: boolean } = {}): Promise<readonly PluginReactionRecord[]> {
    const where: Record<string, unknown> = { tenant };
    for (const [name, value] of Object.entries(filter)) {
      if (value !== undefined) where[name] = value;
    }
    return await this.unit.rows<PluginReactionRecord>(PluginReactionEntity, where, { orderBy: { createdAt: "asc", id: "asc" } });
  }

  async deleteReaction(tenant: string, id: string): Promise<boolean> {
    const stored = await this.getReaction(tenant, id);
    if (stored === null) return false;
    await this.unit.delete(PluginReactionDeliveryEntity, { reactionId: id });
    return (await this.unit.delete(PluginReactionEntity, { tenant, id })) > 0;
  }

  async advanceCursor(tenant: string, id: string, seq: number): Promise<void> {
    await this.unit.update(PluginReactionEntity, { tenant, id, cursorSeq: { $lt: seq } }, { cursorSeq: seq });
  }

  async enqueueDelivery(record: PluginReactionDeliveryRecord): Promise<boolean> {
    const where = { reactionId: record.reactionId, eventId: record.eventId };
    if ((await this.unit.one<PluginReactionDeliveryRecord>(PluginReactionDeliveryEntity, where)) !== null) return false;
    const now = this.unit.now();
    await this.unit.insert(PluginReactionDeliveryEntity, { ...record, createdAt: record.createdAt ?? now, updatedAt: now });
    return true;
  }

  async dueDeliveries(now: Date, limit: number): Promise<readonly PluginReactionDeliveryRecord[]> {
    const where = { state: PluginReactionDeliveryState.Pending, $or: [{ nextAttemptAt: null }, { nextAttemptAt: { $lte: now } }] };
    return await this.unit.rows<PluginReactionDeliveryRecord>(PluginReactionDeliveryEntity, where, { orderBy: { nextAttemptAt: "asc", eventSeq: "asc" }, limit: Math.max(1, Math.floor(limit)) });
  }

  async saveDelivery(record: PluginReactionDeliveryRecord): Promise<PluginReactionDeliveryRecord> {
    const row = { ...record, updatedAt: this.unit.now() };
    await this.unit.update(PluginReactionDeliveryEntity, { reactionId: record.reactionId, eventId: record.eventId }, without(row, "reactionId", "eventId"));
    return row;
  }

  async listDeliveries(reactionId: string, state?: PluginReactionDeliveryState): Promise<readonly PluginReactionDeliveryRecord[]> {
    return await this.unit.rows<PluginReactionDeliveryRecord>(PluginReactionDeliveryEntity, state === undefined ? { reactionId } : { reactionId, state }, { orderBy: { eventSeq: "asc" } });
  }
}
