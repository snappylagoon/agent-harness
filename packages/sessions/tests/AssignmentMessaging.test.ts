import { expect, mock, test } from "bun:test";
import { AiCallerSchema, AiRole, aiMessageFromText } from "@agent-harness/core";
import type { AiAgentResponse } from "@agent-harness/agent";
import { ASSIGNED_BY_CALL, DELEGATED_BY_CALL, ASSIGNMENT_FOLLOW_UP, DELEGATE_FOLLOW_UP, SessionRequestState, SessionTurnState, assignmentCallOf, newSession, newSessionRequest, subagentNameOf } from "../src/records";
import type { SessionTurn } from "../src/records";
import type { ISessionUnitOfWork } from "../src/repositories/UnitOfWork";
import { createSessionEnv } from "../src/services/Support";
import { newTurnRequest, turnRequestStored } from "../src/services/TurnRequest";
import { assignmentReplyKey, reportAssignmentFollowUp } from "../src/services/AssignmentMessages";
import { reportDelegateFollowUp } from "../src/services/DelegateMessages";

const caller = AiCallerSchema.parse({ id: "ann" });
const parent = newSession({ agentRef: "lead", sessionType: "chat", ownerId: caller.id });
const child = newSession({ agentRef: "builder", sessionType: "subagent", ownerId: caller.id, parentSessionId: parent.id });
const response = { answer: aiMessageFromText(AiRole.ASSISTANT, "done") } as AiAgentResponse;
const turn = (metadata: Record<string, string> = {}): SessionTurn => ({
  id: "child-turn", state: SessionTurnState.FinalAnswer,
  request: turnRequestStored(newTurnRequest({ caller, message: "follow up", metadata })),
}) as SessionTurn;

test.each([ASSIGNED_BY_CALL, DELEGATED_BY_CALL])("launch turn with %s does not send a second result", async (key) => {
  const appliedTo = mock(async () => { throw new Error("launch must not look for follow-up requests"); });
  const env = createSessionEnv({ uow: { requests: { appliedTo } } as unknown as ISessionUnitOfWork });
  expect(await reportAssignmentFollowUp(env, child, turn({ [key]: "call" }), response)).toBeNull();
  expect(appliedTo).not.toHaveBeenCalled();
});

test.each([ASSIGNMENT_FOLLOW_UP, DELEGATE_FOLLOW_UP])("replay of %s reuses the exact persisted reply key", async (marker) => {
  const applied = newSessionRequest({ sessionId: child.id, seq: 1, authorId: caller.id,
    content: aiMessageFromText(AiRole.USER, "follow up"), options: { [marker]: true } });
  const oldReply = newSessionRequest({ sessionId: parent.id, seq: 1, authorId: caller.id,
    content: aiMessageFromText(AiRole.USER, "stored result"), state: SessionRequestState.Applied,
    idempotencyKey: "delegate-reply:child-turn", appliedToTurnId: "parent-reply-turn" });
  const byKey = mock(async (_sessionId: string, key: string) => key === oldReply.idempotencyKey ? oldReply : null);
  const add = mock(async () => { throw new Error("must not create a second reply"); });
  const env = createSessionEnv({ uow: {
    sessions: { get: async () => parent }, sessionProjects: { get: async () => null },
    turns: { current: async () => null, get: async () => ({ id: "parent-reply-turn" }) },
    requests: { appliedTo: async () => [applied], byKey, get: async () => oldReply, add },
  } as unknown as ISessionUnitOfWork });
  expect(await reportAssignmentFollowUp(env, child, turn(), response)).toBe("parent-reply-turn");
  expect(byKey).toHaveBeenCalledWith(parent.id, "delegate-reply:child-turn");
  expect(add).not.toHaveBeenCalled();
});

test("legacy messaging entrypoint uses the same implementation and persisted key", () => {
  expect(reportDelegateFollowUp).toBe(reportAssignmentFollowUp);
  expect(assignmentReplyKey("abc")).toBe("delegate-reply:abc");
});

const provenanceCases: readonly { metadata: Record<string, string>; name: string; call: string }[] = [
  { metadata: { delegate: "old", delegated_by_call: "old-call" }, name: "old", call: "old-call" },
  { metadata: { subagent: "new", assigned_by_call: "new-call" }, name: "new", call: "new-call" },
  { metadata: { subagent: "new", delegate: "old", assigned_by_call: "new-call", delegated_by_call: "old-call" }, name: "new", call: "new-call" },
];

test.each(provenanceCases)("assignment provenance reads: $metadata", ({ metadata, name, call }) => {
  expect(subagentNameOf(metadata)).toBe(name);
  expect(assignmentCallOf(metadata)).toBe(call);
});
