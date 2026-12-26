import type { QueryKey } from "@tanstack/react-query";

import { EventType } from "@agent-harness/event-bus";

import { keys } from "../../../client/Query";

const APPROVAL_ACTIVITY = [keys.approvals.all, keys.sessions.attentionAll, keys.sessions.activity, keys.subagents.all];

export const APPROVAL_INVALIDATES: Readonly<Record<string, readonly QueryKey[]>> = {
  [EventType.ApprovalAsked]: APPROVAL_ACTIVITY,
  [EventType.ApprovalSettled]: APPROVAL_ACTIVITY,
  [EventType.ApprovalClaimed]: [keys.approvals.all],
  [EventType.ApprovalReleased]: [keys.approvals.all],
};
