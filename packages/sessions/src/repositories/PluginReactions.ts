import type { PluginReactionDeliveryState } from "@agent-harness/core";
import type { PluginReactionDeliveryRecord, PluginReactionRecord } from "../records";

/** `IPluginReactionRepository`: reaction bindings and their deliveries (docs/PLUGIN_DATA.md, "Reactions"). It never writes `plugin_events`; the dispatcher reads the events with `IPluginDataRepository.events`. */
export interface IPluginReactionRepository {
  /** Insert the binding, or replace the one with the same id (the creation time is kept). */
  putReaction(record: PluginReactionRecord): Promise<PluginReactionRecord>;

  getReaction(tenant: string, id: string): Promise<PluginReactionRecord | null>;

  /** The tenant's bindings, oldest first; each given field narrows the list. */
  listReactions(tenant: string, filter?: { readonly plugin?: string; readonly collection?: string; readonly enabled?: boolean }): Promise<readonly PluginReactionRecord[]>;

  /** Remove the binding and all its deliveries; whether a binding was there. */
  deleteReaction(tenant: string, id: string): Promise<boolean>;

  /** Move the dispatcher's cursor forward. It never moves back: a smaller seq is a no-op. */
  advanceCursor(tenant: string, id: string, seq: number): Promise<void>;

  /** Insert a pending delivery. The same `(reactionId, eventId)` is a no-op; whether a row was inserted. */
  enqueueDelivery(record: PluginReactionDeliveryRecord): Promise<boolean>;

  /** Pending deliveries whose `nextAttemptAt` is null or not after `now`, by due time then event seq. */
  dueDeliveries(now: Date, limit: number): Promise<readonly PluginReactionDeliveryRecord[]>;

  /** Replace the state of the delivery (the key is kept); the update time is set. */
  saveDelivery(record: PluginReactionDeliveryRecord): Promise<PluginReactionDeliveryRecord>;

  /** The deliveries of a binding by event seq, newest last. */
  listDeliveries(reactionId: string, state?: PluginReactionDeliveryState): Promise<readonly PluginReactionDeliveryRecord[]>;
}
