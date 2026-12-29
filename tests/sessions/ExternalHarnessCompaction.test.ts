import { expect, test } from "bun:test";

import { AiAgent } from "@agent-harness/agent";
import { AiSignalHarness, compactedForReplay, conversationPrompt, type IAiHarnessServices, type AiAgentContext } from "@agent-harness/agent/Authoring";
import { aiHarnessEnd, aiModelFinished, aiModelStarted, type AiHarnessSignal } from "@agent-harness/agent/harness/Signals";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { AiUsageSchema } from "@agent-harness/core/generation/index";
import { UsageCategory, usageSourceOf } from "@agent-harness/core/UsageCategory";
import { textInTextOut } from "@agent-harness/core/models/Capabilities";
import { StaticAgentSource } from "@agent-harness/sessions/Agents";
import { newSessionType, newSessionTypeSettings } from "@agent-harness/sessions/records/index";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import "@agent-harness/sessions/graphs/index";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { fresh, seedSession } from "../db/support";

const ann = AiCallerSchema.parse({ id: "ann" });
const LIMITS = { contextTokens: 4_500, maxOutputTokens: 500 };
const long = "word ".repeat(700);

/** A harness that opens a new session of its own on every turn, so it is given the history each time. */
class Replaying extends AiSignalHarness {
  override name = "replaying";
  readonly prompts: string[] = [];

  override async *signals(context: AiAgentContext, step: IAiHarnessServices): AsyncGenerator<AiHarnessSignal, void, undefined> {
    const replayed = yield* compactedForReplay(context, step, { limits: LIMITS });
    this.prompts.push(conversationPrompt(replayed, LIMITS));
    const id = step.ids();
    yield aiModelStarted(id, "test:m");
    yield aiModelFinished(answer(`reply ${long}`, { id }));
    yield aiHarnessEnd(AiTurnOutcome.Completed);
  }
}

test("on an external harness every turn extracts memories, and no turn is summarised twice", async () => {
  const made = fresh();
  const config = { operations: { memory: { enabled: true }, compaction: { operations: { context: { options: { long_turn_tokens: 800, block_max_tokens: 300 } } } } } };
  await made.uow.sessionTypes.add(newSessionType({ code: "chat", name: "Chat" }));
  await made.uow.sessionTypes.addSettings(newSessionTypeSettings({ sessionType: "chat", version: 1, config: config as never, runtime: { graph: "chat", harness: null } }));
  const seeded = await seedSession(made.uow, { ownerId: "ann", tenant: "acme" });
  await made.uow.commit();

  // Every side call gets one answer that reads as facts, as a turn summary and as a compact block.
  const usage = AiUsageSchema.parse({ inputTokens: 1, outputTokens: 1, cost: 0.001 });
  const side = new ScriptedGenerator(answer(JSON.stringify({ facts: [], memories: [], summary: "SHORTER", left_out: "", keep_messages: [] }), { usage }));
  side.capabilities = async () => textInTextOut({ contextTokens: 200_000, outputTokens: 4_000 });
  const harness = new Replaying();
  const agents = new StaticAgentSource((_session, _config, commit) => new AiAgent("agent", { model: "test:m", client: side, commit, clock: made.clock, harness }));
  const env = createSessionEnv({ uow: made.uow, clock: made.clock, agents, heartbeatSeconds: 0 });

  const turns: string[] = [];
  for (const n of [1, 2, 3, 4, 5]) {
    turns.push((await generate(env, { caller: ann, sessionId: seeded.session.id, message: `question ${n} ${long}` })).turn.id);
  }

  const rows = await made.uow.summaries.turnSummariesFor(turns);
  expect(rows.map((row) => row.extracted?.kind)).toEqual(turns.map(() => "turn"));
  const summarised = rows.filter((row) => row.content !== "");
  expect(summarised.length).toBeGreaterThan(0);
  const calls = (await made.uow.operationRuns.list({ sessionId: seeded.session.id, operation: "summaries.turn", limit: 50 })).length;
  expect(calls).toBe(summarised.length);
  expect(harness.prompts.at(-1)).toContain("SHORTER");
  expect(harness.prompts.at(-1)).not.toContain("question 1 ");

  // Every call of the replay compaction is on a turn, once, at the provider's cost.
  const beside = (await made.uow.usage.callsOfTurns(turns)).filter((row) => usageSourceOf(row.purpose).category !== UsageCategory.Model);
  expect(beside.length).toBe(side.calls);
  expect(beside.map((row) => Number(row.costUsd))).toEqual(beside.map(() => 0.001));
  expect(new Set(beside.map((row) => usageSourceOf(row.purpose).category))).toContain(UsageCategory.TurnSummary);
  expect(new Set(beside.map((row) => usageSourceOf(row.purpose).category))).toContain(UsageCategory.Compaction);
});
