import { expect, test } from "bun:test";
import { AgentRole, DEFAULT_ASSIGNMENT_REVIEW } from "@agent-harness/core";
import { boundAgentOverlay, catalogLeadOf, leadAssignableAgentIds, catalogAssignmentName, catalogDelegateName } from "@agent-harness/host/BoundAgent";
import { hostCouncil } from "../../packages/host/src/CouncilBindings";
import { codeDefaults } from "@agent-harness/host";

test.each([
  [{ delegates: ["builder"] }, ["builder"]],
  [{ assignableAgents: ["reviewer"] }, ["reviewer"]],
  [{ assignableAgents: [], delegates: ["builder"] }, []],
] as const)("catalog snapshot %j keeps the configured allow list", (definition, expected) => {
  const lead = catalogLeadOf({
    definition: { agent: "lead", definition }, revision: "1", instructions: "",
    skillNames: null, inlineSkills: [], mcp: null, extraTools: [],
  });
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
  expect(defaults.get("assignment.review")).toBe(DEFAULT_ASSIGNMENT_REVIEW);
  expect(defaults.get("assignment.review")).toBe(defaults.get("delegation.review"));
});

test.each([
  [AgentRole.Primary, true],
  [AgentRole.Subagent, true],
  [AgentRole.Delegate, true],
  ["unknown", false],
] as const)("bound overlay reads role %s", async (role, accepted) => {
  const root = {
    skills: { get: () => undefined },
    tools: { ids: () => [] },
    get: () => undefined,
  } as unknown as Parameters<typeof boundAgentOverlay>[0];
  const overlay = boundAgentOverlay(root, hostCouncil);
  const options = {
    personalityResolved: true,
    binding: {
      role, agentId: "builder", agentRevision: "revision",
      definitionSnapshot: { definition: {}, instructions: "Builder instruction." },
    },
  } as unknown as Parameters<typeof overlay>[1];
  const result = await overlay({} as Parameters<typeof overlay>[0], options);
  expect(result?.instructions ?? null).toBe(accepted ? "Builder instruction." : null);
});
