import { IssueState, newId } from "@agent-harness/core";
import type { IssueActorKind, IssueCloseReason } from "@agent-harness/core";
import type { Init } from "./Init";

export type IssueLifecycle = { state: IssueState; closeReason: IssueCloseReason | null };

export type Issue = IssueLifecycle & {
  id: string;
  tenant: string;
  projectId: string;
  sessionId: string | null;
  parentId: string | null;
  milestoneId: string | null;
  number: number;
  title: string;
  body: string;
  assigneeKind: IssueActorKind | null;
  assigneeRef: string | null;
  createdByKind: IssueActorKind;
  createdByRef: string;
  externalRef: string | null;
  position: number;
  createdAt: Date;
  updatedAt: Date;
  closedAt: Date | null;
};

export function newIssue(init: Init<Issue, "tenant" | "projectId" | "title" | "createdByKind" | "createdByRef">): Issue {
  const now = new Date();
  return {
    id: newId(),
    sessionId: null,
    parentId: null,
    milestoneId: null,
    number: 0,
    body: "",
    state: IssueState.Open,
    closeReason: null,
    assigneeKind: null,
    assigneeRef: null,
    externalRef: null,
    position: 0,
    createdAt: now,
    updatedAt: now,
    closedAt: null,
    ...init,
  };
}
