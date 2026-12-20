import { MilestoneState, newId } from "@agent-harness/core";
import type { Init } from "./Init";

export type Milestone = {
  id: string;
  tenant: string;
  projectId: string;
  title: string;
  state: MilestoneState;
  createdAt: Date;
  updatedAt: Date;
};

export function newMilestone(init: Init<Milestone, "tenant" | "projectId" | "title">): Milestone {
  const now = new Date();
  return { id: newId(), state: MilestoneState.Open, createdAt: now, updatedAt: now, ...init };
}
