import type { MethodResult } from "@agent-harness/client-sdk";
import { WebhookDeliveryStatus } from "@agent-harness/client-sdk";

// The pure part of the Webhooks tab of the settings: the words for a delivery's state, and the patterns the add form reads.

export type WebhookView = MethodResult<"webhooks.list">["subscriptions"][number];
export type DeliveryView = MethodResult<"webhooks.deliveries">["deliveries"][number];
export type DeliveryStatus = DeliveryView["status"];

export const DELIVERY_LABEL: Readonly<Record<DeliveryStatus, string>> = {
  [WebhookDeliveryStatus.Pending]: "Pending",
  [WebhookDeliveryStatus.Delivered]: "Delivered",
  [WebhookDeliveryStatus.Failed]: "Failed, will retry",
  [WebhookDeliveryStatus.Dead]: "Gave up",
};

/** The event patterns typed in the form: split on commas, spaces and new lines; empty parts dropped. */
export const parsePatterns = (text: string): string[] => text.split(/[\s,]+/).filter((part) => part !== "");

/** What a subscription's state says: on, switched off by hand, or switched off by the host with its reason. */
export const stateLine = (hook: Pick<WebhookView, "enabled" | "disabledReason">): string => (hook.enabled ? "On" : hook.disabledReason === null ? "Off" : `Off: ${hook.disabledReason}`);
