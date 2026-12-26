import type { QueryKey } from "@tanstack/react-query";

import { EventType } from "@agent-harness/event-bus";

import { keys } from "../../../client/Query";

export const APPROVAL_INVALIDATES: Readonly<Record<string, readonly QueryKey[]>> = {
  [EventType.ApprovalAsked]: [keys.approvals.all, keys.sessions.all, keys.subagents.all],
  [EventType.ApprovalSettled]: [keys.approvals.all, keys.sessions.all, keys.subagents.all],
  [EventType.ApprovalClaimed]: [keys.approvals.all, keys.sessions.all],
  [EventType.ApprovalReleased]: [keys.approvals.all, keys.sessions.all],
};
