import { expect } from "bun:test";

import { embedPending, MAX_INPUTS_PER_PASS } from "@agent-harness/sessions/services/SessionEmbedding";
import type { EmbedOutcome } from "@agent-harness/sessions/services/SessionEmbedding";
import { StepRegistry } from "../../Gherkin";
import { SearchEmbedWorld, searchEmbedSteps } from "../SearchEmbed/SearchEmbedSteps";

export const searchAuditEmbedSteps = new StepRegistry<SearchEmbedWorld>().use(searchEmbedSteps);
const steps = searchAuditEmbedSteps;

let pass: EmbedOutcome | null = null;

steps.step("the embedder runs one pass", async (world: SearchEmbedWorld) => {
  const embedding = world.embedding;
  if (embedding === null) {
    throw new Error("no embedder");
  }
  pass = await embedPending(world.sessionEnv, embedding);
  await world.sessionEnv.uow.commit();
});

steps.step("that pass made at most the bound of inputs, and failed no owner", () => {
  expect(pass).not.toBeNull();
  expect(pass!.vectors).toBeLessThanOrEqual(MAX_INPUTS_PER_PASS);
  expect(pass!.vectors).toBeGreaterThan(0);
  expect(pass!.failed).toBe(0);
});
