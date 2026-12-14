import type { QueryKey } from "@tanstack/react-query";

import { EventType } from "@agent-harness/event-bus";

import { keys } from "../../../client/Query";

export const AUTOMATION_INVALIDATES: Readonly<Record<string, readonly QueryKey[]>> = {
  [EventType.AutomationScriptChanged]: [keys.automation.all],
  [EventType.AutomationRunChanged]: [keys.automation.all],
  [EventType.AutomationGrantChanged]: [keys.automation.all],
  [EventType.AutomationArtifactChanged]: [keys.automation.all],
};
