import { expect, test } from "bun:test";

import { DelegateSession, HARNESS_PREFIX, METHODS, Scope, SessionAgentBinding, SubAgentSession, SubagentSession, eventTypeScope } from "@agent-harness/protocol";

import { sample } from "./Sample";

test.each([
  ["sessions.subagents", "subagents"],
  ["sessions.delegates", "delegates"],
] as const)("%s preserves the list contract", (name, route) => {
  const method = METHODS[name];
  expect(method.rest).toEqual({ verb: "GET", route: `${HARNESS_PREFIX}/${route}`, status: 200 });
  expect(method.scope).toBe(Scope.SessionsRead);
  expect(method.idempotent).toBe(true);
  expect(method.params.parse({ project_id: "prj_1" })).toEqual({ project_id: "prj_1" });
  expect(method.result.parse({ items: [sample(SubagentSession)], next_cursor: null }).items).toHaveLength(1);
});

test("the rich subagent schema keeps its legacy alias and the children shape", () => {
  expect(DelegateSession).toBe(SubagentSession);
  const row = SubagentSession.parse(sample(SubagentSession));
  expect(SubAgentSession.safeParse(row).success).toBe(true);
  expect(SubagentSession.safeParse(sample(SubAgentSession)).success).toBe(false);
});

test.each(["primary", "subagent", "delegate"])("binding role accepts %s for live and legacy data", (role) => {
  expect(SessionAgentBinding.shape.role.parse(role)).toBe(role);
});

test.each(["assignment.started", "assignment.finished", "delegate.started", "delegate.finished"])("%s remains session-scoped for replay", (type) => {
  expect(eventTypeScope(type)).toBe(Scope.SessionsRead);
});
