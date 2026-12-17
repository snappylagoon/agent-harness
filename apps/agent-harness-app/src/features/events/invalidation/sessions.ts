import type { QueryKey } from "@tanstack/react-query";

import { EventType } from "@agent-harness/event-bus";

import { keys } from "../../../client/Query";
import { DELEGATE, SESSION, SESSION_COUNTED, TURN_ENDED } from "./Keys";

/** Sessions, turns, jobs, delegates and the turn queue. The queue and the transcript are under `sessions`; a turn may start delegates, so the agents follow it. */
export const SESSION_INVALIDATES: Readonly<Record<string, readonly QueryKey[]>> = {
  [EventType.SessionCreated]: SESSION_COUNTED,
  [EventType.SessionUpdated]: [...SESSION_COUNTED, keys.agents.all],
  [EventType.SessionDeleted]: [...SESSION_COUNTED, keys.agents.all, keys.automation.all, keys.browser.all],
  [EventType.TurnStarted]: DELEGATE,
  [EventType.TurnEnded]: TURN_ENDED,
  [EventType.TurnFailed]: TURN_ENDED,
  [EventType.TurnCancelled]: TURN_ENDED,
  [EventType.TurnWaiting]: [keys.sessions.all, keys.approvals.all],
  [EventType.TurnCancelRequested]: [keys.sessions.all],
  [EventType.TurnSteered]: [keys.sessions.all],
  [EventType.TurnQueueChanged]: [keys.sessions.all],
  [EventType.JobStarted]: DELEGATE,
  [EventType.JobFinished]: DELEGATE,
  [EventType.JobFailed]: DELEGATE,
  [EventType.DelegateStarted]: DELEGATE,
  [EventType.DelegateFinished]: DELEGATE,
  [EventType.MemoryChanged]: [keys.memory.all],
  [EventType.ToolGroupsChanged]: [keys.commands.toolsAll, keys.commands.toolGroups],
  [EventType.ScriptToolsChanged]: [keys.commands.toolsAll, keys.commands.toolGroups, keys.commands.skills],
};
