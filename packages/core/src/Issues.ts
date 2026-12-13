/**
 * The closed vocabularies of issues (docs/specs/PROJECT_WORKSPACE_PLAN.md, 3.5), spelled once. The entity is an `issue` in code and
 * on the wire; the app shows it as a task. The wire value is the string; producers and readers import the tables.
 */

/** Where an issue stands. `closed` carries an `IssueCloseReason`; a closed issue can be reopened. */
export const IssueState = { Open: "open", InProgress: "in_progress", InReview: "in_review", Closed: "closed" } as const;
export type IssueState = (typeof IssueState)[keyof typeof IssueState];
export const ISSUE_STATES = Object.values(IssueState) as [IssueState, ...IssueState[]];

/** Why an issue was closed: set exactly when the state is `closed`. */
export const IssueCloseReason = { Completed: "completed", NotPlanned: "not_planned", Duplicate: "duplicate" } as const;
export type IssueCloseReason = (typeof IssueCloseReason)[keyof typeof IssueCloseReason];
export const ISSUE_CLOSE_REASONS = Object.values(IssueCloseReason) as [IssueCloseReason, ...IssueCloseReason[]];

/** Who an assignee or an author is: a person (a caller id) or an agent (an agent name or session id). */
export const IssueActorKind = { Person: "person", Agent: "agent" } as const;
export type IssueActorKind = (typeof IssueActorKind)[keyof typeof IssueActorKind];
export const ISSUE_ACTOR_KINDS = Object.values(IssueActorKind) as [IssueActorKind, ...IssueActorKind[]];

/** What an `issue_events` row records. The log is append-only. */
export const IssueEventKind = {
  Created: "created",
  StateChanged: "state_changed",
  Reopened: "reopened",
  Assigned: "assigned",
  Labeled: "labeled",
  Unlabeled: "unlabeled",
  Commented: "commented",
  Updated: "updated",
} as const;
export type IssueEventKind = (typeof IssueEventKind)[keyof typeof IssueEventKind];
export const ISSUE_EVENT_KINDS = Object.values(IssueEventKind) as [IssueEventKind, ...IssueEventKind[]];

/** The one transition table: a state and the states it may move to. Moving out of `closed` is a reopen. */
export const ISSUE_TRANSITIONS: Readonly<Record<IssueState, readonly IssueState[]>> = {
  [IssueState.Open]: [IssueState.InProgress, IssueState.InReview, IssueState.Closed],
  [IssueState.InProgress]: [IssueState.Open, IssueState.InReview, IssueState.Closed],
  [IssueState.InReview]: [IssueState.Open, IssueState.InProgress, IssueState.Closed],
  [IssueState.Closed]: [IssueState.Open, IssueState.InProgress],
};

/** Whether an issue may move from `from` to `to`. The same state is not a transition. */
export function issueTransitionAllowed(from: IssueState, to: IssueState): boolean {
  return ISSUE_TRANSITIONS[from].includes(to);
}

/** Caps on issue text (it is untrusted input to an agent) and on a listing. */
export const ISSUE_LIMITS = {
  title: 200,
  body: 20_000,
  comment: 10_000,
  label: 50,
  labelsPerIssue: 20,
  defaultPageSize: 50,
  maxPageSize: 200,
} as const;

/** The four tools an agent files and moves issues with (`packages/sessions/src/IssueTools.ts`); the wire names, spelled once. */
export const ISSUE_CREATE = "issue_create";
export const ISSUE_UPDATE = "issue_update";
export const ISSUE_LIST = "issue_list";
export const ISSUE_COMMENT = "issue_comment";
export const ISSUE_TOOL_NAMES = [ISSUE_CREATE, ISSUE_UPDATE, ISSUE_LIST, ISSUE_COMMENT] as const;
export type IssueToolName = (typeof ISSUE_TOOL_NAMES)[number];
