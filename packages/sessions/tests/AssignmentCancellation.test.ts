import { expect, mock, test } from "bun:test";
import { AGENT_STOP, AiCallerSchema, AiRole, aiMessageFromText } from "@agent-harness/core";
import { AiToolInvocationSchema, aiToolListEverything } from "@agent-harness/agent/tools/Contract";
import { assignmentTalkTools } from "../src/AssignmentTalkTools";
import { delegateTalkTools } from "../src/DelegateTalkTools";
import { newSession, newSessionRequest, newSessionTurn, RequestEventKind } from "../src/records";
import type { ISessionUnitOfWork } from "../src/repositories/UnitOfWork";
import { createSessionEnv } from "../src/services/Support";

test("agent_stop cancels the subagent and drops queued messages before waking after commit", async () => {
  const caller = AiCallerSchema.parse({ id: "ann" });
  const parent = newSession({ agentRef: "lead", sessionType: "chat", ownerId: caller.id });
  const child = newSession({ agentRef: "builder", sessionType: "subagent", ownerId: caller.id, parentSessionId: parent.id });
  const turn = newSessionTurn({ sessionId: child.id, originTimelineId: "timeline", depth: 0 });
  const queued = newSessionRequest({ sessionId: child.id, seq: 1, authorId: caller.id, content: aiMessageFromText(AiRole.USER, "queued") });
  const order: string[] = [];
  const after: (() => void)[] = [];
  const move = mock(async () => true);
  const markCancel = mock(async () => { order.push("cancel"); return true; });
  const uow = {
    sessions: { get: async (id: string) => id === parent.id ? parent : child },
    jobs: { listBySession: async () => [], get: async () => null },
    turns: { current: async () => turn, reload: async () => {}, markCancel },
    turnActions: { latest: async () => null },
    requests: { queued: async () => [queued], move },
    afterCommit: (callback: () => void) => after.push(callback),
    commit: async () => { order.push("commit"); after.splice(0).forEach(callback => callback()); },
  } as unknown as ISessionUnitOfWork;
  const tools = assignmentTalkTools({
    open: async () => ({ uow, release: async () => { order.push("release"); } }),
    envOf: unit => createSessionEnv({ uow: unit, wakeups: { poke: () => { order.push("wake"); } } as never }),
  });
  const stop = tools.find(one => (one as unknown as { spec: { tool: { name: string } } }).spec.tool.name === AGENT_STOP)!;
  const result = await stop.invoke(AiToolInvocationSchema.parse({ callId: "call", tool: AGENT_STOP,
    input: { to: child.id }, enabled: aiToolListEverything(), caller, conversationId: parent.id.replaceAll("-", "") }));
  expect(result.kind).toBe("completed");
  expect(move).toHaveBeenCalledWith(queued, RequestEventKind.Drop);
  expect(markCancel).toHaveBeenCalledTimes(1);
  expect(order).toEqual(["cancel", "commit", "wake", "release"]);
});

test("legacy talk entrypoint keeps the same agent tools", () => {
  expect(delegateTalkTools).toBe(assignmentTalkTools);
});
