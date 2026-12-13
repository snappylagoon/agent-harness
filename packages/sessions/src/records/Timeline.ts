import { newId } from "@agent-harness/core/Ids";
import type { Init } from "./Init";

/** A timeline is an ordered view over turns, so a branch copies membership and never turns. */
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
  /** The shared prefix ends here. */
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

/** Which turns a timeline holds, in order. A branch copies these rows, never the turns. */
export type SessionTimelineTurn = {
  timelineId: string;
  turnId: string;
  depth: number;
};
