import { describe, expect, test } from "bun:test";
import { NOTIFICATION_TITLES, NotificationKind } from "@agent-harness/agent";
import { EventType } from "@agent-harness/event-bus";
import { matchRules } from "@agent-harness/notifications";
import { busEvent, ended, waiting } from "./Support";

describe("the rules table", () => {
  const cases = [
    ["approval waits", waiting("approval", "a1"), NotificationKind.ApprovalNeeded, "a1"],
    ["question waits", waiting("question", "q1"), NotificationKind.QuestionWaiting, "q1"],
    ["turn completed", ended("completed"), NotificationKind.TurnFinished, "s1"],
    ["turn failed", busEvent(EventType.TurnFailed, { session_id: "s1", turn_id: "t1", state: "failed" }), NotificationKind.TurnFailed, "s1"],
    ["turn cancelled", busEvent(EventType.TurnCancelled, { session_id: "s1", turn_id: "t1", state: "canceled" }), NotificationKind.TurnFailed, "s1"],
  ] as const;
  test.each(cases)("%s", (_name, event, kind, subject) => {
    expect(matchRules(event)).toEqual({ kind, title: NOTIFICATION_TITLES[kind], sessionId: "s1", subject });
  });

  test("a self-edit approval request notifies, keyed by its approval id, for no session", () => {
    const event = { ...busEvent(EventType.SelfEditApprovalRequested, { approval_id: "ap1" }), subject: null };
    expect(matchRules(event)).toEqual({ kind: NotificationKind.SelfEditApproval, title: NOTIFICATION_TITLES[NotificationKind.SelfEditApproval], sessionId: null, subject: "ap1" });
  });

  const none = [
    ["a waiting turn with another reason", waiting("other", "a1")],
    ["a turn that ended in another state", ended("failed")],
    ["an event no rule names", busEvent(EventType.TurnStarted, { session_id: "s1" })],
  ] as const;
  test.each(none)("%s matches nothing", (_name, event) => {
    expect(matchRules(event)).toBeNull();
  });
});
