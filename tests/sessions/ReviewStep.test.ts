import { describe, expect, test } from "bun:test";

import { IssueState } from "@agent-harness/core";
import { AiJobState, AiTurnOutcome } from "@agent-harness/agent";
import {
  MAX_REVIEW_ROUNDS,
  REVIEWED_AGENT,
  ReviewEventKind,
  ReviewPhase,
  ReviewRefusal,
  ReviewVerdict,
  RunKind,
  phaseOf,
  reviewStep,
  type ReviewEvent,
  type ReviewState,
} from "@agent-harness/sessions/services/ReviewRun";

const inReview = (rounds = 0): ReviewState => ({ issueState: IssueState.InReview, rounds });
const inProgress: ReviewState = { issueState: IssueState.InProgress, rounds: 0 };

describe("the phase of an issue", () => {
  test.each<[string, ReviewState, ReviewPhase]>([
    ["open", { issueState: IssueState.Open, rounds: 0 }, ReviewPhase.NotInReview],
    ["in progress", inProgress, ReviewPhase.NotInReview],
    ["closed", { issueState: IssueState.Closed, rounds: 0 }, ReviewPhase.NotInReview],
    ["in review, round 0", inReview(0), ReviewPhase.InReview],
    ["in review, round 1", inReview(1), ReviewPhase.InReview],
    ["in review, round 2", inReview(MAX_REVIEW_ROUNDS), ReviewPhase.ReviewsSpent],
  ])("%s", (_name, state, want) => {
    expect(phaseOf(state)).toBe(want);
  });
});

describe("a delegation starts", () => {
  const start = (scoped: boolean, agent = "builder"): ReviewEvent => ({ kind: ReviewEventKind.DelegateStart, scoped, agent });
  test.each<[string, ReviewState, ReviewEvent, RunKind]>([
    ["open issue: work run", { issueState: IssueState.Open, rounds: 0 }, start(false), RunKind.Work],
    ["in progress: work run", inProgress, start(false), RunKind.Work],
    ["closed: work run", { issueState: IssueState.Closed, rounds: 0 }, start(false), RunKind.Work],
    ["in review: review run", inReview(), start(false, "reviewer"), RunKind.Review],
    ["in review, scoped binding: never a review run", inReview(), start(true), RunKind.Work],
    ["KNOWN BUG 1 (kept): any delegate on an in_review issue is a review run", inReview(), start(false, "explorer"), RunKind.Review],
  ])("%s", (_name, state, event, run) => {
    expect(reviewStep(state, event).decision).toEqual({ kind: ReviewEventKind.DelegateStart, run });
  });
});

describe("a review run starts", () => {
  test.each<[string, ReviewState]>([
    ["round 0: a link and a comment, no state change", inReview(0)],
    ["KNOWN BUG 2 (kept): a second review run starts while one is open, and a third is not refused", inReview(MAX_REVIEW_ROUNDS)],
  ])("%s", (_name, state) => {
    const step = reviewStep(state, { kind: ReviewEventKind.ReviewStart });
    expect(step.decision).toEqual({ kind: ReviewEventKind.ReviewStart, link: true, comment: true, state: null });
    expect(step.phase).toBe(phaseOf(state));
  });
});

describe("the settle of a turn end", () => {
  test.each<[string, RunKind, AiTurnOutcome, typeof IssueState.InReview | null]>([
    ["work run completed moves to in_review", RunKind.Work, AiTurnOutcome.Completed, IssueState.InReview],
    ["work run failed leaves the state", RunKind.Work, AiTurnOutcome.Failed, null],
    ["work run canceled leaves the state", RunKind.Work, AiTurnOutcome.Canceled, null],
    ["work run exhausted leaves the state", RunKind.Work, AiTurnOutcome.Exhausted, null],
    ["work run suspended leaves the state", RunKind.Work, AiTurnOutcome.Suspended, null],
    ["review run completed never moves the issue", RunKind.Review, AiTurnOutcome.Completed, null],
    ["review run failed leaves the state", RunKind.Review, AiTurnOutcome.Failed, null],
  ])("%s", (_name, run, outcome, state) => {
    expect(reviewStep(inProgress, { kind: ReviewEventKind.TurnEnd, run, outcome }).decision).toEqual({ kind: ReviewEventKind.TurnEnd, state });
  });
});

describe("the review request on a result", () => {
  const ok: { jobState: AiJobState; agent: string; settingReviewer: boolean } = { jobState: AiJobState.Succeeded, agent: REVIEWED_AGENT, settingReviewer: true };
  const ask = (patch: Partial<typeof ok>): ReviewEvent => ({ kind: ReviewEventKind.ResultRequest, ...ok, ...patch });
  test.each<[string, ReviewState, ReviewEvent, boolean]>([
    ["round 0", inReview(0), ask({}), true],
    ["round 1", inReview(1), ask({}), true],
    ["round 2", inReview(2), ask({}), false],
    ["setting off", inReview(0), ask({ settingReviewer: false }), false],
    ["another agent", inReview(0), ask({ agent: "explorer" }), false],
    ["a failed job", inReview(0), ask({ jobState: AiJobState.Failed }), false],
    ["issue in progress", inProgress, ask({}), false],
  ])("%s", (_name, state, event, review) => {
    expect(reviewStep(state, event).decision).toEqual({ kind: ReviewEventKind.ResultRequest, review });
  });
});

describe("the close guard", () => {
  const close = (patch: Partial<Extract<ReviewEvent, { kind: typeof ReviewEventKind.CloseRequest }>>): ReviewEvent => ({
    kind: ReviewEventKind.CloseRequest,
    to: IssueState.Closed,
    byAgent: true,
    reviewRun: false,
    settingReviewer: true,
    ...patch,
  });
  test.each<[string, ReviewState, ReviewEvent, boolean]>([
    ["an agent closes an in_review issue: refused", inReview(), close({}), true],
    ["by a review run: allowed", inReview(), close({ reviewRun: true }), false],
    ["by a person: allowed", inReview(), close({ byAgent: false }), false],
    ["setting off: allowed", inReview(), close({ settingReviewer: false }), false],
    ["issue in progress: allowed", inProgress, close({}), false],
    ["to another state: allowed", inReview(), close({ to: IssueState.InProgress }), false],
  ])("%s", (_name, state, event, refused) => {
    expect(reviewStep(state, event).decision).toEqual({ kind: ReviewEventKind.CloseRequest, refused });
  });
});

describe("the issue_review guard", () => {
  const tool = (ownIssue: number | null, verdict: ReviewVerdict, number = 4): ReviewEvent => ({ kind: ReviewEventKind.ReviewTool, ownIssue, number, verdict });
  test.each<[string, ReviewState, ReviewEvent, ReviewRefusal | null, typeof IssueState.Closed | typeof IssueState.InProgress | null]>([
    ["no label: refused", inReview(), tool(null, ReviewVerdict.Complete), ReviewRefusal.NoIssue, null],
    ["another number: refused", inReview(), tool(5, ReviewVerdict.Complete), ReviewRefusal.WrongNumber, null],
    ["issue not in review: refused", inProgress, tool(4, ReviewVerdict.Complete), ReviewRefusal.NotInReview, null],
    ["complete: closed", inReview(), tool(4, ReviewVerdict.Complete), null, IssueState.Closed],
    ["incomplete: back to in_progress", inReview(), tool(4, ReviewVerdict.Incomplete), null, IssueState.InProgress],
  ])("%s", (_name, state, event, refusal, to) => {
    expect(reviewStep(state, event).decision).toEqual({ kind: ReviewEventKind.ReviewTool, refusal, to });
  });
});
