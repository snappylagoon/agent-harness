
import { IssueState } from "@agent-harness/core";
import { AiJobState, AiTurnOutcome } from "@agent-harness/agent";

export const MAX_REVIEW_ROUNDS = 2;

export const REVIEWED_AGENT = "builder";

export const ReviewPhase = {
  NotInReview: "not_in_review",
  InReview: "in_review",
  ReviewsSpent: "reviews_spent",
} as const;
export type ReviewPhase = (typeof ReviewPhase)[keyof typeof ReviewPhase];

export type ReviewState = { readonly issueState: IssueState; readonly rounds: number };

export const RunKind = { Review: "review", Work: "work" } as const;
export type RunKind = (typeof RunKind)[keyof typeof RunKind];

export const ReviewEventKind = {
  AssignmentStart: "assignment_start",
  /** @deprecated Legacy event input. */
  DelegateStart: "delegate_start",
  ReviewStart: "review_start",
  TurnEnd: "turn_end",
  ResultRequest: "result_request",
  CloseRequest: "close_request",
  ReviewTool: "review_tool",
} as const;
export type ReviewEventKind = (typeof ReviewEventKind)[keyof typeof ReviewEventKind];

export const ReviewRefusal = { NoIssue: "no_issue", WrongNumber: "wrong_number", NotInReview: "not_in_review" } as const;
export type ReviewRefusal = (typeof ReviewRefusal)[keyof typeof ReviewRefusal];

export const ReviewVerdict = { Complete: "complete", Incomplete: "incomplete" } as const;
export type ReviewVerdict = (typeof ReviewVerdict)[keyof typeof ReviewVerdict];

export type ReviewEvent =
  | { readonly kind: typeof ReviewEventKind.AssignmentStart | typeof ReviewEventKind.DelegateStart; readonly scoped: boolean; readonly agent: string }
  | { readonly kind: typeof ReviewEventKind.ReviewStart }
  | { readonly kind: typeof ReviewEventKind.TurnEnd; readonly run: RunKind; readonly outcome: AiTurnOutcome }
  | { readonly kind: typeof ReviewEventKind.ResultRequest; readonly jobState: AiJobState; readonly agent: string; readonly settingReviewer: boolean }
  | { readonly kind: typeof ReviewEventKind.CloseRequest; readonly to: IssueState; readonly byAgent: boolean; readonly reviewRun: boolean; readonly settingReviewer: boolean }
  | { readonly kind: typeof ReviewEventKind.ReviewTool; readonly ownIssue: number | null; readonly number: number; readonly verdict: ReviewVerdict };

export type ReviewDecision =
  | { readonly kind: typeof ReviewEventKind.AssignmentStart | typeof ReviewEventKind.DelegateStart; readonly run: RunKind }
  | { readonly kind: typeof ReviewEventKind.ReviewStart; readonly link: true; readonly comment: true; readonly state: null }
  | { readonly kind: typeof ReviewEventKind.TurnEnd; readonly state: typeof IssueState.InReview | null }
  | { readonly kind: typeof ReviewEventKind.ResultRequest; readonly review: boolean }
  | { readonly kind: typeof ReviewEventKind.CloseRequest; readonly refused: boolean }
  | { readonly kind: typeof ReviewEventKind.ReviewTool; readonly refusal: ReviewRefusal | null; readonly to: typeof IssueState.Closed | typeof IssueState.InProgress | null };

export type ReviewTransition = { readonly phase: ReviewPhase; readonly decision: ReviewDecision };

export function phaseOf(state: ReviewState): ReviewPhase {
  if (state.issueState !== IssueState.InReview) return ReviewPhase.NotInReview;
  return state.rounds < MAX_REVIEW_ROUNDS ? ReviewPhase.InReview : ReviewPhase.ReviewsSpent;
}

export function isReviewRun(issue: { readonly state: IssueState }): boolean {
  return issue.state === IssueState.InReview;
}

function stateAfter(state: ReviewState, issueState: IssueState): ReviewPhase {
  return phaseOf({ ...state, issueState });
}

export function reviewStep(state: ReviewState, event: ReviewEvent): ReviewTransition {
  const phase = phaseOf(state);
  switch (event.kind) {
    case ReviewEventKind.AssignmentStart:
    case ReviewEventKind.DelegateStart: {
      const run = !event.scoped && isReviewRun({ state: state.issueState }) ? RunKind.Review : RunKind.Work;
      return { phase: run === RunKind.Review ? phase : stateAfter(state, IssueState.InProgress), decision: { kind: event.kind, run } };
    }
    case ReviewEventKind.ReviewStart:
      return { phase, decision: { kind: event.kind, link: true, comment: true, state: null } };
    case ReviewEventKind.TurnEnd: {
      const moves = event.run === RunKind.Work && event.outcome === AiTurnOutcome.Completed;
      return { phase: moves ? stateAfter(state, IssueState.InReview) : phase, decision: { kind: event.kind, state: moves ? IssueState.InReview : null } };
    }
    case ReviewEventKind.ResultRequest: {
      const review = event.jobState === AiJobState.Succeeded && event.agent === REVIEWED_AGENT && event.settingReviewer && phase === ReviewPhase.InReview;
      return { phase, decision: { kind: event.kind, review } };
    }
    case ReviewEventKind.CloseRequest: {
      const refused = state.issueState === IssueState.InReview && event.to === IssueState.Closed && !event.reviewRun && event.byAgent && event.settingReviewer;
      return { phase, decision: { kind: event.kind, refused } };
    }
    case ReviewEventKind.ReviewTool: {
      const refusal = event.ownIssue === null ? ReviewRefusal.NoIssue : event.number !== event.ownIssue ? ReviewRefusal.WrongNumber : state.issueState !== IssueState.InReview ? ReviewRefusal.NotInReview : null;
      if (refusal !== null) return { phase, decision: { kind: event.kind, refusal, to: null } };
      const to = event.verdict === ReviewVerdict.Complete ? IssueState.Closed : IssueState.InProgress;
      return { phase: stateAfter(state, to), decision: { kind: event.kind, refusal: null, to } };
    }
  }
}

export function runKindOf(issueState: IssueState, scoped: boolean, agent: string): RunKind {
  const { decision } = reviewStep({ issueState, rounds: 0 }, { kind: ReviewEventKind.AssignmentStart, scoped, agent });
  return decision.kind === ReviewEventKind.AssignmentStart ? decision.run : RunKind.Work;
}
