import { expect, test } from "bun:test";
import { catalogLeadOf, leadAssignableAgentIds, catalogAssignmentName, catalogDelegateName } from "@agent-harness/host/BoundAgent";
import type { AgentOverlay } from "@agent-harness/host/BoundAgent";
import { codeDefaults } from "@agent-harness/host";

test.each([
  [{ delegates: ["builder"] }, ["builder"]],
  [{ assignableAgents: ["reviewer"] }, ["reviewer"]],
  [{ assignableAgents: [], delegates: ["builder"] }, []],
] as const)("catalog snapshot %j keeps the configured allow list", (definition, expected) => {
  const lead = catalogLeadOf({ definition: { agent: "lead", definition } } as AgentOverlay);
  expect(lead.assignableAgents).toEqual(expected);
  expect(lead.delegates).toBe(lead.assignableAgents);
});

test("legacy and preferred catalog lead inputs resolve the same ids", () => {
  const root = { agents: { list: () => [{ id: "builder" }] } } as Parameters<typeof leadAssignableAgentIds>[0];
  expect(leadAssignableAgentIds(root, { id: "lead", assignableAgents: [] })).toEqual(["builder"]);
  expect(leadAssignableAgentIds(root, { id: "lead", delegates: [] })).toEqual(["builder"]);
  expect(catalogAssignmentName("bundle:builder")).toBe(catalogDelegateName("bundle:builder"));
});

test("review defaults expose both setting paths", () => {
  const defaults = codeDefaults();
  expect(defaults.has("assignment.review")).toBe(true);
  expect(defaults.get("assignment.review")).toBe(defaults.get("delegation.review"));
});
