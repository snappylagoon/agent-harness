import { describe, expect, test } from "bun:test";

import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { FeedKind } from "@agent-harness/app/feed/Kinds";
import { emptyLiveTurn, reduceFeed } from "@agent-harness/app/feed/Reducer";
import type { FeedLine, LiveTurn } from "@agent-harness/app/feed/Reducer";
import { LiveTurnPhase } from "@agent-harness/app/feed/TurnStatus";


type StepRecord = {
  readonly kind: string;
  readonly node: string | null;
  readonly phase: LiveTurnPhase;
  readonly ended: boolean;
};

async function collectLifecycle(message: string): Promise<{
  readonly steps: readonly StepRecord[];
  readonly kinds: readonly string[];
  readonly live: LiveTurn;
}> {
  const demo = createDemoBackend({ validate: true });
  const { session } = await demo.client.sessions.create({ title: "Lifecycle" });
  const started = await demo.client.turns.start({ sessionId: session.id, message });
  const turnId = started.turn!.id;

  let live = emptyLiveTurn("", turnId, LiveTurnPhase.PreparingRequest);
  const steps: StepRecord[] = [];
  for await (const raw of demo.client.turns.follow({ sessionId: session.id, turnId })) {
    const line = raw as unknown as FeedLine;
    live = reduceFeed(live, line);
    const kind = String(line.e["kind"] ?? "");
    const node = typeof line.e["node"] === "string" ? line.e["node"] : null;
    steps.push({ kind, node, phase: live.phase, ended: live.ended });
  }
  return { steps, kinds: steps.map((step) => step.kind), live };
}

function phaseTrajectory(steps: readonly StepRecord[]): readonly string[] {
  const out: string[] = [];
  for (const step of steps) {
    const label = step.ended ? "settled" : step.phase;
    if (out.at(-1) !== label) out.push(label);
  }
  return out;
}

describe("demo backend realistic turn lifecycle feed", () => {
  test("plain turn emits realistic lifecycle events in order and transitions StartingAgent -> Working -> FinalAnswer -> Finishing -> settled", async () => {
    const { steps, kinds, live } = await collectLifecycle("hello world");

    const requiredOrder = [
      FeedKind.turnClaimed,
      FeedKind.turnPrepared,
      FeedKind.turnStarted,
      FeedKind.messageAppended,
      FeedKind.graphEntered,
      FeedKind.contextBuilding,
      FeedKind.contextBuilt,
      FeedKind.modelRequested,
      FeedKind.modelDelta,
      FeedKind.messageAppended,
      FeedKind.modelGenerated,
      FeedKind.graphEntered,
      FeedKind.turnEnded,
      FeedKind.turnPersisted,
      FeedKind.feedEnd,
    ];

    let cursor = -1;
    for (const expected of requiredOrder) {
      const next = kinds.indexOf(expected, cursor + 1);
      expect(next).toBeGreaterThan(cursor);
      cursor = next;
    }

    const graphNodes = steps.filter((step) => step.kind === FeedKind.graphEntered).map((step) => step.node);
    expect(graphNodes).toEqual(["generate", "afterwards"]);

    expect(phaseTrajectory(steps)).toEqual([
      LiveTurnPhase.StartingAgent,
      LiveTurnPhase.Working,
      LiveTurnPhase.FinalAnswer,
      LiveTurnPhase.Finishing,
      "settled",
    ]);

    const atClaimed = steps.find((step) => step.kind === FeedKind.turnClaimed)!;
    const atPrepared = steps.find((step) => step.kind === FeedKind.turnPrepared)!;
    const atContextBuilding = steps.find((step) => step.kind === FeedKind.contextBuilding)!;
    const atModelRequested = steps.find((step) => step.kind === FeedKind.modelRequested)!;
    const atDelta = steps.find((step) => step.kind === FeedKind.modelDelta)!;
    const atAfterwards = steps.find((step) => step.kind === FeedKind.graphEntered && step.node === "afterwards")!;
    const atTurnEnded = steps.find((step) => step.kind === FeedKind.turnEnded)!;
    const atPersisted = steps.find((step) => step.kind === FeedKind.turnPersisted)!;
    const atFeedEnd = steps.find((step) => step.kind === FeedKind.feedEnd)!;

    expect(atClaimed).toMatchObject({ phase: LiveTurnPhase.StartingAgent, ended: false });
    expect(atPrepared).toMatchObject({ phase: LiveTurnPhase.Working, ended: false });
    expect(atContextBuilding).toMatchObject({ phase: LiveTurnPhase.Working, ended: false });
    expect(atModelRequested).toMatchObject({ phase: LiveTurnPhase.Working, ended: false });
    expect(atDelta).toMatchObject({ phase: LiveTurnPhase.FinalAnswer, ended: false });
    expect(atAfterwards).toMatchObject({ phase: LiveTurnPhase.Finishing, ended: false });
    expect(atTurnEnded).toMatchObject({ phase: LiveTurnPhase.Finishing, ended: false });
    expect(atPersisted).toMatchObject({ phase: LiveTurnPhase.Finishing, ended: false });
    expect(atFeedEnd).toMatchObject({ phase: LiveTurnPhase.Finishing, ended: true });

    expect(live.ended).toBe(true);
    expect(live.state).toBe("final_answer");
    expect(live.harness).toBe(HARNESS_NAME);
    expect(live.model).toBe("demo:fast");
  });

  test("tool turn transitions back to Working on tool call after preamble text, then FinalAnswer -> Finishing -> settled", async () => {
    const { steps, live } = await collectLifecycle("please run the tool");

    expect(phaseTrajectory(steps)).toEqual([
      LiveTurnPhase.StartingAgent,
      LiveTurnPhase.Working,
      LiveTurnPhase.FinalAnswer,
      LiveTurnPhase.Working,
      LiveTurnPhase.FinalAnswer,
      LiveTurnPhase.Finishing,
      "settled",
    ]);

    expect(steps.find((step) => step.kind === FeedKind.toolCallsRequested)).toMatchObject({
      phase: LiveTurnPhase.Working,
      ended: false,
    });
    expect(steps.find((step) => step.kind === FeedKind.turnEnded)).toMatchObject({
      phase: LiveTurnPhase.Finishing,
      ended: false,
    });
    expect(steps.find((step) => step.kind === FeedKind.feedEnd)).toMatchObject({
      phase: LiveTurnPhase.Finishing,
      ended: true,
    });
    expect(live.ended).toBe(true);
    expect(live.state).toBe("final_answer");
  });
});
