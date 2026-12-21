import { describe, expect, test } from "bun:test";
import { NOTIFICATION_TITLES, NotificationKind } from "@agent-harness/agent";
import { EventType } from "@agent-harness/event-bus";
import { matchRules, type RecipientContext, resolveRecipients, LOCAL_PERSON_ID } from "@agent-harness/notifications";
import { busEvent, ended, issueEvent, waiting } from "./Support";

describe("the rules table", () => {
  const cases = [
    ["approval waits", waiting("approval", "a1"), NotificationKind.ApprovalNeeded, "a1"],
    ["a committed session approval", busEvent(EventType.SessionApprovalAsked, { session_id: "s1", ask_id: "a1" }), NotificationKind.ApprovalNeeded, "a1"],
    ["question waits", waiting("question", "q1"), NotificationKind.QuestionWaiting, "q1"],
    ["a committed session question", busEvent(EventType.SessionQuestionAsked, { session_id: "s1", ask_id: "q1" }), NotificationKind.QuestionWaiting, "q1"],
    ["turn finished (storage final_answer)", ended("final_answer"), NotificationKind.TurnFinished, "s1"],
    ["turn completed (legacy completed)", ended("completed"), NotificationKind.TurnFinished, "s1"],
    ["turn exhausted", ended("exhausted"), NotificationKind.TurnFailed, "s1"],
    ["turn timed out", ended("timed_out"), NotificationKind.TurnFailed, "s1"],
    ["turn failed", busEvent(EventType.TurnFailed, { session_id: "s1", turn_id: "t1", state: "failed" }), NotificationKind.TurnFailed, "s1"],
    ["turn cancelled", busEvent(EventType.TurnCancelled, { session_id: "s1", turn_id: "t1", state: "canceled" }), NotificationKind.TurnFailed, "s1"],
  ] as const;
  test.each(cases)("%s", (_name, event, kind, subject) => {
    expect(matchRules(event)).toMatchObject({ kind, title: NOTIFICATION_TITLES[kind], sessionId: "s1", subject });
  });

  test("suspending on a committed question does not notify again", () => {
    const event = waiting("question", "q1");
    expect(matchRules({ ...event, data: { ...event.data, suspended: true } })).toBeNull();
  });

  test("a self-edit approval request notifies, keyed by its approval id, for no session", () => {
    const event = { ...busEvent(EventType.SelfEditApprovalRequested, { approval_id: "ap1" }), subject: null };
    expect(matchRules(event)).toMatchObject({ kind: NotificationKind.SelfEditApproval, title: NOTIFICATION_TITLES[NotificationKind.SelfEditApproval], sessionId: null, subject: "ap1" });
  });

  const assigned = (kind: string, actor: string | null) =>
    issueEvent(EventType.IssueAssigned, { issue_id: "i1", project_id: "p1", assignee_kind: kind, assignee_ref: "bob", ...(actor === null ? {} : { actor_id: actor }) });
  const commented = (actor: string) => issueEvent(EventType.IssueCommented, { issue_id: "i1", project_id: "p1", actor_id: actor });
  const ctx: RecipientContext = {
    ownerOf: async (sessionId) => (sessionId === "s1" ? "alice" : null),
    eligibleApproversOf: async () => ["alice", "carol"],
    issueOf: async () => ({ assigneeKind: "person", assigneeRef: "bob", createdBy: "alice" }),
  };
  const people: [string, ReturnType<typeof waiting>, RecipientContext, string[]][] = [
    ["turn finished -> the owner", ended("completed"), ctx, ["alice"]],
    ["turn finished, unknown owner -> the local person", ended("completed", "s2"), ctx, [LOCAL_PERSON_ID]],
    ["turn finished, no context -> the local person", ended("completed"), {}, [LOCAL_PERSON_ID]],
    ["question -> the owner", waiting("question", "q1"), ctx, ["alice"]],
    ["approval -> the eligible approvers", waiting("approval", "a1"), ctx, ["alice", "carol"]],
    ["approval, no context -> the local person", waiting("approval", "a1"), {}, [LOCAL_PERSON_ID]],
    ["issue assigned to a person -> the assignee", assigned("person", "alice"), ctx, ["bob"]],
    ["issue assigned by the assignee -> nobody", assigned("person", "bob"), ctx, []],
    ["issue comment by the creator -> the assignee", commented("alice"), ctx, ["bob"]],
    ["issue comment by the assignee -> the creator", commented("bob"), ctx, ["alice"]],
    ["issue comment by a third person -> assignee and creator", commented("dave"), ctx, ["bob", "alice"]],
    ["issue comment, no issue known -> nobody", commented("dave"), {}, []],
  ];
  test.each(people)("recipient resolution table: %s", async (_name, event, context, expected) => {
    const match = matchRules(event);
    expect(match).not.toBeNull();
    expect(await resolveRecipients(match as NonNullable<typeof match>, event, context)).toEqual(expected);
  });

  test("an issue assigned to an agent notifies nobody and an issue event has no session", () => {
    expect(matchRules(assigned("agent", "alice"))).toBeNull();
    expect(matchRules(assigned("person", "alice"))).toMatchObject({ kind: NotificationKind.IssueAssigned, sessionId: null, subject: "i1" });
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
