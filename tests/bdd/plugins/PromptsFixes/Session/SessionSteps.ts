import { expect } from "bun:test";


import { StepRegistry } from "../../../Gherkin";
import { MemoryWorld, memorySteps } from "../../Memory/MemorySteps";

/** The memory world: its host hands the prompts of `config/prompts` to the session side. */
export class PromptsSessionWorld extends MemoryWorld {}

export const steps = new StepRegistry<PromptsSessionWorld>();
steps.use(memorySteps as unknown as StepRegistry<PromptsSessionWorld>);

/** The system text of the last request a scripted provider's model got. */
function systemOfLast(world: PromptsSessionWorld, provider: string): string {
  const last = world.binding(provider).scripted.requests.at(-1);
  expect(last, `the model of ${provider} was not called`).toBeDefined();
  const system = (last?.messages ?? []).filter((message) => message.role === "system").map((message) => (message as { content?: unknown }).content);
  return system
    .flatMap((content) => (Array.isArray(content) ? (content as { type?: string; text?: string }[]).map((part) => (part.type === "text" ? (part.text ?? "") : "")) : [String(content ?? "")]))
    .join("\n");
}

steps.step("the system text of the last request to {string} contains {string}", (world: PromptsSessionWorld, provider: string, text: string) => {
  expect(systemOfLast(world, provider)).toContain(text);
});

steps.step("the system text of the last request to {string} does not contain {string}", (world: PromptsSessionWorld, provider: string, text: string) => {
  expect(systemOfLast(world, provider)).not.toContain(text);
});
