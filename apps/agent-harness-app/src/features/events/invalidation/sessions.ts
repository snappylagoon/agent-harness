import type { QueryKey } from "@tanstack/react-query";

import { EventType } from "@agent-harness/event-bus";

import { keys } from "../../../client/Query";
import { BOUNDARY, CHANGES_RECORDED, QUEUE_CHANGED, ASSIGNMENT, SESSION_COUNTED, SESSION_UPDATED, TURN_ENDED } from "./Keys";

export const SESSION_INVALIDATES: Readonly<Record<string, readonly QueryKey[]>> = {
  [EventType.SessionCreated]: SESSION_COUNTED,
  [EventType.SessionUpdated]: [...SESSION_UPDATED, keys.subagents.all],
  [EventType.SessionDeleted]: [...SESSION_COUNTED, keys.subagents.all, keys.automation.all, keys.browser.all],
  [EventType.SessionSummaryStored]: [keys.tree.all],
  [EventType.TurnStarted]: [...ASSIGNMENT, keys.approvals.all, keys.sessions.attentionAll],
  [EventType.TurnEnded]: [...TURN_ENDED, keys.sessions.attentionAll],
  [EventType.TurnFailed]: [...TURN_ENDED, keys.sessions.attentionAll],
  [EventType.TurnCancelled]: [...TURN_ENDED, keys.sessions.attentionAll],
  [EventType.TurnActivityChanged]: [keys.sessions.activity],
  [EventType.TurnWaiting]: [...BOUNDARY, keys.approvals.all, keys.sessions.attentionAll, keys.sessions.activity],
  [EventType.TurnCancelRequested]: BOUNDARY,
  [EventType.TurnSteered]: BOUNDARY,
  // A background call was added to an ended turn: its total and its breakdown changed.
  [EventType.TurnUsageChanged]: [keys.usage.all, keys.sessions.inspectAll],
  [EventType.TurnQueueChanged]: QUEUE_CHANGED,
  [EventType.TurnChangesRecorded]: CHANGES_RECORDED,
  [EventType.JobStarted]: ASSIGNMENT,
  [EventType.JobFinished]: ASSIGNMENT,
  [EventType.JobFailed]: ASSIGNMENT,
  // Retained wire events can still arrive during replay from older hosts.
  ...{ [EventType.DelegateStarted]: ASSIGNMENT, [EventType.DelegateFinished]: ASSIGNMENT },
  [EventType.AssignmentStarted]: ASSIGNMENT,
  [EventType.AssignmentFinished]: ASSIGNMENT,
  [EventType.ProcessStarted]: [keys.sessions.activity],
  [EventType.ProcessExited]: [keys.sessions.activity],
  [EventType.MemoryChanged]: [keys.memory.all],
  [EventType.ToolGroupsChanged]: [keys.commands.toolsAll, keys.commands.toolGroups],
  [EventType.ScriptToolsChanged]: [keys.commands.toolsAll, keys.commands.toolGroups, keys.commands.skills],
};
