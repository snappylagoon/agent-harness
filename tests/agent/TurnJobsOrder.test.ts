import { describe, expect, test } from "bun:test";

import { AiTurnJobs } from "@agent-harness/agent/Jobs";
import { AiEmitter } from "@agent-harness/agent/events/Emitter";
import { AiJobSettledEvent, AiTurnEndedEvent } from "@agent-harness/agent/events/Kinds";
import type { AiAgentEvent } from "@agent-harness/agent/events/Kinds";
import { AiTurnSpendSchema } from "@agent-harness/agent/records/Context";
import { AiJobs } from "@agent-harness/agent/tools/JobsMemory";
import { ManualClock } from "@agent-harness/core/Clock";
import { AT } from "./EngineSupport";

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("a job that settles while the turn is ending", () => {
  test("is never announced after turn.ended: the last event of a turn is its end", async () => {
    const seen: AiAgentEvent[] = [];
    const releaseEnd = Promise.withResolvers<void>();
    const emit = new AiEmitter({
      agentId: "a",
      turnId: "t1",
      clock: new ManualClock(AT),
      sinks: [
        // a slow observer of turn.ended: the turn is ending, and the job settles meanwhile
        async (event) => {
          if (event.kind === AiTurnEndedEvent.kind) {
            await releaseEnd.promise;
          }
        },
        (event) => void seen.push(event),
      ],
    });
    const jobs = new AiTurnJobs(new AiJobs(), emit, null);
    const work = Promise.withResolvers<string>();
    await jobs.start({ tool: "run_tests", callId: "c1", caller: null, run: () => work.promise });

    const ending = emit.emit(AiTurnEndedEvent, {
      state: "completed",
      spend: AiTurnSpendSchema.parse({}),
      answerMessageId: null,
      reason: null,
    });
    await pause(5);
    work.resolve("done");
    await pause(20);
    releaseEnd.resolve();
    await ending;
    await pause(20);

    const kinds = seen.map((event) => event.kind);
    expect(kinds).not.toContain(AiJobSettledEvent.kind);
    expect(kinds.lastIndexOf(AiTurnEndedEvent.kind)).toBe(kinds.length - 1);
  });
});
