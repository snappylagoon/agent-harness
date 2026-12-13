import { IssueState, newId } from "@agent-harness/core";
import type { IssueActorKind, IssueCloseReason } from "@agent-harness/core";
import type { Init } from "./Init";

/** The state of an issue and why it was closed; `closeReason` is set exactly when `state` is `closed`. */
export type IssueLifecycle = { state: IssueState; closeReason: IssueCloseReason | null };

/**
 * An issue (`issues`, the app's "task"): a unit of work on a project, optionally on one chat's board (`sessionId`). `number` is
 * per project and given by the repository when the issue is created. `updatedAt` is the compare-and-set token of a write.
 * `closeReason` is set exactly when `state` is `closed`. No foreign key.
 */
export type Issue = IssueLifecycle & {
  id: string;
  tenant: string;
  projectId: string;
  sessionId: string | null;
  parentId: string | null;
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
