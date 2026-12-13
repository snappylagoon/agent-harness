import { expect } from "bun:test";

import { SessionError } from "@agent-harness/sessions/Errors";
import { MemoryMatchSchema, MemoryQuerySchema } from "@agent-harness/sessions/MemoryQuery";
import { searchSessionHistory, SessionHistoryRequestSchema, historyRequestOf } from "@agent-harness/sessions/services/SessionHistorySearch";
import { searchSessionMemory } from "@agent-harness/sessions/services/SessionMemory";
import { StepRegistry } from "../../Gherkin";
import { chunkingSteps } from "./ChunkingSteps";
import { searchEdgeSteps } from "./SearchEdgeSteps";
import { edgeSteps } from "./EdgeSteps";
import { branchSteps } from "./BranchSteps";
import { dataBlockSteps } from "./DataBlockSteps";
import { SearchQueryWorld, searchQuerySteps } from "../SearchQuery/SearchQuerySteps";

export class SearchAuditWorld extends SearchQueryWorld {
  elapsedMs = 0;

  written = "";

  text = "";

  chunks: readonly { readonly text: string; readonly start: number; readonly end: number }[] = [];
}

export const searchAuditSteps = new StepRegistry<SearchAuditWorld>().use(searchQuerySteps as never).use(dataBlockSteps as never).use(chunkingSteps as never).use(searchEdgeSteps as never).use(edgeSteps as never).use(branchSteps as never);
const steps = searchAuditSteps;

steps.step(
  "{string} of tenant {string} searches session history with a timeout of {int} ms",
  async (world: SearchAuditWorld, person: string, tenant: string, timeoutMs: number, text: string) => {
    const doc = JSON.parse(world.fill(text)) as Record<string, unknown>;
    const request = historyRequestOf(SessionHistoryRequestSchema.parse(doc));
    const started = performance.now();
    world.history = await searchSessionHistory(world.env, {
      ...request,
      tenant,
      caller: world.caller(person),
      embedding: world.embedding,
      scanBudget: { timeoutMs },
    });
    world.elapsedMs = performance.now() - started;
  },
);

steps.step(
  "{string} of tenant {string} searches memory with a timeout of {int} ms",
  async (world: SearchAuditWorld, person: string, tenant: string, timeoutMs: number, text: string) => {
    const doc = JSON.parse(world.fill(text)) as Record<string, unknown>;
    const started = performance.now();
    world.memory = await searchSessionMemory(world.env, {
      tenant,
      caller: world.caller(person),
      audience: { ownerId: person, privileged: false },
      query: MemoryQuerySchema.parse({ match: MemoryMatchSchema.parse(doc) }),
      embedding: world.embedding,
      scanBudget: { timeoutMs },
    });
    world.elapsedMs = performance.now() - started;
  },
);

steps.step("the search returned within {int} ms", (world: SearchAuditWorld, ceiling: number) => {
  expect(world.elapsedMs).toBeLessThan(ceiling);
});

steps.step(
  "{string} of tenant {string} searches memory with a search timeout of {float} seconds and",
  async (world: SearchAuditWorld, person: string, tenant: string, seconds: number, text: string) => {
    const doc = JSON.parse(world.fill(text)) as Record<string, unknown>;
    world.error = null;
    world.memory = null;
    const started = performance.now();
    try {
      world.memory = await searchSessionMemory(world.env, {
        tenant,
        caller: world.caller(person),
        audience: { ownerId: person, privileged: false },
        query: MemoryQuerySchema.parse({ match: MemoryMatchSchema.parse(doc) }),
        embedding: world.embedding,
        timeout: seconds,
      });
    } catch (error) {
      if (!(error instanceof SessionError)) {
        throw error;
      }
      world.error = error;
    }
    world.elapsedMs = performance.now() - started;
  },
);
