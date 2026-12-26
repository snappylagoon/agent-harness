import { describe, expect, test } from "bun:test";

import { EventType } from "@agent-harness/event-bus";
import { AttentionTier, DelegateState, DelegateStateCause } from "@agent-harness/client-sdk";
import { SessionActivity } from "@agent-harness/protocol";
import { keys } from "@agent-harness/app/client/Query";
import { activeProjectsOf } from "@agent-harness/app/features/activity/useActivity";
import { EVERYTHING } from "@agent-harness/app/features/events/invalidation";
import { invalidatesOf } from "@agent-harness/app/features/events/useBusInvalidation";
import { RowIndicator, rowIndicatorOf } from "@agent-harness/app/features/sidebar/Grouping";
import { Mark, shownState } from "@agent-harness/app/features/subagents/States";

const { Turn, Background } = SessionActivity;

describe("a session row's indicator", () => {
  test.each([
    [Turn, AttentionTier.Idle, false, RowIndicator.Turn],
    [Background, AttentionTier.RecentlyDone, false, RowIndicator.Background],
    [undefined, AttentionTier.Working, false, RowIndicator.None],
    [undefined, AttentionTier.RecentlyDone, false, RowIndicator.DoneUnseen],
    [undefined, AttentionTier.RecentlyDone, true, RowIndicator.None],
    [undefined, undefined, false, RowIndicator.None],
  ] as const)("activity %p, tier %p, current %p gives %s", (activity, tier, current, expected) => {
    expect(rowIndicatorOf(activity, tier, current)).toBe(expected);
  });
});

describe("a subagent row", () => {
  test.each([
    [DelegateState.Working, null, Turn, "Working", Mark.Spinner],
    [DelegateState.Working, null, Background, "Background work", Mark.Spinner],
    [DelegateState.Working, null, undefined, "Working", Mark.Clock],
    [DelegateState.Done, null, Background, "Background work", Mark.Spinner],
    [DelegateState.Blocked, null, Background, "Needs you", Mark.Shield],
    [DelegateState.Unknown, DelegateStateCause.Failed, Background, "Failed", Mark.Cross],
  ] as const)("%s (%p) with activity %p reads %s", (state, cause, activity, label, mark) => {
    expect(shownState({ state, cause }, activity)).toEqual({ label, mark });
  });
});

test("a project is active when any of its sessions is, and a session of no project counts for none", () => {
  const items = [{ sessionId: "a", projectId: "p1", activity: Background }, { sessionId: "b", projectId: null, activity: Turn }];
  expect([...activeProjectsOf(items)]).toEqual(["p1"]);
});

const refreshes = (list: readonly (readonly unknown[])[]): boolean => list.some((key) => key.every((part, index) => part === keys.sessions.activity[index]));

test.each([
  EventType.TurnStarted, EventType.TurnWaiting, EventType.TurnEnded, EventType.TurnFailed, EventType.TurnCancelled,
  EventType.JobStarted, EventType.JobFinished, EventType.JobFailed, EventType.AssignmentStarted, EventType.AssignmentFinished,
  EventType.ProcessStarted, EventType.ProcessExited, EventType.ApprovalAsked, EventType.ApprovalSettled,
  EventType.SessionQuestionAsked, EventType.SessionApprovalAsked, EventType.SessionDeleted, EventType.SessionProjectChanged, EventType.ProjectDeleted,
])("%s refreshes the activity, also when it names a session", (type) => {
  expect(refreshes(invalidatesOf(type))).toBe(true);
  expect(refreshes(invalidatesOf(type, { session_id: "s1" }))).toBe(true);
});

test("a reconnect refreshes the activity", () => {
  expect(refreshes(EVERYTHING)).toBe(true);
});
