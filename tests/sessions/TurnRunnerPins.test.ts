import { describe, expect, test } from "bun:test";

import { AiAgentConfigSchema } from "@agent-harness/agent/records/AgentConfig";
import { AiCauseCode } from "@agent-harness/agent/records/Cause";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import type { AiReasoningEffort } from "@agent-harness/core/ModelSelection";
import { SessionRefused } from "@agent-harness/sessions/Errors";
import { SessionTurnState, newSessionTurn } from "@agent-harness/sessions/records/index";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import {
  CONNECTION_LOST,
  DATABASE_BUSY,
  abandonedCause,
  ensureCanRun,
  newTurnRequest,
  turnRequestOf,
  turnRequestStored,
  turnSettings,
  withSessionLabels,
} from "@agent-harness/sessions/services/TurnRunner";
import { ScriptedGenerator, answer, toolCall } from "../agent/EngineSupport";
import { ann, freshEnv } from "./ServicesCSupport";

const caller = AiCallerSchema.parse({ id: "ann" });

describe("the request stored on a turn", () => {
  test("a request that left its fields at their defaults reads back as it was, and stores only what it set", () => {
    const request = newTurnRequest({ caller, message: "hi" });
    const stored = turnRequestStored(request);
    expect(Object.keys(stored).sort()).toEqual(["caller", "message", "metadata", "stream"]);
    expect(turnRequestOf(stored)).toEqual(request);
  });

  test("every field a request sets survives the round trip", () => {
    const queuedAt = new Date(Date.UTC(2026, 0, 1));
    const request = newTurnRequest({
      caller,
      message: "hi",
      instructions: "be brief",
      stream: false,
      metadata: { k: "v" },
      traceparent: "00-abc-def-01",
      clientData: { n: 1 },
      queuedAt,
      settings: AiAgentConfigSchema.parse({ budget: { maxSteps: 3 } }),
    });
    expect(turnRequestOf(JSON.parse(JSON.stringify(turnRequestStored(request))))).toEqual(request);
  });
});

describe("why a turn that threw ended", () => {
  const env = (lost: boolean, busy = false) => ({ uow: { lostConnection: () => lost, leaseTimeout: () => busy } }) as never;
  const turn = (init: object = {}) => newSessionTurn({ sessionId: "s", originTimelineId: "t", depth: 1, ...init });
  const cases: [string, boolean, boolean, object, unknown, string][] = [
    ["a cause the error carries", false, false, {}, Object.assign(new Error("x"), { turnCause: { code: "runtime_lost" } }), "runtime_lost"],
    ["a connection that went away", true, false, {}, new Error("socket"), AiCauseCode.ConnectionLost],
    ["a cancel that was asked for", false, true, { cancelRequestedAt: new Date(), cancelReason: "enough" }, new Error("x"), AiCauseCode.CanceledByUser],
    ["a cancel nobody asked for", false, true, {}, new Error("x"), AiCauseCode.CanceledBySystem],
    ["an error naming a code of the vocabulary", false, false, {}, Object.assign(new Error("none"), { code: "no_runtime" }), "no_runtime"],
    ["an unexpected exception", false, false, {}, new TypeError("boom"), AiCauseCode.InternalError],
  ];
  test.each(cases)("%s", (_name, lost, cancelled, init, error, code) => {
    expect(abandonedCause(env(lost), turn(init), error, cancelled).code).toBe(code);
  });

  const busyCases: [string, boolean][] = [
    ["a lease timeout", false],
    ["a lease timeout that the driver check also takes for a lost connection", true],
  ];
  test.each(busyCases)("%s is a busy database, not a lost connection", (_name, lost) => {
    expect(abandonedCause(env(lost, true), turn(), new Error("waited 15000 ms"), false).code).toBe(AiCauseCode.DatabaseBusy);
  });

  test("a busy database is told in words", () => {
    expect(abandonedCause(env(false, true), turn(), new Error("waited"), false).message).toBe(DATABASE_BUSY);
  });

  test("a lost connection is told in words, not in the driver's", () => {
    expect(abandonedCause(env(true), turn(), new Error("ECONNRESET"), false).message).toBe(CONNECTION_LOST);
  });
});

describe("what the session can take, and what a turn runs with", () => {
  const limits: [string, object][] = [
    ["maxTurns", { maxTurns: 0 }],
    ["maxTotalTokens", { maxTotalTokens: 0 }],
    ["maxCostUsd", { maxCostUsd: 0 }],
  ];
  test.each(limits)("a reached %s refuses the turn before anything is written", async (name, limit) => {
    const { env, session } = await freshEnv(new ScriptedGenerator(answer("x")));
    const given = { config: { limits: limit } as never, runtime: null, typeSettingsVersion: null, sessionSettingsVersion: null };
    const refused = await ensureCanRun(env, session, given).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(SessionRefused);
    expect(refused).toMatchObject({ code: "limit_reached" });
    expect((refused as Error).message).toContain(name);
  });

  test("a cost budget is no wider than what the session has left of its limit", async () => {
    const { env, session } = await freshEnv(new ScriptedGenerator(answer("x")));
    const request = newTurnRequest({ caller, message: "hi" });
    const capped = await turnSettings(env, session, { limits: { maxCostUsd: 2 } } as never, request);
    expect(Number(capped.budget?.maxCostUsd)).toBe(2);
    const own = await turnSettings(env, session, { limits: { maxCostUsd: 2 } } as never, {
      ...request,
      settings: AiAgentConfigSchema.parse({ budget: { maxCostUsd: 1 } }),
    });
    expect(Number(own.budget?.maxCostUsd)).toBe(1);
  });

  test.each<[string, Record<string, string>, ReturnType<typeof AiAgentConfigSchema.parse> | null, { model: string; reasoning: AiReasoningEffort | undefined }]>([
    [
      "applies session model and reasoning labels when request sets none",
      { model: "openrouter:openai/gpt-6-luna", reasoning: "medium" },
      null,
      { model: "openrouter:openai/gpt-6-luna", reasoning: "medium" },
    ],
    [
      "keeps session reasoning when request names the same model without reasoning",
      { model: "openrouter:openai/gpt-6-luna", reasoning: "medium" },
      AiAgentConfigSchema.parse({ generation: { text: { model: "openrouter:openai/gpt-6-luna" } } }),
      { model: "openrouter:openai/gpt-6-luna", reasoning: "medium" },
    ],
    [
      "does not carry old reasoning when request switches to another model",
      { model: "openrouter:openai/gpt-6-luna", reasoning: "medium" },
      AiAgentConfigSchema.parse({ generation: { text: { model: "anthropic:claude-sonnet-4" } } }),
      { model: "anthropic:claude-sonnet-4", reasoning: undefined },
    ],
    [
      "ignores an unrecognized reasoning label without dropping the model",
      { model: "openrouter:openai/gpt-6-luna", reasoning: "not-an-effort" },
      null,
      { model: "openrouter:openai/gpt-6-luna", reasoning: undefined },
    ],
  ])("withSessionLabels %s", (_label, labels, requestSettings, expected) => {
    const merged = withSessionLabels(AiAgentConfigSchema.parse({}), labels, requestSettings);
    const effective = requestSettings === null ? merged : AiAgentConfigSchema.parse({
      ...merged,
      generation: { text: { ...merged.generation?.text, ...requestSettings.generation?.text } },
    });
    expect(effective.generation?.text?.model).toBe(expected.model);
    expect(effective.generation?.text?.reasoning).toBe(expected.reasoning);
  });

  test("turnSettings applies session labels so server-initiated turns stay on the session model and reasoning", async () => {
    const { env, session } = await freshEnv(new ScriptedGenerator(answer("x")));
    session.labels = { model: "openrouter:openai/gpt-6-luna", reasoning: "medium" };
    const effective = await turnSettings(env, session, {} as never, newTurnRequest({ caller, message: "<delegate_question>hi</delegate_question>" }));
    expect(effective.generation?.text?.model).toBe("openrouter:openai/gpt-6-luna");
    expect(effective.generation?.text?.reasoning).toBe("medium");
  });
});

describe("how a turn ends", () => {
  test("a consumer that stops iterating ends the turn canceled by the system, and the session is free", async () => {
    const { env, session, uow } = await freshEnv(new ScriptedGenerator(answer("hello")));
    const run = generate(env, { caller: ann, sessionId: session.id, message: "hi" })[Symbol.asyncIterator]();
    await run.next();
    await run.return?.();
    const turn = (await uow.turns.current(session.id)) ?? (await uow.timelines.head(session.activeTimelineId as string));
    expect(turn).toMatchObject({ state: SessionTurnState.Canceled, causeCode: AiCauseCode.CanceledBySystem });
    expect(await uow.turns.inFlight(session.id)).toBe(false);
  });

  test("a loop that outlives its wall clock ends timed_out, not exhausted", async () => {
    const generator = new ScriptedGenerator(toolCall("missing"), answer("late"));
    const { env, session, uow, clock } = await freshEnv(generator);
    const original = generator.generate.bind(generator);
    generator.generate = (async (...args: Parameters<typeof original>) => {
      clock.advance(120);
      return await original(...args);
    }) as typeof original;
    generator.stream = async function* (...args: Parameters<ScriptedGenerator["stream"]>) {
      clock.advance(120);
      yield* ScriptedGenerator.prototype.stream.apply(generator, args);
    } as never;
    const out = await generate(env, {
      caller: ann,
      sessionId: session.id,
      message: "hi",
      settings: AiAgentConfigSchema.parse({ budget: { maxSeconds: 30 } }),
    });
    expect(out.turn.state).toBe(SessionTurnState.TimedOut);
    expect((await uow.turns.get(out.turn.id))?.causeCode).toBe(AiCauseCode.BudgetSeconds);
  });
});
