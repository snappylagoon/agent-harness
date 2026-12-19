import type { QueryKey } from "@tanstack/react-query";

import { EventType } from "@agent-harness/event-bus";

import { keys } from "../../../client/Query";
import { BOUNDARY, CHANGES_RECORDED, QUEUE_CHANGED, DELEGATE, SESSION_COUNTED, SESSION_UPDATED, TURN_ENDED } from "./Keys";

/** Sessions, turns, jobs, delegates and the turn queue. The queue and the transcript are under `sessions`; a turn may start delegates, so the agents follow it. */
export const SESSION_INVALIDATES: Readonly<Record<string, readonly QueryKey[]>> = {
  [EventType.SessionCreated]: SESSION_COUNTED,
  [EventType.SessionUpdated]: [...SESSION_UPDATED, keys.agents.all],
  [EventType.SessionDeleted]: [...SESSION_COUNTED, keys.agents.all, keys.automation.all, keys.browser.all],
  [EventType.TurnStarted]: [...DELEGATE, keys.sessions.attentionAll],
  [EventType.TurnEnded]: [...TURN_ENDED, keys.sessions.attentionAll],
  [EventType.TurnFailed]: [...TURN_ENDED, keys.sessions.attentionAll],
  [EventType.TurnCancelled]: [...TURN_ENDED, keys.sessions.attentionAll],
  [EventType.TurnWaiting]: [...BOUNDARY, keys.approvals.all, keys.sessions.attentionAll],
  [EventType.TurnCancelRequested]: BOUNDARY,
  [EventType.TurnSteered]: BOUNDARY,
  [EventType.TurnQueueChanged]: QUEUE_CHANGED,
  [EventType.TurnChangesRecorded]: CHANGES_RECORDED,
  [EventType.JobStarted]: DELEGATE,
  [EventType.JobFinished]: DELEGATE,
  [EventType.JobFailed]: DELEGATE,
  [EventType.DelegateStarted]: DELEGATE,
  [EventType.DelegateFinished]: DELEGATE,
  [EventType.MemoryChanged]: [keys.memory.all],
  [EventType.ToolGroupsChanged]: [keys.commands.toolsAll, keys.commands.toolGroups],
  [EventType.ScriptToolsChanged]: [keys.commands.toolsAll, keys.commands.toolGroups, keys.commands.skills],
};
