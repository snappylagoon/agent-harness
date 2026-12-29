import { expect, test } from "bun:test";

import { AiAgent } from "@agent-harness/agent";
import { AiErrorCode, OPERATIONS } from "@agent-harness/core";
import { AiCallErrorKind, aiCallError } from "@agent-harness/core/Authoring";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import type { ChatCallOptions } from "@agent-harness/core/Execution";
import type { ChatRequest } from "@agent-harness/core/converters/Converter";
import { AiUsageSchema } from "@agent-harness/core/generation/index";
import { textInTextOut } from "@agent-harness/core/models/Capabilities";
import { UsageCategory, usageSourceOf } from "@agent-harness/core/UsageCategory";
import { StaticAgentSource } from "@agent-harness/sessions/Agents";
import { newSessionType, newSessionTypeSettings } from "@agent-harness/sessions/records/index";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { runSessionOperation } from "@agent-harness/sessions/services/SessionOperationRuns";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import "@agent-harness/sessions/graphs/index";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { fresh, seedSession } from "../db/support";

const ann = AiCallerSchema.parse({ id: "ann" });
const long = "word ".repeat(1_400);
const COST = 0.001;

/** Every call gets one answer that reads as facts, as a turn summary and as a compact block, at one price. */
class Priced extends ScriptedGenerator {
  failBlock = false;
  readonly failed: ChatRequest[] = [];

  constructor() {
    super(
      answer(JSON.stringify({ facts: [], memories: [], summary: "SHORTER", left_out: "", keep_messages: [] }), {
        usage: AiUsageSchema.parse({ inputTokens: 9_000, outputTokens: 1, cost: COST }),
      }),
    );
  }

  override async generate(request: ChatRequest, options?: ChatCallOptions) {
    if (this.failBlock && JSON.stringify(request).includes("keep_messages")) {
      this.failed.push(request);
      return aiCallError({ kind: AiCallErrorKind.Request, code: AiErrorCode.InvalidRequest, message: "no block", retryable: false });
    }
    return await super.generate(request, options);
  }
}

async function world(context: Record<string, unknown>) {
  const made = fresh();
  const config = {
    operations: { memory: { enabled: true }, compaction: { operations: { context: { options: { long_turn_tokens: 800, recent_tokens: 1_000, block_max_tokens: 300, ...context } } } } },
  };
  await made.uow.sessionTypes.add(newSessionType({ code: "chat", name: "Chat" }));
  await made.uow.sessionTypes.addSettings(newSessionTypeSettings({ sessionType: "chat", version: 1, config: config as never, runtime: { graph: "chat", harness: null } }));
  const { session } = await seedSession(made.uow, { ownerId: "ann", tenant: "acme" });
  await made.uow.commit();
  const client = new Priced();
  client.capabilities = async () => textInTextOut({ contextTokens: 200_000, outputTokens: 4_000 });
  const agents = new StaticAgentSource((_session, _config, commit) => new AiAgent("agent", { model: "test:m", client, commit, clock: made.clock }));
  const env = createSessionEnv({ uow: made.uow, clock: made.clock, agents, heartbeatSeconds: 0 });
  const turns: string[] = [];
  const say = async () => {
    turns.push((await generate(env, { caller: ann, sessionId: session.id, message: `question ${turns.length + 1} ${long}` })).turn.id);
  };
  /** The rows of the calls beside the turns' own. */
  const beside = async () => (await made.uow.usage.callsOfTurns(turns)).filter((row) => usageSourceOf(row.purpose).category !== UsageCategory.Model);
  const ownCalls = async () => (await made.uow.usage.callsOfTurns(turns)).length - (await beside()).length;
  const compact = () => runSessionOperation(env, { caller: ann, sessionId: session.id, operation: OPERATIONS["compaction.context"].id });
  return { ...made, client, turns, say, beside, ownCalls, compact };
}

const categories = (rows: readonly { readonly purpose: string }[]) => new Set(rows.map((row) => usageSourceOf(row.purpose).category));

test.each([
  ["a compaction inside a turn", { trigger_mode: "every_tokens", trigger_tokens: 2_500 }, false],
  ["a compaction made by hand", {}, true],
] as const)("%s records each of its model calls once, at the provider's cost", async (_name, options, byHand) => {
  const w = await world(options);
  for (let n = 0; n < 4; n += 1) await w.say();
  if (byHand) await w.compact();

  const rows = await w.beside();
  expect(rows.length).toBe(w.client.calls - (await w.ownCalls()));
  expect(rows.map((row) => Number(row.costUsd))).toEqual(rows.map(() => COST));
  for (const category of [UsageCategory.Compaction, UsageCategory.TurnSummary]) {
    expect(categories(rows)).toContain(category);
  }
});

test("a compaction by hand that fails keeps the cost of the calls it made", async () => {
  const w = await world({});
  for (let n = 0; n < 4; n += 1) await w.say();
  w.client.failBlock = true;
  const before = (await w.beside()).length;
  const callsBefore = w.client.calls;

  await expect(w.compact()).rejects.toThrow("the summary could not be made");

  const added = (await w.beside()).slice(0);
  expect(w.client.failed.length).toBeGreaterThan(0);
  expect(added.filter((row) => usageSourceOf(row.purpose).category === UsageCategory.TurnSummary).length).toBeGreaterThan(0);
  expect(added.filter((row) => row.priced).length).toBe(before + w.client.calls - callsBefore);
});
