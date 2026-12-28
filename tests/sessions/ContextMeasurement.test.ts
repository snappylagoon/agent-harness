import { describe, expect, test } from "bun:test";

import { AiRuntimeUpdatedEvent } from "@agent-harness/agent/events/Kinds";
import { SessionJournal } from "@agent-harness/sessions/Journal";
import { ContextKind, HarnessId } from "@agent-harness/core";
import type { AiContextComponent } from "@agent-harness/core";
import { SessionTurnState } from "@agent-harness/sessions/records/index";
import type { SessionTurn } from "@agent-harness/sessions/records/index";
import { measureSessionContext } from "@agent-harness/sessions/services/SessionContext";
import { recordUsage } from "@agent-harness/sessions/Usage";
import { ScriptedGenerator, answer } from "./SubAgentSupport";
import { ann, freshEnv, seedTurn } from "./ServicesCSupport";

const AT = new Date("2026-12-25T12:00:00.000Z");

const COMPONENTS: readonly AiContextComponent[] = [
  { kind: ContextKind.System, name: null, tokens: 20_000 },
  { kind: ContextKind.User, name: null, tokens: 50_000 },
  { kind: ContextKind.ToolDefinition, name: "bash", tokens: 10_000 },
];

const CALL = {
  model: "demo:slow",
  harness: "codex",
  usage: { inputTokens: 180_000, outputTokens: 3_000, cacheReadTokens: 60_000, cacheWriteTokens: 0, units: [] as [] },
  context: { inputTokens: 80_000, windowTokens: 200_000, route: "demo:slow", harnessSessionId: "thread-1" },
};

async function world(): Promise<{
  readonly w: Awaited<ReturnType<typeof freshEnv>>;
  readonly turn: SessionTurn;
}> {
  const w = await freshEnv(new ScriptedGenerator(answer("x")));
  const turn = await seedTurn(w.uow, w.session, w.timeline, 1, {
    state: SessionTurnState.FinalAnswer,
    model: CALL.model,
    harness: CALL.harness,
    startedAt: AT,
    endedAt: AT,
  });
  await recordUsage(w.uow, {
    tenant: w.session.tenant,
    sessionId: w.session.id,
    turnId: turn.id,
    messageId: "m1",
    purpose: "turn",
    step: 1,
    node: "generate",
    address: CALL.model,
    stopReason: "end_turn",
    usage: CALL.usage,
    at: AT,
    components: COMPONENTS,
    harness: turn.harness,
    context: CALL.context,
  });
  await w.uow.commit();
  return { w, turn };
}

const measured = async (w: Awaited<ReturnType<typeof freshEnv>>) =>
  await measureSessionContext(w.env, { caller: ann, sessionId: w.session.id });

describe("sessions.context.measure with a runtime measurement", () => {
  test("live context survives journal reload and supersedes the last completed request", async () => {
    const { w, turn } = await world();
    const journal = new SessionJournal(w.uow, w.session, turn);
    const send = async (seq: number, update: unknown) => journal.commit(AiRuntimeUpdatedEvent.schema.parse({
      id: "runtime-" + seq, turnId: turn.id, agentId: "agent", seq, at: AT, harnessSessionId: "thread", update,
    }));
    await send(1, { kind: "settings", model: "actual", reasoning: "high" });
    await send(2, { kind: "usage", used: 123, window: 500 });
    expect(await measured(w)).toMatchObject({ model: "actual", totalTokens: 123, windowTokens: 500,
      runtime: { status: "reported", reasoning: "high" }, components: [] });
    await send(3, { kind: "compacted", before: null });
    expect((await measured(w)).runtime?.status).toBe("pending");
    await send(4, { kind: "usage", used: 12, window: null });
    expect(await measured(w)).toMatchObject({ totalTokens: 12, windowTokens: 500 });
    await send(5, { kind: "usage", used: 23, window: null });
    expect(turn.snapshot["separators"]).toMatchObject([{ kind: "settings_changed" }, { kind: "compacted", tokensBefore: 123, tokensAfter: 12 }]);
  });

  test.each([
    ["the same model", CALL.model, 200_000],
    ["another model", "demo:other", null],
  ])("a turn without a window yet after a turn of %s", async (_, model, windowTokens) => {
    const { w, turn } = await world();
    turn.snapshot = { ...turn.snapshot, runtimeContext: { model: "slow", sessionId: "s", status: "reported", used: 120, window: 200_000, at: AT.getTime() } };
    await w.uow.turns.save(turn);
    await seedTurn(w.uow, w.session, w.timeline, 2, {
      state: SessionTurnState.Running, model, harness: CALL.harness, startedAt: AT,
      snapshot: { runtimeContext: { model: "slow", sessionId: "s", status: "reported", used: 130, window: null, at: AT.getTime() } },
    });
    await w.uow.commit();
    expect(await measured(w)).toMatchObject({ totalTokens: 130, windowTokens });
  });

  test("a fresh Codex thread distinguishes the preceding reading from its own usage", async () => {
    const { w, turn } = await world();
    turn.snapshot = { ...turn.snapshot, runtimeContext: { model: "slow", sessionId: "previous", status: "reported", used: 120, window: 500, at: AT.getTime() } };
    await w.uow.turns.save(turn);
    await seedTurn(w.uow, w.session, w.timeline, 2, {
      state: SessionTurnState.Running, model: CALL.model, harness: CALL.harness, startedAt: AT,
      snapshot: { runtimeContext: { model: "slow", sessionId: "new", status: "pending", window: null, at: AT.getTime() } },
    });
    await w.uow.commit();
    expect(await measured(w)).toMatchObject({ reported: false, totalTokens: 0, harnessSessionId: "new",
      runtime: { status: "pending", previous: { used: 120, window: 500 } } });
  });

  test("the latest request's 80k prompt against the reported 200k window, while the billed input stays 240k", async () => {
    const { w, turn } = await world();
    const context = await measured(w);
    expect(context).toMatchObject({
      source: "last_request",
      totalTokens: 80_000,
      reported: true,
      windowTokens: 200_000,
      route: "demo:slow",
      harnessSessionId: "thread-1",
    });
    expect(context.components.reduce((sum, part) => sum + part.tokens, 0)).toBe(80_000);

    const calls = await w.uow.usage.callsOfTurns([turn.id]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ inputTokens: 180_000, cacheReadTokens: 60_000, outputTokens: 3_000 });
    expect(calls[0]!.inputTokens + calls[0]!.cacheReadTokens).toBe(240_000);
    expect(context.windowTokens === null ? 0 : Math.round((context.totalTokens / context.windowTokens) * 100)).toBe(40);
  });

  test.each([
    [HarnessId.Codex, 80_000, false],
    [HarnessId.Antigravity, 80_000, false],
    [HarnessId.Grok, 80_000, false],
    [null, 240_000, true],
  ] as const)("without a context measurement, only per-request usage counts as reported (%s)", async (harness, totalTokens, reported) => {
    const w = await freshEnv(new ScriptedGenerator(answer("x")));
    const turn = await seedTurn(w.uow, w.session, w.timeline, 1, { state: SessionTurnState.FinalAnswer, model: CALL.model, harness });
    await recordUsage(w.uow, {
      tenant: w.session.tenant,
      sessionId: w.session.id,
      turnId: turn.id,
      messageId: "m1",
      purpose: "turn",
      step: 1,
      node: "generate",
      address: CALL.model,
      stopReason: "end_turn",
      harness,
      usage: { inputTokens: 240_000, outputTokens: 3_000, cacheReadTokens: 0, cacheWriteTokens: 0, units: [] },
      at: AT,
      components: COMPONENTS,
    });
    await w.uow.commit();
    expect(await measured(w)).toMatchObject({ source: "last_request", totalTokens, reported, windowTokens: null, route: null, harnessSessionId: null });
    const calls = await w.uow.usage.callsOfTurns([turn.id]);
    expect(calls[0]).toMatchObject({ inputTokens: 240_000, outputTokens: 3_000 });
  });
});

describe("sessions.context.measure invalidation", () => {
  test("a settings change on a later turn falls back to the transcript and carries no runtime window", async () => {
    const { w } = await world();
    await seedTurn(w.uow, w.session, w.timeline, 2, {
      state: SessionTurnState.Pending,
      model: "demo:fast",
      harness: CALL.harness,
      snapshot: {
        separators: [{ kind: "settings_changed", model: { from: "demo:slow", to: "demo:fast" }, reasoning: null, harness: null }],
      },
    });
    await w.uow.commit();
    const context = await measured(w);
    expect(context).toMatchObject({ source: "transcript", windowTokens: null, route: null, harnessSessionId: null });
  });

  test("a compaction on a later turn falls back to the transcript and carries no runtime window", async () => {
    const { w } = await world();
    await seedTurn(w.uow, w.session, w.timeline, 2, {
      state: SessionTurnState.FinalAnswer,
      model: CALL.model,
      harness: CALL.harness,
      snapshot: {
        separators: [{ kind: "compacted", placement: "before", trigger: "manual", summaryId: null, summaryMessageId: null, revision: 1, turnsCovered: 1, tokensBefore: 80_000, tokensAfter: 10_000 }],
      },
    });
    await w.uow.commit();
    const context = await measured(w);
    expect(context).toMatchObject({ source: "transcript", windowTokens: null, route: null, harnessSessionId: null });
  });

  test("changing the session's model selection invalidates the row before the next turn starts", async () => {
    const { w } = await world();
    w.session.labels = { model: "demo:fast" };
    await w.uow.sessions.save(w.session);
    await w.uow.commit();
    expect(await measured(w)).toMatchObject({ source: "transcript", windowTokens: null, route: null, harnessSessionId: null });
  });

  test("the same model selection keeps the runtime window", async () => {
    const { w } = await world();
    w.session.labels = { model: "demo:slow" };
    await w.uow.sessions.save(w.session);
    await w.uow.commit();
    expect(await measured(w)).toMatchObject({ source: "last_request", totalTokens: 80_000, windowTokens: 200_000, route: "demo:slow" });
  });

  test("a turn started after the last request keeps the counts but drops the earlier runtime window", async () => {
    const { w } = await world();
    await seedTurn(w.uow, w.session, w.timeline, 2, {
      state: SessionTurnState.Running,
      model: CALL.model,
      harness: CALL.harness,
      startedAt: new Date(AT.getTime() + 1000),
    });
    await w.uow.commit();
    const context = await measured(w);
    expect(context).toMatchObject({ source: "last_request", totalTokens: 80_000, windowTokens: null, route: null, harnessSessionId: null });
  });

  test("a resumed turn drops the runtime window recorded before the resume", async () => {
    const { w, turn } = await world();
    turn.resolutions = [{ askId: "ask-1", at: new Date(AT.getTime() + 1000) }];
    await w.uow.turns.save(turn);
    await w.uow.commit();
    const context = await measured(w);
    expect(context).toMatchObject({ source: "last_request", totalTokens: 80_000, windowTokens: null, route: null, harnessSessionId: null });
  });

  test("a fresh request after the resume has its own runtime window again", async () => {
    const { w, turn } = await world();
    turn.resolutions = [{ askId: "ask-1", at: new Date(AT.getTime() + 1000) }];
    await w.uow.turns.save(turn);
    await recordUsage(w.uow, {
      tenant: w.session.tenant,
      sessionId: w.session.id,
      turnId: turn.id,
      messageId: "m2",
      purpose: "turn",
      step: 2,
      node: "generate",
      address: CALL.model,
      stopReason: "end_turn",
      usage: { inputTokens: 20_000, outputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: 0, units: [] },
      at: new Date(AT.getTime() + 2000),
      components: COMPONENTS,
      context: { inputTokens: 90_000, windowTokens: 200_000, route: "demo:slow", harnessSessionId: "thread-2" },
    });
    await w.uow.commit();
    const context = await measured(w);
    expect(context).toMatchObject({ source: "last_request", totalTokens: 90_000, windowTokens: 200_000, route: "demo:slow", harnessSessionId: "thread-2" });
  });
});
