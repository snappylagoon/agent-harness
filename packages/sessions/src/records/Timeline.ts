import { newId } from "@agent-harness/core/Authoring";
import type { Init } from "./Init";

export const BranchReason = {
  Root: "root",
  Regenerate: "regenerate",
  Edit: "edit",
} as const;
export type BranchReason = (typeof BranchReason)[keyof typeof BranchReason];

export type SessionTimeline = {
  sessionId: string;
  id: string;
  parentTimelineId: string | null;
  branchedFromTurnId: string | null;
  branchReason: BranchReason;
  createdBy: string | null;
  createdAt: Date | null;
};

export function newSessionTimeline(init: Init<SessionTimeline, "sessionId">): SessionTimeline {
  return {
    id: newId(),
    parentTimelineId: null,
    branchedFromTurnId: null,
    branchReason: BranchReason.Root,
    createdBy: null,
    createdAt: null,
    ...init,
  };
}

export type SessionTimelineTurn = {
  timelineId: string;
  turnId: string;
  depth: number;
};
