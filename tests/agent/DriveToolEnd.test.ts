import { describe, expect, test } from "bun:test";

import { CLOSE } from "@agent-harness/agent/default/nodes/Close";
import { drive } from "@agent-harness/agent/harness/Drive";
import {
  aiHarnessEnd,
  aiModelFinished,
  aiModelStarted,
  aiToolEnded,
  aiToolStarted,
} from "@agent-harness/agent/harness/Signals";
import type { AiHarnessSignal } from "@agent-harness/agent/harness/Signals";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { aiToolCompleted } from "@agent-harness/agent/tools/Contract";
import { AiRole } from "@agent-harness/core/Messages";
import { agentContext, eventsOf, recordingStep, toolCall } from "./EngineSupport";

const done = aiToolCompleted("ok");

async function* script(...signals: AiHarnessSignal[]): AsyncGenerator<AiHarnessSignal, void, undefined> {
  yield* signals;
}

async function run(...endings: AiHarnessSignal[]) {
  const { step, events } = recordingStep();
  const generation = toolCall("lookup", { id: "t1" });
  const result = await drive(
    script(aiModelStarted("m1", "pi:test"), aiModelFinished(generation), aiToolStarted("t1"), ...endings, aiHarnessEnd(AiTurnOutcome.Completed)),
    agentContext(),
    step,
    { name: "pi", closer: CLOSE },
  );
  return { result, events };
}

describe("a harness that says a tool ended more than once", () => {
  test("once is the baseline: one result event, one tool message", async () => {
    const { result, events } = await run(aiToolEnded("t1", done));
    expect(result.status).toBe(AiTurnOutcome.Completed);
    expect(eventsOf(events, "tool.result")).toHaveLength(1);
    expect(result.context.turn.messages.filter((m) => m.role === AiRole.TOOL)).toHaveLength(1);
  });

  test("twice in a row is the same as once", async () => {
    const { result, events } = await run(aiToolEnded("t1", done), aiToolEnded("t1", done));
    expect(result.status).toBe(AiTurnOutcome.Completed);
    expect(eventsOf(events, "tool.result")).toHaveLength(1);
    expect(result.context.turn.messages.filter((m) => m.role === AiRole.TOOL)).toHaveLength(1);
  });

  test("a second end after the batch was written is ignored, not a failed turn", async () => {
    const { result, events } = await run(aiToolEnded("t1", done), aiToolEnded("t1", aiToolCompleted("again")));
    expect(result.status).toBe(AiTurnOutcome.Completed);
    expect(eventsOf(events, "tool.result")).toHaveLength(1);
  });
});
