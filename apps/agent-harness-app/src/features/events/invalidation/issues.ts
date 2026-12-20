import type { QueryKey } from "@tanstack/react-query";

import { EventType } from "@agent-harness/event-bus";

import { keys } from "../../../client/Query";

export const ISSUE_INVALIDATES: Readonly<Record<string, readonly QueryKey[]>> = {
  [EventType.IssueCreated]: [keys.issues.all],
  [EventType.IssueUpdated]: [keys.issues.all],
  [EventType.IssueMilestoneChanged]: [keys.issues.all],
  [EventType.IssueCommented]: [keys.issues.all],
  [EventType.IssueAssigned]: [keys.issues.all],
};
