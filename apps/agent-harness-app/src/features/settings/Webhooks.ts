import type { MethodResult } from "@agent-harness/client-sdk";
import { WebhookDeliveryStatus } from "@agent-harness/client-sdk";


export type WebhookView = MethodResult<"webhooks.list">["subscriptions"][number];
export type DeliveryView = MethodResult<"webhooks.deliveries">["deliveries"][number];
export type DeliveryStatus = DeliveryView["status"];

export const DELIVERY_LABEL: Readonly<Record<DeliveryStatus, string>> = {
  [WebhookDeliveryStatus.Pending]: "Pending",
  [WebhookDeliveryStatus.Delivered]: "Delivered",
  [WebhookDeliveryStatus.Failed]: "Failed, will retry",
  [WebhookDeliveryStatus.Dead]: "Gave up",
};

export const parsePatterns = (text: string): string[] => text.split(/[\s,]+/).filter((part) => part !== "");

export const stateLine = (hook: Pick<WebhookView, "enabled" | "disabledReason">): string => (hook.enabled ? "On" : hook.disabledReason === null ? "Off" : `Off: ${hook.disabledReason}`);
