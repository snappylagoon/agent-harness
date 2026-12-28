import { describe, expect, test } from "bun:test";

import { OPERATIONS } from "@agent-harness/core/operations/Names";
import { FeedKind } from "@agent-harness/app/feed/Kinds";
import { emptyLiveTurn, reduceFeed } from "@agent-harness/app/feed/Reducer";
import type { FeedLine, LiveTurn } from "@agent-harness/app/feed/Reducer";
import { TurnStage } from "@agent-harness/app/feed/TurnStage";
import { LiveTurnPhase, TURN_STATUS_COPY } from "@agent-harness/app/feed/TurnStatus";
import { viewOfLive } from "@agent-harness/app/feed/TurnView";

const line = (seq: number, kind: string, fields: Record<string, unknown> = {}): FeedLine => ({
  v: 1,
  c: "observe",
  e: { kind, seq, turnId: "t1", ...fields },
});

const fold = (lines: readonly FeedLine[], from: LiveTurn = emptyLiveTurn("hi", "t1")): LiveTurn => lines.reduce(reduceFeed, from);

const call = (state: string, extra: Record<string, unknown> = {}) => ({
  callId: "c1",
  toolUseId: "u1",
  name: "bash",
  input: { command: "ls" },
  state,
  ...extra,
});

describe("LiveTurnPhase defaults and client-side override", () => {
  test("emptyLiveTurn defaults to StartingAgent and accepts CreatingSession / PreparingRequest", () => {
    expect(emptyLiveTurn("hi", "t1").phase).toBe(LiveTurnPhase.StartingAgent);
    expect(emptyLiveTurn("hi", "t1").loopActivity).toBeNull();
    expect(emptyLiveTurn("hi", null, LiveTurnPhase.CreatingSession).phase).toBe(LiveTurnPhase.CreatingSession);
    expect(emptyLiveTurn("hi", "sending:1", LiveTurnPhase.PreparingRequest).phase).toBe(LiveTurnPhase.PreparingRequest);
  });

  test("viewOfLive forwards phase, loopActivity, and harness", () => {
    const prepared = fold([
      line(1, FeedKind.turnClaimed, { at: "2026-01-01T00:00:00.000Z" }),
      line(2, FeedKind.turnPrepared, { model: "openai/gpt-5", harness: "codex" }),
      line(3, FeedKind.operationStarted, { operation: OPERATIONS["catalogue.select"].id, node: "before_the_model" }),
    ]);
    const view = viewOfLive(prepared, "t1");
    expect(view.phase).toBe(LiveTurnPhase.Working);
    expect(view.loopActivity).toBe(TURN_STATUS_COPY.selectingTools);
    expect(view.model).toBe("openai/gpt-5");
    expect(view.harness).toBe("codex");
    expect(view.live).toBe(true);
  });
});

describe("LiveTurnPhase transition table (§2.2)", () => {
  const rows: readonly (readonly [string, LiveTurnPhase, FeedLine, LiveTurnPhase, { readonly loopActivity?: string | null; readonly ended?: boolean; readonly live?: boolean }])[] = [
    [
      "CreatingSession -> turn.claimed -> StartingAgent",
      LiveTurnPhase.CreatingSession,
      line(1, FeedKind.turnClaimed, { at: "2026-01-01T00:00:00.000Z" }),
      LiveTurnPhase.StartingAgent,
      { ended: false, live: true },
    ],
    [
      "PreparingRequest -> turn.claimed -> StartingAgent",
      LiveTurnPhase.PreparingRequest,
      line(1, FeedKind.turnClaimed, { at: "2026-01-01T00:00:00.000Z" }),
      LiveTurnPhase.StartingAgent,
      { ended: false, live: true },
    ],
    [
      "StartingAgent -> turn.claimed stays StartingAgent",
      LiveTurnPhase.StartingAgent,
      line(1, FeedKind.turnClaimed, { at: "2026-01-01T00:00:00.000Z" }),
      LiveTurnPhase.StartingAgent,
      { ended: false, live: true },
    ],
    [
      "StartingAgent -> turn.prepared -> Working",
      LiveTurnPhase.StartingAgent,
      line(1, FeedKind.turnPrepared, { model: "anthropic/claude", harness: "agha" }),
      LiveTurnPhase.Working,
      { ended: false, live: true },
    ],
    [
      "StartingAgent -> turn.started -> Working",
      LiveTurnPhase.StartingAgent,
      line(1, FeedKind.turnStarted),
      LiveTurnPhase.Working,
      { ended: false, live: true },
    ],
    [
      "StartingAgent -> turn.resumed -> Working",
      LiveTurnPhase.StartingAgent,
      line(1, FeedKind.turnResumed),
      LiveTurnPhase.Working,
      { ended: false, live: true },
    ],
    [
      "StartingAgent -> operation.started -> Working",
      LiveTurnPhase.StartingAgent,
      line(1, FeedKind.operationStarted, { operation: OPERATIONS["catalogue.select"].id }),
      LiveTurnPhase.Working,
      { loopActivity: TURN_STATUS_COPY.selectingTools, ended: false, live: true },
    ],
    [
      "StartingAgent -> context.building -> Working",
      LiveTurnPhase.StartingAgent,
      line(1, FeedKind.contextBuilding),
      LiveTurnPhase.Working,
      { loopActivity: null, ended: false, live: true },
    ],
    [
      "StartingAgent -> model.requested -> Working",
      LiveTurnPhase.StartingAgent,
      line(1, FeedKind.modelRequested, { address: "openai/gpt-5" }),
      LiveTurnPhase.Working,
      { loopActivity: null, ended: false, live: true },
    ],
    [
      "Working -> model.delta (reasoning) stays Working",
      LiveTurnPhase.Working,
      line(1, FeedKind.modelDelta, { delta: { kind: "reasoning", text: "hmm" } }),
      LiveTurnPhase.Working,
      { loopActivity: null, ended: false, live: true },
    ],
    [
      "Working -> model.delta (text, non-empty) -> FinalAnswer",
      LiveTurnPhase.Working,
      line(1, FeedKind.modelDelta, { delta: { kind: "text", index: 0, text: "Hello" } }),
      LiveTurnPhase.FinalAnswer,
      { loopActivity: null, ended: false, live: true },
    ],
    [
      "Working -> model.delta (text, empty) stays Working",
      LiveTurnPhase.Working,
      line(1, FeedKind.modelDelta, { delta: { kind: "text", index: 0, text: "" } }),
      LiveTurnPhase.Working,
      { ended: false, live: true },
    ],
    [
      "FinalAnswer -> tool.calls_requested -> Working (preamble before tool calls)",
      LiveTurnPhase.FinalAnswer,
      line(1, FeedKind.toolCallsRequested, { calls: [call("pending")] }),
      LiveTurnPhase.Working,
      { loopActivity: null, ended: false, live: true },
    ],
    [
      "FinalAnswer -> tool.started -> Working (preamble before running tool)",
      LiveTurnPhase.FinalAnswer,
      line(1, FeedKind.toolStarted, { call: call("running") }),
      LiveTurnPhase.Working,
      { loopActivity: null, ended: false, live: true },
    ],
    [
      "Working -> graph.entered (exit_guard) -> Finishing",
      LiveTurnPhase.Working,
      line(1, FeedKind.graphEntered, { node: "exit_guard" }),
      LiveTurnPhase.Finishing,
      { loopActivity: null, ended: false, live: true },
    ],
    [
      "FinalAnswer -> graph.entered (afterwards) -> Finishing",
      LiveTurnPhase.FinalAnswer,
      line(1, FeedKind.graphEntered, { node: "afterwards" }),
      LiveTurnPhase.Finishing,
      { loopActivity: null, ended: false, live: true },
    ],
    [
      "FinalAnswer -> turn.ended -> Finishing (still live until feed.end)",
      LiveTurnPhase.FinalAnswer,
      line(1, FeedKind.turnEnded, { state: "completed" }),
      LiveTurnPhase.Finishing,
      { loopActivity: null, ended: false, live: true },
    ],
    [
      "Finishing -> graph.entered (generate) -> Working (ExitGuard continuation)",
      LiveTurnPhase.Finishing,
      line(1, FeedKind.graphEntered, { node: "generate" }),
      LiveTurnPhase.Working,
      { loopActivity: null, ended: false, live: true },
    ],
    [
      "Working -> graph.routed (label: final answer) -> FinalAnswer",
      LiveTurnPhase.Working,
      line(1, FeedKind.graphRouted, { fromNode: "generate", label: "final answer", toNode: "close" }),
      LiveTurnPhase.FinalAnswer,
      { loopActivity: null, ended: false, live: true },
    ],
    [
      "FinalAnswer -> graph.routed (toNode: exit_guard) -> Finishing",
      LiveTurnPhase.FinalAnswer,
      line(1, FeedKind.graphRouted, { fromNode: "generate", label: "final answer", toNode: "exit_guard" }),
      LiveTurnPhase.Finishing,
      { loopActivity: null, ended: false, live: true },
    ],
    [
      "Finishing -> feed.end settles live to false",
      LiveTurnPhase.Finishing,
      line(1, FeedKind.feedEnd, { state: "final_answer" }),
      LiveTurnPhase.Finishing,
      { loopActivity: null, ended: true, live: false },
    ],
  ];

  test.each(rows)("%s", (_name, initialPhase, eventLine, expectedPhase, checks) => {
    const start = { ...emptyLiveTurn("hi", "t1", initialPhase), state: TurnStage.Running };
    const next = reduceFeed(start, eventLine);
    expect(next.phase).toBe(expectedPhase);
    if (checks.loopActivity !== undefined) expect(next.loopActivity).toBe(checks.loopActivity);
    if (checks.ended !== undefined) expect(next.ended).toBe(checks.ended);
    if (checks.live !== undefined) expect(viewOfLive(next, "t1").live).toBe(checks.live);
  });
});

describe("text delta phase: commentary, final_answer and legacy", () => {
  const text = (phase?: unknown) => ({ kind: "text", index: 0, text: "Hello", ...(phase === undefined ? {} : { phase }) });
  const rows: readonly (readonly [string, LiveTurnPhase, unknown, LiveTurnPhase])[] = [
    ["Working + commentary -> Working", LiveTurnPhase.Working, "commentary", LiveTurnPhase.Working],
    ["FinalAnswer + commentary -> Working", LiveTurnPhase.FinalAnswer, "commentary", LiveTurnPhase.Working],
    ["StartingAgent + commentary -> Working", LiveTurnPhase.StartingAgent, "commentary", LiveTurnPhase.Working],
    ["Finishing + commentary stays Finishing", LiveTurnPhase.Finishing, "commentary", LiveTurnPhase.Finishing],
    ["Working + final_answer -> FinalAnswer", LiveTurnPhase.Working, "final_answer", LiveTurnPhase.FinalAnswer],
    ["FinalAnswer + final_answer stays FinalAnswer", LiveTurnPhase.FinalAnswer, "final_answer", LiveTurnPhase.FinalAnswer],
    ["Finishing + final_answer -> FinalAnswer", LiveTurnPhase.Finishing, "final_answer", LiveTurnPhase.FinalAnswer],
    ["Working + missing phase -> FinalAnswer (legacy)", LiveTurnPhase.Working, undefined, LiveTurnPhase.FinalAnswer],
    ["Finishing + missing phase -> FinalAnswer (legacy)", LiveTurnPhase.Finishing, undefined, LiveTurnPhase.FinalAnswer],
    ["Working + unknown phase -> FinalAnswer (legacy)", LiveTurnPhase.Working, "other", LiveTurnPhase.FinalAnswer],
  ];

  test.each(rows)("%s", (_name, initialPhase, phase, expectedPhase) => {
    const start = { ...emptyLiveTurn("hi", "t1", initialPhase), state: TurnStage.Running };
    const next = reduceFeed(start, line(1, FeedKind.modelDelta, { delta: text(phase) }));
    expect(next.phase).toBe(expectedPhase);
    expect(next.textBlocks[0]).toBe("Hello");
  });

  test("commentary keeps Working across a tool call, then the lifecycle settles on feed.end", () => {
    let s: LiveTurn = { ...emptyLiveTurn("hi", "t1"), state: TurnStage.Running };
    s = reduceFeed(s, line(1, FeedKind.modelDelta, { delta: { kind: "text", index: 0, text: "Let me check.", phase: "commentary" } }));
    s = reduceFeed(s, line(2, FeedKind.toolCallsRequested, { calls: [call("pending")] }));
    s = reduceFeed(s, line(3, FeedKind.toolStarted, { call: call("running") }));
    s = reduceFeed(s, line(4, FeedKind.toolResult, { call: call("succeeded") }));
    expect(s.phase).toBe(LiveTurnPhase.Working);
    s = reduceFeed(s, line(5, FeedKind.modelDelta, { delta: { kind: "text", index: 0, text: "Done.", phase: "final_answer" } }));
    expect(s.phase).toBe(LiveTurnPhase.FinalAnswer);
    s = reduceFeed(s, line(6, FeedKind.turnEnded, { state: "completed" }));
    expect(s.phase).toBe(LiveTurnPhase.Finishing);
    s = reduceFeed(s, line(7, FeedKind.feedEnd, { state: "final_answer" }));
    expect(viewOfLive(s, "t1").live).toBe(false);
    expect(viewOfLive(s, "t1").state).toBe(TurnStage.FinalAnswer);
  });
});

describe("pre-model loopActivity lifecycle", () => {
  test.each([
    [OPERATIONS["catalogue.select"].id, TURN_STATUS_COPY.selectingTools],
    [OPERATIONS["memory.recall"].id, TURN_STATUS_COPY.recallingMemory],
    [OPERATIONS["compaction.context"].id, TURN_STATUS_COPY.compactingContext],
  ])("%s sets %s and clears on completion, failure, skip, or model.requested", (operation, expected) => {
    const started = fold([line(1, FeedKind.operationStarted, { operation, node: "before_the_model" })]);
    expect(started.phase).toBe(LiveTurnPhase.Working);
    expect(started.loopActivity).toBe(expected);

    expect(fold([line(2, FeedKind.operationCompleted, { run: { operation } })], started).loopActivity).toBeNull();
    expect(fold([line(2, FeedKind.operationFailed, { run: { operation } })], started).loopActivity).toBeNull();
    expect(fold([line(2, FeedKind.operationSkipped, { run: { operation } })], started).loopActivity).toBeNull();
    expect(fold([line(2, FeedKind.modelRequested, { address: "openai/gpt-5" })], started).loopActivity).toBeNull();
    expect(fold([line(2, FeedKind.contextBuilding)], started).loopActivity).toBeNull();
  });

  test("turn summaries read 'Summarizing N turns', then the compaction reads 'Compacting context'", () => {
    const summarizing = fold([line(1, FeedKind.operationStarted, { operation: OPERATIONS["summaries.turn"].id, count: 3 })]);
    expect(summarizing.loopActivity).toBe("Summarizing 3 turns");
    const composing = fold([line(2, FeedKind.operationStarted, { operation: OPERATIONS["compaction.context"].id, node: "compaction" })], summarizing);
    expect(composing.loopActivity).toBe(TURN_STATUS_COPY.compactingContext);
  });

  test("an unrelated operation completing does not clear an active loopActivity", () => {
    const selecting = fold([line(1, FeedKind.operationStarted, { operation: OPERATIONS["catalogue.select"].id })]);
    const afterTitle = fold([line(2, FeedKind.operationCompleted, { run: { operation: OPERATIONS["title.generate"].id } })], selecting);
    expect(afterTitle.loopActivity).toBe(TURN_STATUS_COPY.selectingTools);
  });
});

describe("end-to-end turn phase journeys", () => {
  test("full lifecycle: claimed -> prepared -> operations -> preamble text -> tool -> final answer -> exit_guard -> continuation -> turn.ended -> feed.end", () => {
    let s = emptyLiveTurn("fix it", "t1", LiveTurnPhase.PreparingRequest);

    s = reduceFeed(s, line(1, FeedKind.turnClaimed, { at: "2026-01-01T00:00:00.000Z" }));
    expect(s.phase).toBe(LiveTurnPhase.StartingAgent);
    expect(s.startedAt).toBe(Date.parse("2026-01-01T00:00:00.000Z"));

    s = reduceFeed(s, line(2, FeedKind.turnPrepared, { model: "openai/gpt-5", harness: "agha" }));
    expect(s.phase).toBe(LiveTurnPhase.Working);

    s = reduceFeed(s, line(3, FeedKind.operationStarted, { operation: OPERATIONS["memory.recall"].id }));
    expect(s.loopActivity).toBe(TURN_STATUS_COPY.recallingMemory);

    s = reduceFeed(s, line(4, FeedKind.contextBuilding));
    expect(s.loopActivity).toBeNull();
    expect(s.phase).toBe(LiveTurnPhase.Working);

    s = reduceFeed(s, line(5, FeedKind.modelRequested, { address: "openai/gpt-5" }));
    expect(s.phase).toBe(LiveTurnPhase.Working);

    // Preamble text streams before tool call
    s = reduceFeed(s, line(6, FeedKind.modelDelta, { delta: { kind: "text", index: 0, text: "Let me check." } }));
    expect(s.phase).toBe(LiveTurnPhase.FinalAnswer);

    // Tool call arrives -> reverts from FinalAnswer back to Working
    s = reduceFeed(s, line(7, FeedKind.toolCallsRequested, { calls: [call("pending")] }));
    expect(s.phase).toBe(LiveTurnPhase.Working);
    s = reduceFeed(s, line(8, FeedKind.toolStarted, { call: call("running") }));
    expect(s.phase).toBe(LiveTurnPhase.Working);
    s = reduceFeed(s, line(9, FeedKind.toolResult, { call: call("succeeded") }));

    // Final answer streams
    s = reduceFeed(s, line(10, FeedKind.modelDelta, { delta: { kind: "text", index: 0, text: "All done." } }));
    expect(s.phase).toBe(LiveTurnPhase.FinalAnswer);

    // ExitGuard enters Finishing, then blocks exit and routes back to generate -> Working
    s = reduceFeed(s, line(11, FeedKind.graphEntered, { node: "exit_guard" }));
    expect(s.phase).toBe(LiveTurnPhase.Finishing);
    s = reduceFeed(s, line(12, FeedKind.graphEntered, { node: "generate" }));
    expect(s.phase).toBe(LiveTurnPhase.Working);

    // Second pass streams answer, finishes, persists, and settles on feed.end
    s = reduceFeed(s, line(13, FeedKind.modelDelta, { delta: { kind: "text", index: 0, text: "Verified." } }));
    expect(s.phase).toBe(LiveTurnPhase.FinalAnswer);
    s = reduceFeed(s, line(14, FeedKind.turnEnded, { state: "completed", at: "2026-01-01T00:00:12.000Z" }));
    expect(s.phase).toBe(LiveTurnPhase.Finishing);
    expect(s.ended).toBe(false);
    expect(viewOfLive(s, "t1").live).toBe(true);

    s = reduceFeed(s, line(15, FeedKind.turnPersisted, { state: "final_answer", inputTokens: 100, outputTokens: 20, costUsd: "0.001" }));
    expect(s.ended).toBe(false);
    expect(viewOfLive(s, "t1").live).toBe(true);

    s = reduceFeed(s, line(15, FeedKind.feedEnd, { state: "final_answer", at: "2026-01-01T00:00:12.000Z" }));
    expect(s.ended).toBe(true);
    expect(viewOfLive(s, "t1").live).toBe(false);
    expect(viewOfLive(s, "t1").state).toBe(TurnStage.FinalAnswer);
  });

  test("canceled and failed turns remain in Finishing on turn.ended until feed.end settles them", () => {
    for (const [wireState, expectedStage] of [
      ["canceled", TurnStage.Canceled],
      ["failed", TurnStage.Failed],
    ] as const) {
      let s = fold([
        line(1, FeedKind.turnStarted, { at: "2026-01-01T00:00:00.000Z" }),
        line(2, FeedKind.modelRetrying, { reason: "rate limited" }),
      ]);
      expect(s.retrying).toBe("rate limited");

      s = reduceFeed(s, line(3, FeedKind.turnEnded, { state: wireState, error: wireState === "failed" ? { message: "boom" } : undefined }));
      expect(s.phase).toBe(LiveTurnPhase.Finishing);
      expect(s.state).toBe(expectedStage);
      expect(s.retrying).toBeNull();
      expect(s.ended).toBe(false);
      expect(viewOfLive(s, "t1").live).toBe(true);

      s = reduceFeed(s, line(4, FeedKind.feedEnd, { state: wireState, at: "2026-01-01T00:00:05.000Z" }));
      expect(s.ended).toBe(true);
      expect(s.state).toBe(expectedStage);
      expect(viewOfLive(s, "t1").live).toBe(false);
    }
  });
});
