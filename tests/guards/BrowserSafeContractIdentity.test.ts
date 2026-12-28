import { expect, test } from "bun:test";

import { AiTurnOutcome as AgentTurnOutcome } from "@agent-harness/agent/Authoring";
import { BuiltinTool as AgentBuiltinTool, SKILLS_TOOL as AGENT_SKILLS_TOOL } from "@agent-harness/agent/tools/BuiltinNames";
import { PluginCapability as KernelPluginCapability } from "@agent-harness/kernel";
import { BuiltinTool, SKILLS_TOOL } from "@agent-harness/protocol/BuiltinTools";
import { PluginCapability } from "@agent-harness/protocol/PluginCapabilities";
import { AiTurnOutcome } from "@agent-harness/protocol/TurnOutcome";


test("browser-safe contract owners keep the single value identity of existing public exports", () => {
  expect(AgentBuiltinTool).toBe(BuiltinTool);
  expect(AGENT_SKILLS_TOOL).toBe(SKILLS_TOOL);
  expect(AgentTurnOutcome).toBe(AiTurnOutcome);
  expect(KernelPluginCapability).toBe(PluginCapability);
});
