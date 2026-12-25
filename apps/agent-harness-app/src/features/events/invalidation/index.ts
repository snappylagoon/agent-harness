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
import { labelKeys } from "../../labels/Model";

export { EVERYTHING } from "./Keys";

export const INVALIDATES: Readonly<Record<string, readonly QueryKey[]>> = {
  [EventType.LabelsChanged]: [labelKeys.all, keys.issues.all],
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
  [EventType.EmbeddingChanged]: [keys.config.embedding, keys.config.doctor],
  [EventType.SystemPromptChanged]: [keys.systemPrompt],
  [EventType.SessionQuestionAsked]: [keys.approvals.all, keys.sessions.attentionAll],
  [EventType.SessionApprovalAsked]: [keys.approvals.all, keys.sessions.attentionAll],
  [EventType.SessionHookScriptChanged]: [keys.notifications.hookScripts],
};

export const NO_UI_EFFECT: readonly string[] = [
  EventType.UiWorkspaceNavigationRequested,
  EventType.UiNativeShellCommandRequested,
  EventType.HostRestarting,
  EventType.TurnChangesUndone,
  EventType.UiPluginInstalled,
  EventType.UiPluginRemoved,
  EventType.UiPluginChanged,
  EventType.NotificationCreated,
  EventType.NotificationSeen,
  EventType.SessionHookObserved,
  EventType.SelfEditApprovalRequested,
  EventType.SelfEditJobChanged,
  EventType.SelfEditApprovalAnswered,
  EventType.PluginAudit,
  EventType.WebhookDeliveryFailed,
  EventType.TimerCreated,
  EventType.TimerUpdated,
  EventType.ProcessStarted,
  EventType.ProcessExited,
];

const prefixOf = (type: string): string => type.split(".")[0]!;

export function intersectTypes(types: readonly string[], hostTypes: readonly string[] | undefined): string[] {
  if (hostTypes === undefined) return [...types];
  return types.filter((type) => (type.endsWith(".**") ? hostTypes.some((one) => prefixOf(one) === type.slice(0, -3)) : type.endsWith(".*") ? hostTypes.some((one) => prefixOf(one) === type.slice(0, -2)) : hostTypes.includes(type)));
}

export function hostPublishes(hostTypes: readonly string[] | undefined, domain: string): boolean {
  return hostTypes?.some((one) => prefixOf(one) === domain) === true;
}

export function subscribedTypes(): string[] {
  const all = Object.values(EventType) as string[];
  const out = new Set<string>();
  for (const type of Object.keys(INVALIDATES)) {
    const prefix = prefixOf(type);
    out.add(all.filter((one) => prefixOf(one) === prefix).every((one) => one in INVALIDATES) ? `${prefix}.*` : type);
  }
  return [...out];
}
