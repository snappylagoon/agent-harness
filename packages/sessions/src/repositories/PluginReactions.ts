import type { PluginReactionDeliveryState } from "@agent-harness/core";
import type { PluginReactionDeliveryRecord, PluginReactionRecord } from "../records";

export interface IPluginReactionRepository {
  putReaction(record: PluginReactionRecord): Promise<PluginReactionRecord>;

  getReaction(tenant: string, id: string): Promise<PluginReactionRecord | null>;

  listReactions(tenant: string, filter?: { readonly plugin?: string; readonly collection?: string; readonly enabled?: boolean }): Promise<readonly PluginReactionRecord[]>;

  deleteReaction(tenant: string, id: string): Promise<boolean>;

  advanceCursor(tenant: string, id: string, seq: number): Promise<void>;

  enqueueDelivery(record: PluginReactionDeliveryRecord): Promise<boolean>;

  dueDeliveries(now: Date, limit: number): Promise<readonly PluginReactionDeliveryRecord[]>;

  saveDelivery(record: PluginReactionDeliveryRecord): Promise<PluginReactionDeliveryRecord>;

  listDeliveries(reactionId: string, state?: PluginReactionDeliveryState): Promise<readonly PluginReactionDeliveryRecord[]>;
}
