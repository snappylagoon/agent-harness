import type { QueryKey } from "@tanstack/react-query";

import { EventType } from "@agent-harness/event-bus";

import { keys } from "../../../client/Query";
import { APPROVAL_INVALIDATES } from "./approvals";
import { AUTOMATION_INVALIDATES } from "./automation";
import { BROWSER_INVALIDATES } from "./browser";
import { COMPUTER_INVALIDATES } from "./computer";
import { FOLDER_INVALIDATES } from "./folders";
import { HARNESS_INVALIDATES } from "./harnesses";
import { ISSUE_INVALIDATES } from "./issues";
import { PROJECT_INVALIDATES } from "./projects";
import { SESSION_INVALIDATES } from "./sessions";

export { EVERYTHING } from "./Keys";

/** What each event type makes stale: the fragments of the domains, joined. */
export const INVALIDATES: Readonly<Record<string, readonly QueryKey[]>> = {
  ...SESSION_INVALIDATES,
  ...PROJECT_INVALIDATES,
  ...ISSUE_INVALIDATES,
  ...APPROVAL_INVALIDATES,
  ...AUTOMATION_INVALIDATES,
  ...BROWSER_INVALIDATES,
  ...COMPUTER_INVALIDATES,
  ...HARNESS_INVALIDATES,
  ...FOLDER_INVALIDATES,
  [EventType.PluginEnabled]: [keys.commands.plugins, keys.ui.contributions, keys.meta.info],
  [EventType.PluginDisabled]: [keys.commands.plugins, keys.ui.contributions, keys.meta.info],
  [EventType.SessionQuestionAsked]: [keys.approvals.all, keys.sessions.attentionAll],
  [EventType.SessionApprovalAsked]: [keys.approvals.all, keys.sessions.attentionAll],
  [EventType.SessionHookScriptChanged]: [keys.notifications.hookScripts],
};

/** Event types that make no query stale; every EventType member is in INVALIDATES or here (tests/app/BusRefresh.test.ts). None of them is subscribed by the invalidation stream except HostRestarting. */
export const NO_UI_EFFECT: readonly string[] = [
  // app-local commands: handled by their own feature (navigation, native shell), never on the host stream
  EventType.UiWorkspaceNavigationRequested,
  EventType.UiNativeShellCommandRequested,
  // handled by the stream loop itself (swap rebinding), no query
  EventType.HostRestarting,
  // the file changes are read with the turn's diff on demand
  EventType.TurnChangesUndone,
  // plugins have their own `ui.watch` revision stream
  EventType.UiPluginInstalled,
  EventType.UiPluginRemoved,
  EventType.UiPluginChanged,
  // notifications and self-edit approvals have their own subscription (features/notifications)
  EventType.NotificationCreated,
  EventType.NotificationSeen,
  EventType.SessionHookObserved,
  EventType.SelfEditApprovalRequested,
  EventType.SelfEditJobChanged,
  EventType.SelfEditApprovalAnswered,
  // plugin.audit has no screen: it is read on demand through the plugins.audit.list method (config:admin)
  EventType.PluginAudit,
  // operator signal, shown by the notification feature
  EventType.WebhookDeliveryFailed,
];

const prefixOf = (type: string): string => type.split(".")[0]!;

/**
 * The subscribed types the host publishes: an exact entry stays when listed, a `<domain>.*` or `<domain>.**` pattern when the host lists a type of the domain.
 * An absent host list is unknown: everything stays.
 */
export function intersectTypes(types: readonly string[], hostTypes: readonly string[] | undefined): string[] {
  if (hostTypes === undefined) return [...types];
  return types.filter((type) => (type.endsWith(".**") ? hostTypes.some((one) => prefixOf(one) === type.slice(0, -3)) : type.endsWith(".*") ? hostTypes.some((one) => prefixOf(one) === type.slice(0, -2)) : hostTypes.includes(type)));
}

/** True only when the host list is present and has a type of `domain` (the prefix before the dot, for example `issue`). */
export function hostPublishes(hostTypes: readonly string[] | undefined, domain: string): boolean {
  return hostTypes?.some((one) => prefixOf(one) === domain) === true;
}

/**
 * The topic patterns to subscribe to. The wire allows 32 patterns at most, so the types of a domain whose every EventType member is mapped
 * collapse to `<domain>.*`; a domain with an unmapped member (for example `ui_plugin`) stays exact. The restart notice is added by the caller.
 */
export function subscribedTypes(): string[] {
  const all = Object.values(EventType) as string[];
  const out = new Set<string>();
  for (const type of Object.keys(INVALIDATES)) {
    const prefix = prefixOf(type);
    out.add(all.filter((one) => prefixOf(one) === prefix).every((one) => one in INVALIDATES) ? `${prefix}.*` : type);
  }
  return [...out];
}
