
import { EventType, PLUGIN_DATA_EVENT_PREFIX, matchesAny } from "@agent-harness/event-bus";
import type { BusEvent } from "@agent-harness/event-bus";
import { eventInHostTenant } from "./methods/Events";

export const PER_PERSON_TYPES: ReadonlySet<string> = new Set<string>([
  EventType.NotificationCreated,
  EventType.NotificationSeen,
  EventType.ApprovalAsked,
  EventType.ApprovalSettled,
  EventType.ApprovalClaimed,
  EventType.ApprovalReleased,
  EventType.SelfEditApprovalRequested,
  EventType.SelfEditApprovalAnswered,
]);

function pluginOfType(type: string): string | null {
  if (!type.startsWith(PLUGIN_DATA_EVENT_PREFIX)) {
    return null;
  }
  const parts = type.split(".");
  return parts.length >= 3 ? (parts[1] as string) : null;
}

const namesPlugin = (topic: string, id: string): boolean => {
  const parts = topic.split(".");
  return parts.length >= 3 && `${parts[0]}.` === PLUGIN_DATA_EVENT_PREFIX && parts[1] === id;
};

export function mayPluginReceive(grantedTopics: readonly string[], event: BusEvent, hostTenant: string, own: string | null = null): boolean {
  if (!eventInHostTenant({ tenant: hostTenant }, event)) {
    return false;
  }
  if (!matchesAny([...grantedTopics], event.type)) {
    return false;
  }
  if (PER_PERSON_TYPES.has(event.type) || typeof event.data["recipient_id"] === "string") {
    return false;
  }
  const owner = pluginOfType(event.type);
  if (owner !== null && owner !== own) {
    return grantedTopics.some((topic) => namesPlugin(topic, owner));
  }
  return true;
}
