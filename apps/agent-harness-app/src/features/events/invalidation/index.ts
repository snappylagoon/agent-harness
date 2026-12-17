import type { QueryKey } from "@tanstack/react-query";

import { EventType } from "@agent-harness/event-bus";

import { APPROVAL_INVALIDATES } from "./approvals";
import { AUTOMATION_INVALIDATES } from "./automation";
import { BROWSER_INVALIDATES } from "./browser";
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
};

/** Event types that make no query stale; every EventType member is in INVALIDATES or here (tests/app/BusRefresh.test.ts). None of them is subscribed by the invalidation stream except HostRestarting. */
export const NO_UI_EFFECT: readonly string[] = [
  // app-local commands: handled by their own feature (navigation, native shell), never on the host stream
  EventType.UiWorkspaceNavigationRequested,
  EventType.UiNativeShellCommandRequested,
  // handled by the stream loop itself (swap rebinding), no query
  EventType.HostRestarting,
  // the file changes are read with the turn's diff on demand; the turn's own events refresh the transcript
  EventType.TurnChangesRecorded,
  EventType.TurnChangesUndone,
  // plugins have their own `ui.watch` revision stream
  EventType.UiPluginInstalled,
  EventType.UiPluginRemoved,
  EventType.UiPluginChanged,
  EventType.PluginEnabled,
  EventType.PluginDisabled,
  // notifications and self-edit approvals have their own subscription (features/notifications)
  EventType.NotificationCreated,
  EventType.NotificationSeen,
  EventType.SelfEditApprovalRequested,
  EventType.SelfEditJobChanged,
  EventType.SelfEditApprovalAnswered,
  // operator signal, shown by the notification feature
  EventType.WebhookDeliveryFailed,
];
