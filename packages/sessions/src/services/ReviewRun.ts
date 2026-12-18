/**
 * The review run, in one place: a pure reducer over the issue state and the review facts. The call sites (the delegate runner,
 * the result notes, the issue close guard and the `issue_review` tool) ask `reviewStep` and act on the plain data it returns;
 * the model-facing texts and error texts stay at the call sites.
 *
 * | Event            | Decides                                                                                          |
 * |------------------|--------------------------------------------------------------------------------------------------|
 * | delegate_start   | review run or work run (any agent on an `in_review` issue is a review run; a scoped binding never is) |
 * | review_start     | a `reviewer` link and a comment, no state change, no lock                                        |
 * | turn_end         | the state the settle moves the issue to: a review run none; a work run `in_review` when completed |
 * | result_request   | whether the delegate result carries a review request                                             |
 * | close_request    | whether an agent's close of an `in_review` issue is refused (`issue_review_required`)            |
 * | review_tool      | the `issue_review` guard: refused (with a reason), close, or back to `in_progress`               |
 */

import { IssueState } from "@agent-harness/core";
import { AiJobState, AiTurnOutcome } from "@agent-harness/agent";

/** The most review runs a task gets; after that a result carries no request and a person decides. */
export const MAX_REVIEW_ROUNDS = 2;

/** The catalog agent whose finished result may carry a review request. */
export const REVIEWED_AGENT = "builder";

/** Where the issue stands for review, derived from its state and its `reviewer` links. */
export const ReviewPhase = {
  NotInReview: "not_in_review",
  InReview: "in_review",
  /** In review, and `MAX_REVIEW_ROUNDS` reviewer links exist. */
  ReviewsSpent: "reviews_spent",
} as const;
export type ReviewPhase = (typeof ReviewPhase)[keyof typeof ReviewPhase];

/** The facts the reducer needs of the issue: its state and its number of `reviewer` links. */
export type ReviewState = { readonly issueState: IssueState; readonly rounds: number };

/** What kind of run a delegation is. */
export const RunKind = { Review: "review", Work: "work" } as const;
export type RunKind = (typeof RunKind)[keyof typeof RunKind];

export const ReviewEventKind = {
  DelegateStart: "delegate_start",
  ReviewStart: "review_start",
  TurnEnd: "turn_end",
  ResultRequest: "result_request",
  CloseRequest: "close_request",
  ReviewTool: "review_tool",
} as const;
export type ReviewEventKind = (typeof ReviewEventKind)[keyof typeof ReviewEventKind];

/** Why the `issue_review` tool refuses; the call site owns the text of each. */
export const ReviewRefusal = { NoIssue: "no_issue", WrongNumber: "wrong_number", NotInReview: "not_in_review" } as const;
export type ReviewRefusal = (typeof ReviewRefusal)[keyof typeof ReviewRefusal];

export const ReviewVerdict = { Complete: "complete", Incomplete: "incomplete" } as const;
export type ReviewVerdict = (typeof ReviewVerdict)[keyof typeof ReviewVerdict];

export type ReviewEvent =
  | { readonly kind: typeof ReviewEventKind.DelegateStart; readonly scoped: boolean; readonly agent: string }
  | { readonly kind: typeof ReviewEventKind.ReviewStart }
  | { readonly kind: typeof ReviewEventKind.TurnEnd; readonly run: RunKind; readonly outcome: AiTurnOutcome }
  | { readonly kind: typeof ReviewEventKind.ResultRequest; readonly jobState: AiJobState; readonly agent: string; readonly settingReviewer: boolean }
  | { readonly kind: typeof ReviewEventKind.CloseRequest; readonly to: IssueState; readonly byAgent: boolean; readonly reviewRun: boolean; readonly settingReviewer: boolean }
  | { readonly kind: typeof ReviewEventKind.ReviewTool; readonly ownIssue: number | null; readonly number: number; readonly verdict: ReviewVerdict };

export type ReviewDecision =
  | { readonly kind: typeof ReviewEventKind.DelegateStart; readonly run: RunKind }
  | { readonly kind: typeof ReviewEventKind.ReviewStart; readonly link: true; readonly comment: true; readonly state: null }
  | { readonly kind: typeof ReviewEventKind.TurnEnd; readonly state: typeof IssueState.InReview | null }
  | { readonly kind: typeof ReviewEventKind.ResultRequest; readonly review: boolean }
  | { readonly kind: typeof ReviewEventKind.CloseRequest; readonly refused: boolean }
  | { readonly kind: typeof ReviewEventKind.ReviewTool; readonly refusal: ReviewRefusal | null; readonly to: typeof IssueState.Closed | typeof IssueState.InProgress | null };

export type ReviewTransition = { readonly phase: ReviewPhase; readonly decision: ReviewDecision };

/** The phase of an issue. */
export function phaseOf(state: ReviewState): ReviewPhase {
  if (state.issueState !== IssueState.InReview) return ReviewPhase.NotInReview;
  return state.rounds < MAX_REVIEW_ROUNDS ? ReviewPhase.InReview : ReviewPhase.ReviewsSpent;
}

/** Whether a delegation on an issue in `state` is a review run (it judges the finished work and never pulls the issue back). */
export function isReviewRun(issue: { readonly state: IssueState }): boolean {
  return issue.state === IssueState.InReview;
}

function stateAfter(state: ReviewState, issueState: IssueState): ReviewPhase {
  return phaseOf({ ...state, issueState });
}

/** The one transition function of the review run. Pure: the next phase and a decision; no I/O. */
export function reviewStep(state: ReviewState, event: ReviewEvent): ReviewTransition {
  const phase = phaseOf(state);
  switch (event.kind) {
    case ReviewEventKind.DelegateStart: {
      // KNOWN BUG 1 (kept): the agent is not looked at, any delegate on an `in_review` issue is a review run
      const run = !event.scoped && isReviewRun({ state: state.issueState }) ? RunKind.Review : RunKind.Work;
      return { phase: run === RunKind.Review ? phase : stateAfter(state, IssueState.InProgress), decision: { kind: event.kind, run } };
    }
    case ReviewEventKind.ReviewStart:
      // KNOWN BUG 2 (kept): no state change and no lock, so a second start proceeds, and the cap is not enforced here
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

/** The kind of run a delegation on an issue in `issueState` is, by `reviewStep`. */
export function runKindOf(issueState: IssueState, scoped: boolean, agent: string): RunKind {
  const { decision } = reviewStep({ issueState, rounds: 0 }, { kind: ReviewEventKind.DelegateStart, scoped, agent });
  return decision.kind === ReviewEventKind.DelegateStart ? decision.run : RunKind.Work;
}
