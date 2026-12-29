import { expect, test } from "bun:test";
import { z } from "zod";
import { AiAgent } from "@agent-harness/agent/Agent";
import { CatalogCheck, CatalogPicks } from "@agent-harness/agent/default/nodes/CatalogCheck";
import { AiSignalHarness, aiHarnessCapabilities } from "@agent-harness/agent/harness/Port";
import type { IAiHarnessServices } from "@agent-harness/agent/harness/Services";
import { aiHarnessEnd } from "@agent-harness/agent/harness/Signals";
import type { AiAgentContext } from "@agent-harness/agent/records/Context";
import { skillsSuggestedIn } from "@agent-harness/agent/records/Catalog";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { AiSkillSchema } from "@agent-harness/agent/skills/Skill";
import { AiToolAccess, aiToolListEverything } from "@agent-harness/agent/tools/Contract";
import { LocalRuntime } from "@agent-harness/agent/tools/Local";
import { resolveTools } from "@agent-harness/agent/tools/Toolset";
import { agentContext, answer, chatTexts, recordingStep, ScriptedGenerator } from "./EngineSupport";

const skill = AiSkillSchema.parse({ name: "pdf", description: "Fill PDF forms", template: "SECRET BODY", directory: "", loading: "on_demand" });
const pick = () => answer(JSON.stringify({ skills: ["pdf"], tools: [{ server: "docs", name: "read" }], reason: "fits" }));

async function toolset() {
  const runtime = new LocalRuntime();
  for (const name of ["docs___read", "docs___skill_only", "computer_apps"]) {
    runtime.tool({ name, description: `${name} candidate`, access: AiToolAccess.Read, input: z.object({}), run: () => "done" });
  }
  return resolveTools(runtime, aiToolListEverything(), { canApprove: false, catalog: {
    serverOf: (name) => ({ id: "docs", onDemand: true, viaSkill: name !== "docs___read" }),
  } });
}

test.each([CatalogPicks.ToolsAndSkills, CatalogPicks.Skills])("%s never offers a viaSkill tool to the model", async (picks) => {
  const generator = new ScriptedGenerator(pick());
  const tools = await toolset();
  const context = { ...agentContext(), skills: [skill] };
  await new CatalogCheck({ picks }).run({ context }, recordingStep(generator, { extra: { toolset: tools } }).step);
  const input = chatTexts(generator.requests[0]!).join("\n");
  expect(input).not.toContain("docs___skill_only candidate");
  expect(input).not.toContain("computer_apps candidate");
  expect(input.includes("docs___read candidate")).toBe(picks === CatalogPicks.ToolsAndSkills);
  expect([...tools.specs.keys()]).toEqual(picks === CatalogPicks.Skills ? [] : ["docs___read"]);
});

test("skills-only shortcut counts only skills and never loads tools", async () => {
  const generator = new ScriptedGenerator(answer("unused"));
  const base = agentContext();
  const context = { ...base, skills: [skill], settings: { ...base.settings, operations: { catalogue: { options: { skip_when_at_most: 1 } } } } };
  const tools = await toolset();
  const output = await new CatalogCheck({ picks: CatalogPicks.Skills }).run({ context }, recordingStep(generator, { extra: { toolset: tools } }).step);
  expect(generator.calls).toBe(0);
  expect([...tools.specs.keys()]).toEqual([]);
  expect(skillsSuggestedIn([...context.turn.messages, ...output.messages])?.picks).toEqual(["pdf"]);
});

test.each([
  { graph: false, enabled: true, calls: 1 },
  { graph: true, enabled: true, calls: 0 },
  { graph: false, enabled: false, calls: 0 },
])("signal harness graph=$graph catalogue enabled=$enabled", async ({ graph, enabled, calls }) => {
  class Probe extends AiSignalHarness {
    override capabilities = aiHarnessCapabilities({ graph });
    seen: AiAgentContext | null = null;
    override async *signals(context: AiAgentContext, _step: IAiHarnessServices) {
      this.seen = context;
      yield aiHarnessEnd(AiTurnOutcome.Completed);
    }
  }
  const harness = new Probe();
  const generator = new ScriptedGenerator(pick());
  const agent = new AiAgent("probe", { model: "test:m", client: generator, skills: [skill], harness, settings: { operations: { catalogue: { enabled } } } });
  const response = await agent.request("fill the form");
  expect(generator.calls).toBe(calls);
  expect(skillsSuggestedIn(harness.seen!.turn.messages)?.picks ?? []).toEqual(calls ? ["pdf"] : []);
  expect(response.context?.turn.spend.operations.inputTokens).toBe(calls);
});
