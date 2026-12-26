import { expect, mock, test } from "bun:test";
import { treeSlots } from "@agent-harness/agent";
import type { AiDelegate } from "@agent-harness/agent/Delegates";
import { newSession } from "../src/records";
import type { ISessionUnitOfWork } from "../src/repositories/UnitOfWork";
import { createSessionEnv } from "../src/services/Support";
import { SessionAssignmentRunner, type TrustedAssignmentToolBoundary } from "../src/services/SessionAssignmentRunner";
import { SessionDelegateRunner } from "../src/services/SessionSubAgents";
import { IssueState } from "@agent-harness/core";
import { ReviewEventKind, RunKind, reviewStep } from "../src/services/ReviewRun";

test.each([
  { inputName: "assignment", failure: "aborted" },
  { inputName: "delegate", failure: "aborted" },
  { inputName: "assignment", failure: "validation" },
  { inputName: "delegate", failure: "validation" },
] as const)("$inputName: $failure before creation releases the tree reservation", async ({ inputName, failure }) => {
  const parent = newSession({ agentRef: "lead", sessionType: "chat", ownerId: "ann" });
  const startTurn = mock(async () => { throw new Error("must not create a child"); });
  const validate = mock(async () => { throw new Error("invalid boundary"); });
  const env = createSessionEnv({ uow: { sessions: { get: async () => parent }, commit: async () => {} } as unknown as ISessionUnitOfWork });
  const runner = new SessionAssignmentRunner(env, { startTurn } as never, parent.id, null, null, {}, undefined,
    { validate } as unknown as TrustedAssignmentToolBoundary);
  const controller = new AbortController();
  if (failure === "aborted") controller.abort();
  const assignment = { name: "builder" } as AiDelegate;
  const common = { signal: controller.signal, task: "build", callId: "call", caller: null, approver: null, instructions: undefined, budget: {} };
  const input = inputName === "assignment" ? { ...common, assignment } : { ...common, delegate: assignment };
  await expect(runner.run(input)).rejects.toThrow(failure === "aborted" ? "cancelled before creation" : "invalid boundary");
  expect(treeSlots.running(parent.id)).toBe(0);
  expect(startTurn).not.toHaveBeenCalled();
  expect(validate).toHaveBeenCalledTimes(failure === "aborted" ? 0 : 1);
});

test("legacy runner export preserves constructor identity", () => {
  expect(SessionDelegateRunner).toBe(SessionAssignmentRunner);
});

test.each([
  { kind: ReviewEventKind.AssignmentStart, scoped: false, run: RunKind.Review },
  { kind: ReviewEventKind.DelegateStart, scoped: false, run: RunKind.Review },
  { kind: ReviewEventKind.AssignmentStart, scoped: true, run: RunKind.Work },
  { kind: ReviewEventKind.DelegateStart, scoped: true, run: RunKind.Work },
])("review event replay: $kind scoped=$scoped", ({ kind, scoped, run }) => {
  expect(reviewStep({ issueState: IssueState.InReview, rounds: 0 }, { kind, scoped, agent: "builder" }).decision).toEqual({ kind, run });
});
