import { describe, expect, test } from "bun:test";

import { AiAgent } from "@agent-harness/agent/Agent";
import { defaultGraph } from "@agent-harness/agent/default/graphs/index";
import { AiSkillSchema } from "@agent-harness/agent/skills/Skill";
import { EmbeddingPurpose, UsageCategory, UsagePart, usageSourceOf } from "@agent-harness/core";
import { OPERATIONS } from "@agent-harness/core/operations/Names";
import { OperationAttemptStatus } from "@agent-harness/core/operations/Run";
import { StaticAgentSource } from "@agent-harness/sessions/Agents";
import { beforeTheModel } from "@agent-harness/sessions/graphs/Compaction";
import { MemoryEmbeddingSchema } from "@agent-harness/sessions/MemoryQuery";
import { SessionJournal, newJournalPolicy } from "@agent-harness/sessions/Journal";
import { newSessionMemory, newSessionVector } from "@agent-harness/sessions/records/index";
import { SessionConfigSchema } from "@agent-harness/sessions/records/Settings";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { inspectSession } from "@agent-harness/sessions/services/SessionInspect";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { fresh, seedSession, seedTurn } from "../db/support";
import { attemptOf, runEvent } from "./RunSupport";
import { ann } from "./ServicesCSupport";

const RECALL = OPERATIONS["memory.recall"].id;
const SELECT = OPERATIONS["catalogue.select"].id;
const PER_TOKEN = { prompt: "0.000001", completion: "0.000002", overrides: [] };
const FREE = { prompt: "0", completion: "0", overrides: [] };
const PRICES: Readonly<Record<string, unknown>> = { "p:chat": PER_TOKEN, "test:m": PER_TOKEN, "p:embed": PER_TOKEN, "p:rank": PER_TOKEN, "p:free": FREE };
const resolve = async (address: string) => (PRICES[address] === undefined ? { code: "unknown_model" } : { pricing: PRICES[address], capabilities: {}, provider: { id: "p" } });

describe("each call of context preparation is stored with its session, its turn and a price", () => {
  const SPENT = { prompt_tokens: 100, completion_tokens: 0, total_tokens: 100 };
  const NO_TOKENS = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };

  test.each([
    ["recall by a reranker that reports its cost", RECALL, "rerank", "p:rank", { ...NO_TOKENS, cost: 0.002 }, "0.002"],
    ["recall by a reranker that reports tokens", RECALL, "rerank", "p:rank", SPENT, "0.0001"],
    ["recall by a reranker billed by unit that reports nothing", RECALL, "rerank", "p:rank", NO_TOKENS, null],
    ["recall by a free reranker", RECALL, "rerank", "p:free", NO_TOKENS, "0"],
    ["recall by a reranker with no price", RECALL, "rerank", "p:unknown", SPENT, null],
    ["recall judged by a chat model", RECALL, "chat", "p:chat", SPENT, "0.0001"],
    ["selection by a reranker", SELECT, "rerank", "p:rank", { ...NO_TOKENS, cost: 0.003 }, "0.003"],
    ["selection by a chat model", SELECT, "chat", "p:chat", SPENT, "0.0001"],
  ] as const)("%s", async (_name, operation, endpoint, model, usage, costUsd) => {
    const store = fresh();
    const { session, timeline } = await seedSession(store.uow, { ownerId: "ann", tenant: "acme" });
    const turn = await seedTurn(store.uow, session, timeline, 1);
    await store.uow.commit();
    const journal = new SessionJournal(store.uow, session, turn, newJournalPolicy({ timelineId: timeline.id, memory: false, summary: false, title: false }), {
      maxBatchEvents: 1,
      offering: async (address: string) => (PRICES[address] === undefined ? null : ({ pricing: PRICES[address], discount: undefined } as never)),
    });
    const sent = runEvent({ session, timeline, turn }, operation, operation === RECALL ? { ids: [] } : { skills: [], tools: [], reason: "" }, {
      attempts: (runId) => [attemptOf(runId, 1, { endpoint, model, usage, status: OperationAttemptStatus.Ok })],
    });
    await journal.handle(sent.event);
    const rows = await store.uow.usage.callsOfTurns([turn.id]);
    expect(rows.map((row) => [row.sessionId, row.turnId, row.purpose, row.costUsd, row.priced])).toEqual([
      [session.id, turn.id, operation, costUsd, costUsd !== null],
    ]);
  });
});

/** A provider of every call a turn's context preparation makes: it leaves one memory for the chat judge. */
class Provider extends ScriptedGenerator {
  async resolve(address: string) {
    return await resolve(address);
  }
  override async capabilities(address?: string) {
    if (address !== "p:embed") return await super.capabilities(address);
    return { input: { purposes: false, inputsPerCall: 16, maxTokens: 512, limits: {} }, output: { dimensions: new Set<number>() } } as never;
  }
  async embed(_address: string, inputs: readonly unknown[]) {
    return {
      message: { content: inputs.map(() => ({ kind: "embedding", vector: [1, 0] })) },
      usage: { inputTokens: 5, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, units: [] },
    };
  }
  async rerank(request: { model: string; documents: readonly unknown[] }) {
    return {
      model: request.model,
      provider: "p",
      results: request.documents.map((document, index) => ({ index, document: { text: String(document) }, relevance_score: index === 0 ? 0.9 : 0.5 })),
      usage: { cost: 0.002, search_units: 1 },
    };
  }
}

test.each(["chat", "rerank"] as const)("a turn's recall and selection by %s are its context preparation, each call with its kind", async (selectedBy) => {
  const store = fresh();
  const { session, timeline } = await seedSession(store.uow, { ownerId: "ann", tenant: "acme" });
  // A fact learned by a turn that is not in this history, so recall offers it.
  const other = await seedSession(store.uow, { ownerId: "ann", tenant: "acme" });
  const source = await seedTurn(store.uow, other.session, other.timeline, 1);
  for (const statement of ["Billing deploys on Fridays.", "Billing runs on Fly."]) {
    const memory = newSessionMemory({
      sessionId: session.id, timelineId: timeline.id, sourceTurnId: source.id, kind: "fact", statement,
      tenant: session.tenant, agentRef: session.agentRef, sessionType: session.sessionType, ownerId: session.ownerId, clusterId: statement,
    });
    await store.uow.memories.add(memory);
    await store.uow.vectors.write(
      newSessionVector({ ownerKind: "memory_fact", ownerId: memory.id, tenant: memory.tenant, sessionId: session.id, model: "p:embed", vector: [1, 0], embeddedAt: store.clock.now() }),
    );
  }
  await store.uow.commit();

  const rerank = { endpoint: "rerank", model: "p:rank", high: 0.8, low: 0.2, min_confidence: 1 };
  const chat = { endpoint: "chat", model: "p:chat" };
  const config = SessionConfigSchema.parse({
    operations: {
      title: { enabled: false },
      memory: { operations: { recall: { enabled: true, executors: [rerank, chat], options: { judge: true } } } },
      catalogue: { operations: { select: { enabled: true, executors: [selectedBy === "chat" ? chat : rerank] } } },
    },
  });
  const skill = AiSkillSchema.parse({ name: "deploy", description: "Deploy billing", whenToUse: "on a deploy", template: "BODY", directory: "/s/deploy", loading: "on_demand" });
  // The two side calls run together, so the answer each reads must do for both.
  const judged = JSON.stringify({ ids: [], skills: ["deploy"], tools: [], reason: "r" });
  const provider = new Provider(answer(judged), answer(judged), answer("done"));
  const env = createSessionEnv({
    uow: store.uow,
    clock: store.clock,
    heartbeatSeconds: 0,
    client: provider as never,
    memory: { client: provider, embedding: MemoryEmbeddingSchema.parse({ model: "p:embed", maxAttempts: 1 }) },
    agents: new StaticAgentSource((_session, _config, commit) =>
      new AiAgent("agent", { model: "test:m", client: provider, commit, clock: store.clock, skills: [skill], graph: beforeTheModel(defaultGraph(), config) }),
    ),
    turnWorkflow: async () => ({ config, runtime: { graph: "chat", harness: null }, prepare: async () => null, finish: async () => undefined }),
  });
  for await (const _item of generate(env, { caller: ann, sessionId: session.id, message: "When does billing deploy?" })) void _item;

  const [turn] = (await inspectSession(env, { caller: ann, sessionId: session.id })).turns;
  const context = turn!.breakdown.find((line) => line.category === UsageCategory.Context)!;
  expect(context.parts.map((part) => [part.part, part.calls, part.unpricedCalls])).toEqual([
    [UsagePart.MemoryRecall, 3, 0],
    [UsagePart.ToolSelection, 1, 0],
  ]);
  expect(turn!.otherCalls.map((call) => [call.part, call.kind, call.purpose]).sort()).toEqual([
    [UsagePart.MemoryRecall, "chat", RECALL],
    [UsagePart.MemoryRecall, "embedding", EmbeddingPurpose.Recall],
    [UsagePart.MemoryRecall, "rerank", RECALL],
    [UsagePart.ToolSelection, selectedBy, SELECT],
  ]);
  const rows = await store.uow.usage.callsOfTurns([turn!.id]);
  const prepared = rows.filter((row) => usageSourceOf(row.purpose).category === UsageCategory.Context);
  expect(prepared.map((row) => [row.sessionId, row.turnId, row.priced])).toEqual(prepared.map(() => [session.id, turn!.id, true]));
});
