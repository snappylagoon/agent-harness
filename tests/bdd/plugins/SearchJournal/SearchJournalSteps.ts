import { expect } from "bun:test";

import type { HostOptions } from "@agent-harness/host";
import { newSessionType, newSessionTypeSettings } from "@agent-harness/sessions/records/index";
import { leaseOf } from "../../../db/support";
import { StepRegistry } from "../../Gherkin";
import { MemoryWorld, memorySteps } from "../Memory/MemorySteps";

/** A scenario of search writes: the memory world, with a turn summary switched on per session type and a host's screen. */
export class SearchJournalWorld extends MemoryWorld {
  /** `operations.summaries.operations.turn.enabled` of the session type. */
  summaries = false;

  /** The text the host's screen hides; none: the host has no screen. */
  hide: string | null = null;

  override hostOptions(): Partial<HostOptions> {
    const hide = this.hide;
    return { ...super.hostOptions(), ...(hide === null ? {} : { screen: (text: string) => text.replaceAll(hide, "[hidden]") }) };
  }

  override async openNamed(name: string, owner: string, tenant: string): Promise<void> {
    const env = this.env ?? (await this.openEnv());
    if ((await env.uow.sessionTypes.get(this.type)) === null) {
      await env.uow.sessionTypes.add(newSessionType({ code: this.type, name: "Chat" }));
    }
    if ((await env.uow.sessionTypes.latestSettings(this.type)) === null) {
      await env.uow.sessionTypes.addSettings(
        newSessionTypeSettings({
          sessionType: this.type,
          version: 1,
          config: { operations: this.typeOperations(this.summaries) } as never,
          runtime: { graph: "chat", harness: null },
        }),
      );
    }
    await env.uow.commit();
    await super.openNamed(name, owner, tenant);
  }
}

export const searchJournalSteps = new StepRegistry<SearchJournalWorld>();
const steps = searchJournalSteps;
searchJournalSteps.use(memorySteps as unknown as StepRegistry<SearchJournalWorld>);

steps.step("the chat sessions keep a summary of each turn", (world: SearchJournalWorld) => {
  world.summaries = true;
});

steps.step("the host searches sessions with the embedding model {string}", async (world: SearchJournalWorld, model: string) => {
  await world.useEmbedder(model);
});

steps.step("the host screens text by hiding {string}", (world: SearchJournalWorld, text: string) => {
  world.hide = text;
});

// ── what was written ──

async function turnSummariesOf(world: SearchJournalWorld, name: string) {
  const rows = await world.sessionEnv.uow.summaries.turnSummariesOf(world.sessionOf(name).id);
  await world.sessionEnv.uow.commit();
  return rows;
}

steps.step("the session {string} holds {int} turn summaries", async (world: SearchJournalWorld, name: string, count: number) => {
  expect(await turnSummariesOf(world, name)).toHaveLength(count);
});

steps.step("the turn summary of the session {string} reads {string}", async (world: SearchJournalWorld, name: string, text: string) => {
  const rows = await turnSummariesOf(world, name);
  expect(rows.map((row) => row.content)).toContain(text);
});

steps.step(
  "the turn summary of the session {string} is on its active timeline, with its tenant and session, made by a model of {string}",
  async (world: SearchJournalWorld, name: string, producer: string) => {
    const one = world.sessionOf(name);
    const uow = world.sessionEnv.uow;
    const session = (await uow.sessions.get(one.id))!;
    const rows = await uow.summaries.turnSummariesOf(one.id);
    await uow.commit();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.timelineId).toBe(session.activeTimelineId!);
    expect(rows[0]!.sessionId).toBe(one.id);
    expect(rows[0]!.tenant).toBe(one.tenant);
    expect(rows[0]!.producedBy).toContain(producer);
  },
);

steps.step("the turn {int} of the session {string} has the edges {string}", async (world: SearchJournalWorld, number: number, name: string, expected: string) => {
  const one = world.sessionOf(name);
  const turn = world.outputs.filter((out) => out.turn.sessionId === one.id)[number - 1]!.turn;
  const edges = await world.sessionEnv.uow.edges.ofTurn(turn.id);
  await world.sessionEnv.uow.commit();
  expect(edges.map((edge) => `${edge.edge}:${edge.role}`).join(", ")).toBe(expected);
  for (const edge of edges) {
    expect(edge.tenant).toBe(one.tenant);
    expect(edge.sessionId).toBe(one.id);
    expect(Object.keys(edge).sort()).toEqual(["edge", "messageId", "role", "sessionId", "tenant", "turnId"]);
  }
});

steps.step("the tenant has {int} embedding jobs queued for {string}", async (world: SearchJournalWorld, count: number, kind: string) => {
  const counts = await world.sessionEnv.uow.embeddingJobs.statusCounts(world.tenant, kind as never);
  await world.sessionEnv.uow.commit();
  expect(counts.pending).toBe(count);
});

steps.step("the queued jobs of the tenant are for the model {string}", async (world: SearchJournalWorld, model: string) => {
  for (const kind of ["edge", "turn_summary"] as const) {
    const jobs = await world.sessionEnv.uow.embeddingJobs.claim(kind, 1000, 5, leaseOf());
    await world.sessionEnv.uow.embeddingJobs.releaseClaims(leaseOf().by);
    await world.sessionEnv.uow.commit();
    for (const job of jobs.filter((one) => one.tenant === world.tenant)) {
      expect(job.model).toBe(model);
    }
  }
});

steps.step("the tenant has no vector and the embedding model was not called", async (world: SearchJournalWorld) => {
  expect(world.binding("fake").embedding.calls).toBe(0);
  const uow = world.sessionEnv.uow;
  for (const kind of ["edge", "turn_summary"] as const) {
    const scanned = await uow.vectors.scan({ tenant: world.tenant, ownerKind: kind, model: "fake:embed", dimensions: 1024, limit: 10 });
    expect(scanned).toHaveLength(0);
  }
  await uow.commit();
});

steps.step("an operation of {string} failed during the turns", (world: SearchJournalWorld, operation: string) => {
  const failed = world.agentEvents.filter((event) => event.kind === "operation.failed" && (event as unknown as { run: { operation: string } }).run.operation === operation);
  expect(failed.length, `no operation.failed for ${operation}`).toBeGreaterThan(0);
});

steps.step("no operation failed during the turns", (world: SearchJournalWorld) => {
  expect(world.agentEvents.filter((event) => event.kind === "operation.failed")).toHaveLength(0);
});

steps.step("the session {string} holds {int} turns", (world: SearchJournalWorld, name: string, count: number) => {
  const one = world.sessionOf(name);
  expect(world.outputs.filter((out) => out.turn.sessionId === one.id)).toHaveLength(count);
});
