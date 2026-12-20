
export const IssueState = { Open: "open", InProgress: "in_progress", InReview: "in_review", Closed: "closed" } as const;
export type IssueState = (typeof IssueState)[keyof typeof IssueState];
export const ISSUE_STATES = Object.values(IssueState) as [IssueState, ...IssueState[]];

export { MilestoneState } from "@agent-harness/protocol/MilestoneState";

export const IssueCloseReason = { Completed: "completed", NotPlanned: "not_planned", Duplicate: "duplicate" } as const;
export type IssueCloseReason = (typeof IssueCloseReason)[keyof typeof IssueCloseReason];
export const ISSUE_CLOSE_REASONS = Object.values(IssueCloseReason) as [IssueCloseReason, ...IssueCloseReason[]];

export const IssueActorKind = { Person: "person", Agent: "agent" } as const;
export type IssueActorKind = (typeof IssueActorKind)[keyof typeof IssueActorKind];
export const ISSUE_ACTOR_KINDS = Object.values(IssueActorKind) as [IssueActorKind, ...IssueActorKind[]];

export const IssueLinkRole = { Origin: "origin", Worker: "worker", Reviewer: "reviewer" } as const;
export type IssueLinkRole = (typeof IssueLinkRole)[keyof typeof IssueLinkRole];
export const ISSUE_LINK_ROLES = Object.values(IssueLinkRole) as [IssueLinkRole, ...IssueLinkRole[]];

export const IssueEventKind = {
  Created: "created",
  StateChanged: "state_changed",
  Reopened: "reopened",
  Assigned: "assigned",
  Labeled: "labeled",
  Unlabeled: "unlabeled",
  Commented: "commented",
  Updated: "updated",
  Linked: "linked",
} as const;
export type IssueEventKind = (typeof IssueEventKind)[keyof typeof IssueEventKind];
export const ISSUE_EVENT_KINDS = Object.values(IssueEventKind) as [IssueEventKind, ...IssueEventKind[]];

export const ISSUE_TRANSITIONS: Readonly<Record<IssueState, readonly IssueState[]>> = {
  [IssueState.Open]: [IssueState.InProgress, IssueState.InReview, IssueState.Closed],
  [IssueState.InProgress]: [IssueState.Open, IssueState.InReview, IssueState.Closed],
  [IssueState.InReview]: [IssueState.Open, IssueState.InProgress, IssueState.Closed],
  [IssueState.Closed]: [IssueState.Open, IssueState.InProgress],
};

export function issueTransitionAllowed(from: IssueState, to: IssueState): boolean {
  return ISSUE_TRANSITIONS[from].includes(to);
}

export const ISSUE_LIMITS = {
  title: 200,
  body: 20_000,
  comment: 10_000,
  label: 50,
  labelsPerIssue: 20,
  defaultPageSize: 50,
  maxPageSize: 200,
} as const;

export const ISSUE_READ = "issue_read";
export const ISSUE_WRITE = "issue_write";
export const ISSUE_REVIEW = "issue_review";
export const ISSUE_TOOL_NAMES = [ISSUE_READ, ISSUE_WRITE, ISSUE_REVIEW] as const;
export type IssueToolName = (typeof ISSUE_TOOL_NAMES)[number];
export const IssueReviewResult = { Complete: "complete", Incomplete: "incomplete" } as const;
export type IssueReviewResult = (typeof IssueReviewResult)[keyof typeof IssueReviewResult];
export const ISSUE_REVIEW_RESULTS = Object.values(IssueReviewResult) as [IssueReviewResult, ...IssueReviewResult[]];
export const IssueReadOp = { List: "list" } as const;
export type IssueReadOp = (typeof IssueReadOp)[keyof typeof IssueReadOp];
export const IssueReadScope = { Project: "project", Session: "session" } as const;
export type IssueReadScope = (typeof IssueReadScope)[keyof typeof IssueReadScope];
export const IssueWriteOp = { Create: "create", Update: "update", Comment: "comment" } as const;
export type IssueWriteOp = (typeof IssueWriteOp)[keyof typeof IssueWriteOp];
