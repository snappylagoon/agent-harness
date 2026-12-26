import { expect, mock, test } from "bun:test";
import { AgentRole } from "@agent-harness/core";
import { activeBindingOf } from "../src/EffectiveAgent";
import type { SessionAgent } from "../src/records";
import type { ISessionUnitOfWork } from "../src/repositories";

test.each([
  { name: "primary wins", roles: [AgentRole.Primary, AgentRole.Subagent, AgentRole.Delegate], expected: AgentRole.Primary, lookups: [AgentRole.Primary] },
  { name: "canonical child wins", roles: [AgentRole.Subagent, AgentRole.Delegate], expected: AgentRole.Subagent, lookups: [AgentRole.Primary, AgentRole.Subagent] },
  { name: "legacy child is normalized", roles: [AgentRole.Delegate], expected: AgentRole.Subagent, lookups: [AgentRole.Primary, AgentRole.Subagent, AgentRole.Delegate] },
  { name: "no binding", roles: [], expected: null, lookups: [AgentRole.Primary, AgentRole.Subagent, AgentRole.Delegate] },
])("active binding: $name", async ({ roles, expected, lookups }) => {
  const active = mock(async (_sessionId: string, role: AgentRole) => (roles as readonly AgentRole[]).includes(role)
    ? { agentId: "builder", role } as SessionAgent : null);
  const uow = { sessionAgents: { active } } as unknown as ISessionUnitOfWork;
  const binding = await activeBindingOf(uow, "child");
  expect(binding?.role ?? null).toBe(expected);
  expect(active.mock.calls).toEqual(lookups.map((role) => ["child", role]));
});
