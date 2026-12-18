/**
 * What a plugin subscriber may be told (docs/PLUGIN_CAPABILITIES.md, Events). A plugin has no `AiCaller`, so the per-person and
 * per-session checks of `mayReceive` cannot run for it. This file is the ONE table of the rule, as a pure function:
 *
 *   1. the event is in the host tenant (`eventInHostTenant`; this also refuses `external.*`, an untrusted webhook body);
 *   2. its type matches a topic the plugin holds an `events_subscribe:<topic>` grant for;
 *   3. its type is not a per-person type (`PER_PERSON_TYPES`) and it names no `recipient_id`;
 *   4. when it is another plugin's `plugin.<other>.**` event, a granted topic names `plugin.<other>.` as literal segments.
 */

import { EventType, PLUGIN_DATA_EVENT_PREFIX, matchesAny } from "@agent-harness/event-bus";
import type { BusEvent } from "@agent-harness/event-bus";
import { eventInHostTenant } from "./methods/Events";

/** Types that are for one person or one approval flow: a plugin subscriber is never told them, whatever it holds. */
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

/** The plugin id of a `plugin.<id>.<more>` type (two or more segments after `plugin.`), or null. `plugin.enabled` names no plugin. */
function pluginOfType(type: string): string | null {
  if (!type.startsWith(PLUGIN_DATA_EVENT_PREFIX)) {
    return null;
  }
  const parts = type.split(".");
  return parts.length >= 3 ? (parts[1] as string) : null;
}

/** Whether a granted topic names `plugin.<id>.` as literal segments (a wildcard in the id segment is not a name). */
const namesPlugin = (topic: string, id: string): boolean => {
  const parts = topic.split(".");
  return parts.length >= 3 && `${parts[0]}.` === PLUGIN_DATA_EVENT_PREFIX && parts[1] === id;
};

/** `own` is the id of the subscribing plugin (its own events need no explicit naming); null: every plugin's event needs it. */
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
