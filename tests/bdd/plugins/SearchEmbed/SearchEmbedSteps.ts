import { expect } from "bun:test";

import { AiMessageSchema, AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
import { edgeOwnerId, newEmbeddingJob, newSessionTurnSummary, turnEdgesOf, VectorOwnerKind } from "@agent-harness/sessions/records/index";
import type { SessionVector, TurnEdgeKind } from "@agent-harness/sessions/records/index";
import { drainEmbeddings, requeueEmbeddings } from "@agent-harness/sessions/services/SessionEmbedding";
import { EmbeddingPurpose, UsageCategory, usageSourceOf } from "@agent-harness/core";
import { turnCostOf } from "@agent-harness/sessions/Usage";
import { SessionTurnState, TurnEventKind } from "@agent-harness/sessions/records/index";
import type { DrainOutcome } from "@agent-harness/sessions/services/SessionEmbedding";
import { memoryEmbeddingStatus } from "@agent-harness/sessions/services/SessionMemoryAdmin";
import { drainStatementResolution } from "@agent-harness/sessions/services/SessionMemoryResolution";
import { asTenantAdmin, seedTurn } from "../../../db/support";
import { StepRegistry } from "../../Gherkin";
import { MemoryWorld, memorySteps } from "../Memory/MemorySteps";

type UsageRecord = { readonly tenant: string; readonly sessionId: string; readonly turnId: string; readonly purpose: string };

export class SearchEmbedWorld extends MemoryWorld {
  window = 8000;

  batch = 64;

  readonly lastTurn = new Map<string, { turnId: string; timelineId: string; summaryId: string | null }>();

  drains: DrainOutcome[] = [];

  usage: UsageRecord[] | null = null;

  requeued = 0;

  override standardRows(): Record<string, unknown>[] {
    return super.standardRows().map((row) => {
      if (String(row["module"]).endsWith("plugins/providers/src/Fake.ts")) {
        const options = row["options"] as Record<string, unknown>;
        return {
          ...row,
          options: { ...options, multimodalEmbedModel: "multi", embedInputTokens: this.window, embedInputsPerCall: this.batch },
        };
      }
      return row;
    });
  }

  get fake() {
    return this.binding("fake").embedding;
  }

  async writeTurn(name: string, messages: readonly AiMessage[]): Promise<void> {
    const one = this.sessionOf(name);
    const uow = this.sessionEnv.uow;
    const session = (await uow.sessions.get(one.id))!;
    const timelineId = session.activeTimelineId!;
    const depth = (await uow.turns.onTimeline(timelineId)).length;
    const turn = await seedTurn(uow, session, { id: timelineId } as never, depth);
    for (const [index, message] of messages.entries()) {
      await uow.messages.append({ turnId: turn.id, id: message.id!, sequence: index, message, createdAt: new Date() });
    }
    const first = messages[0]!;
    const last = messages[messages.length - 1]!;
    const edges = turnEdgesOf(
      { turnId: turn.id, sessionId: one.id, tenant: one.tenant },
      { role: first.role.value, messageId: first.id! },
      { role: last.role.value, messageId: last.id! },
    );
    for (const edge of edges) {
      await uow.edges.add(edge);
      await uow.embeddingJobs.enqueue(
        newEmbeddingJob({ ownerKind: VectorOwnerKind.Edge, ownerId: edgeOwnerId(edge.turnId, edge.edge), tenant: one.tenant, model: this.embedder! }),
      );
    }
    await uow.commit();
    this.lastTurn.set(name, { turnId: turn.id, timelineId, summaryId: null });
  }

  async vectorsOfEdge(name: string, edge: string): Promise<SessionVector[]> {
    const turn = this.lastTurn.get(name)!;
    const found = [...(await this.sessionEnv.uow.vectors.ofOwner(VectorOwnerKind.Edge, edgeOwnerId(turn.turnId, edge as TurnEdgeKind)))];
    await this.sessionEnv.uow.commit();
    return found;
  }

  async drainAll(kinds?: readonly VectorOwnerKind[]): Promise<DrainOutcome> {
    const embedding = this.embedding;
    if (embedding === null) {
      throw new Error("no embedder");
    }
    const out = await drainEmbeddings(this.sessionEnv, embedding, { kinds });
    this.drains.push(out);
    return out;
  }

  get lastDrain(): DrainOutcome {
    return this.drains[this.drains.length - 1]!;
  }
}

export const searchEmbedSteps = new StepRegistry<SearchEmbedWorld>();
const steps = searchEmbedSteps;
searchEmbedSteps.use(memorySteps as unknown as StepRegistry<SearchEmbedWorld>);

const words = (count: number, prefix: string): string => Array.from({ length: count }, (_, index) => `${prefix}${index}`).join(" ");

const messageId = (): string => crypto.randomUUID();


steps.step("the fake embedding models have an input window of {int} tokens", (world: SearchEmbedWorld, tokens: number) => {
  world.window = tokens;
});

steps.step("the fake embedding models take {int} inputs per call", (world: SearchEmbedWorld, count: number) => {
  world.batch = count;
});


steps.step("a turn in the session {string} has a user message of {int} words", async (world: SearchEmbedWorld, name: string, count: number) => {
  await world.writeTurn(name, [aiMessageFromText(AiRole.USER, words(count, "alpha"), { id: messageId() })]);
});

steps.step("a turn in the session {string} has the user message {string}", async (world: SearchEmbedWorld, name: string, text: string) => {
  await world.writeTurn(name, [aiMessageFromText(AiRole.USER, text, { id: messageId() })]);
});

steps.step("a turn in the session {string} asks {string} with an image of {int} bytes", async (world: SearchEmbedWorld, name: string, text: string, size: number) => {
  const message = AiMessageSchema.parse({
    id: messageId(),
    role: AiRole.USER,
    content: [
      { kind: "text", text },
      { kind: "file", mediaType: "image/png", source: { kind: "bytes", data: new Uint8Array(size).map((_, index) => (index * 7) % 251) } },
    ],
  });
  await world.writeTurn(name, [message]);
});

steps.step("a turn in the session {string} has only an image of {int} bytes", async (world: SearchEmbedWorld, name: string, size: number) => {
  const message = AiMessageSchema.parse({
    id: messageId(),
    role: AiRole.USER,
    content: [{ kind: "file", mediaType: "image/png", source: { kind: "bytes", data: new Uint8Array(size).fill(9) } }],
  });
  await world.writeTurn(name, [message]);
});

steps.step("the last turn of the session {string} has a summary of {int} words", async (world: SearchEmbedWorld, name: string, count: number) => {
  const one = world.sessionOf(name);
  const turn = world.lastTurn.get(name)!;
  const summary = newSessionTurnSummary({
    turnId: turn.turnId,
    timelineId: turn.timelineId,
    sessionId: one.id,
    tenant: one.tenant,
    content: words(count, "beta"),
    producedBy: "test",
  });
  const uow = world.sessionEnv.uow;
  await uow.summaries.putTurnSummary({ ...summary, summary: summary });
  await uow.embeddingJobs.enqueue(newEmbeddingJob({ ownerKind: VectorOwnerKind.TurnSummary, ownerId: summary.id, tenant: one.tenant, model: world.embedder! }));
  await uow.commit();
  turn.summaryId = summary.id;
});


steps.step("the embedder drains every kind", async (world: SearchEmbedWorld) => {
  await world.drainAll();
});

steps.step("the embedder drains only the {string} kind", async (world: SearchEmbedWorld, kind: string) => {
  await world.drainAll([kind as VectorOwnerKind]);
});

steps.step("the embedding model fails on inputs that contain {string}", (world: SearchEmbedWorld, text: string) => {
  world.fake.failOn = text;
});

steps.step("the embedding model no longer fails on any input", (world: SearchEmbedWorld) => {
  world.fake.failOn = null;
});

steps.step("the embedding model is changed to {string} and everything is queued again", async (world: SearchEmbedWorld, model: string) => {
  world.embedder = model;
  world.requeued = await requeueEmbeddings(world.sessionEnv, model, { tenant: world.tenant });
  await world.sessionEnv.uow.commit();
});

steps.step("{int} owners were queued again", (world: SearchEmbedWorld, count: number) => {
  expect(world.requeued).toBe(count);
});

steps.step("the last turn of the session {string} has ended", async (world: SearchEmbedWorld, name: string) => {
  const uow = world.sessionEnv.uow;
  const turn = (await uow.turns.get(world.lastTurn.get(name)!.turnId))!;
  expect(await uow.turns.move(turn, { kind: TurnEventKind.End, to: SessionTurnState.FinalAnswer })).toBe(true);
  await uow.commit();
});

steps.step("the embedding usage is watched", (world: SearchEmbedWorld) => {
  const seen: UsageRecord[] = [];
  const usage = world.sessionEnv.uow.usage;
  const record = usage.record.bind(usage);
  usage.record = async (entry, items) => {
    seen.push({ tenant: entry.tenant, sessionId: entry.sessionId, turnId: entry.turnId, purpose: entry.purpose });
    return await record(entry, items);
  };
  world.usage = seen;
});


steps.step("the {string} edge of the last turn of {string} has {int} vectors", async (world: SearchEmbedWorld, edge: string, name: string, count: number) => {
  expect(await world.vectorsOfEdge(name, edge)).toHaveLength(count);
});

steps.step("the {string} edge of the last turn of {string} has several vectors", async (world: SearchEmbedWorld, edge: string, name: string) => {
  expect((await world.vectorsOfEdge(name, edge)).length).toBeGreaterThan(1);
});

steps.step("the {string} edge of the last turn of {string} has vectors of the model {string} only", async (world: SearchEmbedWorld, edge: string, name: string, model: string) => {
  const found = await world.vectorsOfEdge(name, edge);
  expect(found.length).toBeGreaterThan(0);
  expect(found.every((one) => one.model === model)).toBe(true);
});

steps.step("the {string} edge of the last turn of {string} has an {string} vector at part {int}", async (world: SearchEmbedWorld, edge: string, name: string, modality: string, part: number) => {
  const found = await world.vectorsOfEdge(name, edge);
  expect(found.filter((one) => one.modality === modality && one.partIndex === part)).toHaveLength(1);
});

steps.step("the texts the embedder was given cover all {int} {string} words", (world: SearchEmbedWorld, count: number, prefix: string) => {
  const given = world.fake.embedded.join(" ");
  const missing = Array.from({ length: count }, (_, index) => `${prefix}${index}`).filter((word) => !new RegExp(`\\b${word}\\b`).test(given));
  expect(missing).toEqual([]);
});

steps.step("the fake embedder embedded {int} files", (world: SearchEmbedWorld, count: number) => {
  expect(world.fake.files).toHaveLength(count);
});

async function jobOf(world: SearchEmbedWorld, name: string, edge: string) {
  const turn = world.lastTurn.get(name)!;
  const found = await world.sessionEnv.uow.embeddingJobs.get(VectorOwnerKind.Edge, edgeOwnerId(turn.turnId, edge as TurnEdgeKind));
  await world.sessionEnv.uow.commit();
  return found!;
}

steps.step("the job of the {string} edge of the last turn of {string} is {string} after {int} attempts", async (world: SearchEmbedWorld, edge: string, name: string, state: string, attempts: number) => {
  const found = await jobOf(world, name, edge);
  expect<string>(found.state).toBe(state);
  expect(found.attempts).toBe(attempts);
});

steps.step("the job of the {string} edge of the last turn of {string} is {string} and notes {string}", async (world: SearchEmbedWorld, edge: string, name: string, state: string, note: string) => {
  const found = await jobOf(world, name, edge);
  expect<string>(found.state).toBe(state);
  expect(found.lastError ?? "").toContain(note);
});

steps.step("the summary of the last turn of {string} has several vectors", async (world: SearchEmbedWorld, name: string) => {
  const id = world.lastTurn.get(name)!.summaryId!;
  const found = await world.sessionEnv.uow.vectors.ofOwner(VectorOwnerKind.TurnSummary, id);
  await world.sessionEnv.uow.commit();
  expect(found.length).toBeGreaterThan(1);
  expect(found.map((one) => one.chunkIndex)).toEqual(found.map((_, index) => index));
});

steps.step("the summary of the last turn of {string} has vectors of the model {string} only", async (world: SearchEmbedWorld, name: string, model: string) => {
  const found = await world.sessionEnv.uow.vectors.ofOwner(VectorOwnerKind.TurnSummary, world.lastTurn.get(name)!.summaryId!);
  await world.sessionEnv.uow.commit();
  expect(found.length).toBeGreaterThan(0);
  expect(found.every((one) => one.model === model)).toBe(true);
});

steps.step("the last drain gave up on {int} owners", (world: SearchEmbedWorld, count: number) => {
  expect(world.lastDrain.givenUp).toBe(count);
});

steps.step("the last drain embedded {int} owners and recorded {int} skipped parts", (world: SearchEmbedWorld, count: number, skipped: number) => {
  expect(world.lastDrain.embedded).toBe(count);
  expect(world.lastDrain.skipped).toBe(skipped);
});

steps.step("the last drain made {int} calls", (world: SearchEmbedWorld, count: number) => {
  expect(world.lastDrain.calls).toBe(count);
});

steps.step("the last drain made at most {int} calls", (world: SearchEmbedWorld, count: number) => {
  expect(world.lastDrain.calls).toBeLessThanOrEqual(count);
});

steps.step("a scan of the edge vectors of the model {string} finds the last turn of {string}", async (world: SearchEmbedWorld, model: string, name: string) => {
  const one = world.sessionOf(name);
  const found = await world.sessionEnv.uow.vectors.scan({ tenant: one.tenant, ownerKind: VectorOwnerKind.Edge, model, dimensions: 1024, limit: 100 });
  await world.sessionEnv.uow.commit();
  expect(found.some((vector) => vector.ownerId.startsWith(world.lastTurn.get(name)!.turnId))).toBe(true);
});

steps.step("the embedding usage of the messages and the summary is in the last turn of {string}", async (world: SearchEmbedWorld, name: string) => {
  const session = world.sessionOf(name);
  const turnId = world.lastTurn.get(name)!.turnId;
  const embedded = (world.usage ?? []).filter((one) => usageSourceOf(one.purpose).category === UsageCategory.Embeddings);
  expect(new Set(embedded.map((one) => `${one.sessionId}|${one.turnId}`))).toEqual(new Set([`${session.id}|${turnId}`]));
  expect(new Set(embedded.map((one) => one.purpose))).toEqual(new Set([EmbeddingPurpose.Message, EmbeddingPurpose.Summary]));
  const rows = await world.sessionEnv.uow.usage.callsOfTurns([turnId]);
  const turn = await world.sessionEnv.uow.turns.get(turnId);
  await world.sessionEnv.uow.commit();
  expect(rows.length).toBeGreaterThanOrEqual(2);
  expect({ costUsd: turn!.costUsd, unpriced: turn!.unpricedMessages }).toEqual({ costUsd: turnCostOf(rows).costUsd, unpriced: turnCostOf(rows).unpricedMessages });
});

steps.step("the embedding status of the tenant counts {int} edges and {int} summaries embedded by {string}", async (world: SearchEmbedWorld, edges: number, summaries: number, model: string) => {
  const status = await (async () => { const admin = asTenantAdmin(world.sessionEnv); return await memoryEmbeddingStatus(admin.env, { tenant: world.tenant, caller: admin.caller }); })();
  await world.sessionEnv.uow.commit();
  expect(status.kinds.edge.byModel[model] ?? 0).toBe(edges);
  expect(status.kinds.turn_summary.byModel[model] ?? 0).toBe(summaries);
});

steps.step("the embedding status of the tenant shows {int} pending, {int} given up and {int} embedded edges", async (world: SearchEmbedWorld, pending: number, givenUp: number, embedded: number) => {
  const status = await (async () => { const admin = asTenantAdmin(world.sessionEnv); return await memoryEmbeddingStatus(admin.env, { tenant: world.tenant, caller: admin.caller }); })();
  await world.sessionEnv.uow.commit();
  expect({ pending: status.kinds.edge.pending, givenUp: status.kinds.edge.givenUp, embedded: status.kinds.edge.embedded }).toEqual({ pending, givenUp, embedded });
});


steps.step("the memory facts are resolved by their statements", async (world: SearchEmbedWorld) => {
  await drainStatementResolution(world.sessionEnv, { tenant: world.tenant });
});

steps.step("the facts {string} of the session {string} and {string} of the session {string} are not one cluster", async (world: SearchEmbedWorld, one: string, first: string, other: string, second: string) => {
  const a = (await world.factsOf(first)).find((fact) => fact.statement === one);
  const b = (await world.factsOf(second)).find((fact) => fact.statement === other);
  expect(a?.clusterId).not.toBeNull();
  expect(b?.clusterId).not.toBeNull();
  expect(a?.clusterId).not.toBe(b?.clusterId);
});

steps.step("the fact {string} of the session {string} has no cluster", async (world: SearchEmbedWorld, statement: string, name: string) => {
  const fact = (await world.factsOf(name)).find((one) => one.statement === statement);
  expect(fact?.clusterId).toBeNull();
});

steps.step("the given up owners are queued again", async (world: SearchEmbedWorld) => {
  world.requeued = await requeueEmbeddings(world.sessionEnv, world.embedder!, { tenant: world.tenant });
  await world.sessionEnv.uow.commit();
});

steps.step("no text was embedded twice", (world: SearchEmbedWorld) => {
  const seen = world.fake.embedded;
  expect(seen.length).toBe(new Set(seen).size);
});

steps.step("the memory facts are resolved by their statements for every tenant", async (world: SearchEmbedWorld) => {
  await drainStatementResolution(world.sessionEnv);
});
