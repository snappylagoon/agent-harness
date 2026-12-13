import { expect } from "bun:test";

import { StepRegistry } from "../../Gherkin";
import { SearchLiveWorld, searchLiveSteps } from "../SearchLive/SearchLiveSteps";

/** The steps of the Bedrock live scenarios: those of the Ollama ones, and a few that read what the CLI reported. */
export const bedrockLiveSteps = new StepRegistry<SearchLiveWorld>();
bedrockLiveSteps.use(searchLiveSteps);
const steps = bedrockLiveSteps;

type Event = { kind: string; address?: string | null; generation?: { usage?: Record<string, number>; stopReason?: string } };

const generatedAddresses = (world: SearchLiveWorld): string[] =>
  (world.agentEvents as unknown as Event[]).filter((event) => event.kind === "model.generated").map((event) => String(event.address));

steps.step("the model calls of the turn are listed with their usage", (world: SearchLiveWorld) => {
  const events = world.agentEvents as unknown as Event[];
  const calls = events
    .filter((event) => event.kind === "model.generated")
    .map((event) => ({ address: event.address, stop: event.generation?.stopReason, usage: event.generation?.usage }));
  console.info("live: model calls", JSON.stringify(calls));
  const first = events.find((event) => event.kind === "tool.started");
  console.info("live: first tool.started event", JSON.stringify(first ?? null).slice(0, 600));
});

// A run on the person's own login would answer as their default model (a Sonnet 5.5); a Bedrock run reports the Bedrock id.
steps.step("no model call of the turn was served by the person's own Claude login", (world: SearchLiveWorld) => {
  const addresses = generatedAddresses(world);
  const cli = addresses.filter((address) => address !== "fake:scripted");
  expect(cli.length, addresses.join(",")).toBeGreaterThan(0);
  for (const address of cli) {
    expect(address, "the CLI reported a model that is not the one asked for").not.toContain("sonnet-5-5");
  }
});

steps.step("the model calls of the turn name {string}", (world: SearchLiveWorld, fragment: string) => {
  const addresses = generatedAddresses(world);
  expect(addresses.some((address) => address.includes(fragment)), addresses.join(",")).toBe(true);
});
