import { expect } from "bun:test";

import { registryAgent } from "@agent-harness/plugin-agent/Host";

import { StepRegistry } from "../../../Gherkin";
import { PromptsWorld, steps as promptsSteps } from "../../Prompts/PromptsSteps";

export const steps = new StepRegistry<PromptsWorld>();
steps.use(promptsSteps);

async function summarize(world: PromptsWorld, text: string, previous: string | null): Promise<void> {
  const agent = await registryAgent(world.live.root, { name: "prompts-agent", model: "fake:scripted", compaction: false, settings: world.settings as never });
  const result = await agent.summarize(text, previous === null ? {} : { previousSummary: previous });
  expect((result as { code?: string }).code, JSON.stringify(result)).toBeUndefined();
}

steps.step("the agent summarizes {string}", (world: PromptsWorld, text: string) => summarize(world, text, null));

steps.step("the agent summarizes {string} after the previous summary {string}", (world: PromptsWorld, text: string, previous: string) =>
  summarize(world, text, previous),
);
