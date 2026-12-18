/** `db`: storage behind the repository ports. `src/index.ts` does not re-export it. */

export { decodeJson, encodeJson } from "./Json";
export {
  DEFAULT_URL,
  type IStorageAdapter,
  type IStorage,
  MULTI_PROCESS,
  PACKAGES,
  type StorageCapabilities,
  type StorageOptions,
  databaseOf,
  loadAdapter,
  openStorage,
} from "./Storage";
export { SCHEMA_VERSION, SchemaTooNewError, preflightSchema, readSchemaVersion } from "./orm/mikro/SchemaVersion";
export type { SchemaChangePlan } from "./orm/mikro/SchemaVersion";
export { eventChannel, eventsCommitted, onEventsCommitted } from "./EventWake";
export { createStoredBus, StoredBus } from "./StoredBus";
export type { EventUnit, StoredBusOptions } from "./StoredBus";
export { WebhookDeliveryStatus } from "./Webhooks";
export type {
  IWebhookStore,
  InboundHookPatch,
  InboundHookRecord,
  WebhookDeliveryPage,
  WebhookDeliveryPatch,
  WebhookDeliveryRecord,
  WebhookSubscriptionPatch,
  WebhookSubscriptionRecord,
} from "./Webhooks";
export type { PluginGrantRecord, PluginGrantRow } from "./orm/mikro/repositories/PluginGrants";
export type { INotificationRepository, NotificationPreferenceRecord, NotificationRecipientRecord, NotificationRecord } from "./Notifications";
