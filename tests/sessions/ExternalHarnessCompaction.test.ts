import { expect, test } from "bun:test";

import { AiAgent, AiSkillSchema } from "@agent-harness/agent";
import { AiSignalHarness, compactedForReplay, conversationPrompt, type IAiHarnessServices, type AiAgentContext } from "@agent-harness/agent/Authoring";
import { aiHarnessEnd, aiHarnessReported, aiModelFinished, aiModelStarted, type AiHarnessSignal } from "@agent-harness/agent/harness/Signals";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { AiUsageSchema } from "@agent-harness/core/generation/index";
import { OPERATIONS } from "@agent-harness/core/operations/Names";
import { UsageCategory, UsagePart, usageSourceOf } from "@agent-harness/core/UsageCategory";
import { textInTextOut } from "@agent-harness/core/models/Capabilities";
import { builtAgent, StaticAgentSource } from "@agent-harness/sessions/Agents";
import { newSessionType, newSessionTypeSettings, SessionTurnState, TurnEventKind } from "@agent-harness/sessions/records/index";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import "@agent-harness/sessions/graphs/index";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { fresh, seedSession } from "../db/support";
import { factWorld } from "./MemorySupport";

const ann = AiCallerSchema.parse({ id: "ann" });
const LIMITS = { contextTokens: 4_500, maxOutputTokens: 500 };
const long = "word ".repeat(700);
const skill = AiSkillSchema.parse({ name: "pdf", description: "Read PDF forms", template: "SECRET BODY", directory: "", loading: "on_demand" });

/** A new native session every turn, using the production replay gate. */
class External extends AiSignalHarness {
  override name = "external";
  readonly prompts: string[] = [];

  override async *signals(context: AiAgentContext, step: IAiHarnessServices): AsyncGenerator<AiHarnessSignal, void, undefined> {
    const replayed = yield* compactedForReplay(context, step, { limits: LIMITS });
    this.prompts.push(conversationPrompt(replayed, LIMITS));
    const id = step.ids();
    yield aiModelStarted(id, "test:m");
    yield aiModelFinished(answer(`reply ${long}`, { id }));
    yield aiHarnessReported({ sessionId: "external-thread-1" });
    yield aiHarnessEnd(AiTurnOutcome.Completed);
  }
}

test("external turns extract memories and suggest skills without replay compaction or turn summaries", async () => {
  const made = fresh();
  const config = { operations: {
    memory: { enabled: true, options: { visibility: "tenant" }, operations: { recall: { enabled: true, options: { sources: "tenant", min_relevance: 0 } } } },
    catalogue: { enabled: true },
    compaction: { operations: { context: { options: { long_turn_tokens: 800, block_max_tokens: 300 } } } },
  } };
  await made.uow.sessionTypes.add(newSessionType({ code: "chat", name: "Chat" }));
  await made.uow.sessionTypes.addSettings(newSessionTypeSettings({ sessionType: "chat", version: 1, config: config as never, runtime: { graph: "chat", harness: null } }));
  const world = await factWorld(made);
  await made.uow.turns.move(world.turn, { kind: TurnEventKind.End, to: SessionTurnState.FinalAnswer });
  await world.fact("Billing deploys on Fridays.");
  const seeded = await seedSession(made.uow, { ownerId: "ann", tenant: "acme" });
  await made.uow.commit();

  const usage = AiUsageSchema.parse({ inputTokens: 1, outputTokens: 1, cost: 0.001 });
  const side = new ScriptedGenerator(answer(JSON.stringify({ facts: [], memories: [], skills: ["pdf"], tools: [], reason: "fits" }), { usage }));
  side.capabilities = async () => textInTextOut({ contextTokens: 200_000, outputTokens: 4_000 });
  const harness = new External();
  const agents = new StaticAgentSource((_session, _config, commit) => builtAgent(new AiAgent("agent", { model: "test:m", client: side, skills: [skill], commit, clock: made.clock, harness }), { definition: { memory_access: { recall: true, scope: { sessionIds: [world.session.id] } } } }));
  const env = createSessionEnv({ uow: made.uow, clock: made.clock, agents, heartbeatSeconds: 0 });

  const turns: string[] = [];
  for (const n of [1, 2, 3, 4, 5]) {
    turns.push((await generate(env, { caller: ann, sessionId: seeded.session.id, message: `question ${n} Billing ${long}` })).turn.id);
  }

  const rows = await made.uow.summaries.turnSummariesFor(turns);
  expect(rows.map((row) => row.extracted?.kind)).toEqual(turns.map(() => "turn"));
  const association = await made.uow.harnessSessions.find({ tenant: "acme", sessionId: seeded.session.id, timelineId: seeded.timeline.id, harnessId: "external" });
  expect(association).toMatchObject({ nativeSessionId: "external-thread-1", coveredThroughMessageId: expect.any(String) });
  expect(rows.every((row) => row.content === "")).toBe(true);
  expect(await made.uow.summaries.revisions(seeded.session.id, seeded.timeline.id)).toEqual([]);
  for (const operation of [OPERATIONS["summaries.turn"].id, OPERATIONS["compaction.context"].id]) {
    expect(await made.uow.operationRuns.list({ sessionId: seeded.session.id, operation, limit: 50 })).toEqual([]);
  }
  expect(harness.prompts.at(-1)).toContain("Billing deploys on Fridays.");
  expect(harness.prompts.at(-1)).toContain("Skills that may fit this request:\n- pdf: Read PDF forms");
  expect(harness.prompts.at(-1)).not.toContain("SECRET BODY");
  expect(harness.prompts.at(-1)).not.toContain("question 1 ");
  expect(harness.prompts.at(-1)).not.toContain("The conversation so far:");

  const beside = (await made.uow.usage.callsOfTurns(turns)).filter((row) => usageSourceOf(row.purpose).category !== UsageCategory.Model);
  expect(beside.length).toBe(side.calls);
  expect(beside.map((row) => Number(row.costUsd))).toEqual(beside.map(() => 0.001));
  expect(beside.filter((row) => row.purpose === OPERATIONS["memory.extract"].id)).toHaveLength(turns.length);
  expect(beside.filter((row) => usageSourceOf(row.purpose).part === UsagePart.ToolSelection)).toHaveLength(turns.length);
});
