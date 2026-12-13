import { expect } from "bun:test";

import { AiCallErrorKind } from "@agent-harness/core/Errors";
import { aiCallError } from "@agent-harness/core/generation/Result";
import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import { HarnessRouteError } from "@agent-harness/plugin-harnesses/Errors";
import type { CliHarness } from "@agent-harness/agent/harness/cli/index";
import { StepRegistry } from "../../Gherkin";
import { SearchE2EWorld, searchE2ESteps } from "../SearchE2E/SearchE2ESteps";

/** The world of the live-check fixes: the search end-to-end world plus what each fix needs to observe. */
export class LiveFixesWorld extends SearchE2EWorld {
  /** The agent a step built, or the error building it gave. */
  built: Awaited<ReturnType<SearchE2EWorld["agentFor"]>> | undefined;

  buildError: Error | undefined;
}

export const liveFixesSteps = new StepRegistry<LiveFixesWorld>();
liveFixesSteps.use(searchE2ESteps as unknown as StepRegistry<LiveFixesWorld>);
const steps = liveFixesSteps;

// ── 1. the agent's model reaches the CLI harness ──

steps.step("the agent is built", async (world: LiveFixesWorld) => {
  try {
    world.built = await world.agentFor(world.plan);
  } catch (error) {
    world.buildError = error instanceof Error ? error : new Error(String(error));
  }
});

steps.step("the harness of the built agent runs on the model {string}", (world: LiveFixesWorld, model: string) => {
  expect(world.buildError?.message).toBeUndefined();
  expect((world.built?.harness as CliHarness).address).toBe(model);
});

steps.step("the harness of the built agent has no model of its own", (world: LiveFixesWorld) => {
  expect(world.buildError?.message).toBeUndefined();
  expect((world.built?.harness as CliHarness).address).toBeNull();
});

steps.step("building the agent was refused saying {string}", (world: LiveFixesWorld, text: string) => {
  expect(world.buildError).toBeInstanceOf(HarnessRouteError);
  expect(world.buildError?.message).toContain(text);
});

steps.step("the router is asked for the harness {string} with no model", async (world: LiveFixesWorld, id: string) => {
  try {
    await world.live.root.harnessRouter.harnessFor(id, { cwd: process.cwd() });
  } catch (error) {
    world.buildError = error instanceof Error ? error : new Error(String(error));
  }
});

// ── 2. one embedding setting for facts, edges and summaries ──

// ── 4. dense text and the adaptive split ──

steps.step("the fake embedder counts {int} thousandths of a token a character and refuses an input over {int} tokens", (world: LiveFixesWorld, per: number, limit: number) => {
  const embedder = world.binding("fake").embedding;
  const original = embedder.embed.bind(embedder);
  embedder.embed = async (request, signal) => {
    if (request.inputs.some((part) => part.kind === "text" && (part.text.length * per) / 1000 > limit)) {
      embedder.calls += 1;
      return aiCallError({ kind: AiCallErrorKind.Request, code: "context_overflow", message: "the input length exceeds the context length", retryable: false });
    }
    return await original(request, signal);
  };
});

steps.step("a turn is stored in the session {string} holding only a message of {int} hex characters", async (world: LiveFixesWorld, name: string, count: number) => {
  let seed = 5;
  const hex = Array.from({ length: count }, () => "0123456789abcdef"[(seed = (seed * 1103515245 + 12345) & 0x7fffffff) % 16]).join("");
  await world.storeTurn(name, [aiMessageFromText(AiRole.USER, hex, { id: crypto.randomUUID() })]);
});

steps.step("the texts the embedder accepted cover {int} characters in all", (world: LiveFixesWorld, count: number) => {
  expect(world.binding("fake").embedding.embedded.join("").length).toBeGreaterThanOrEqual(count);
});
